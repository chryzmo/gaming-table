import { expect, test, type Locator } from '@playwright/test';
import { distinctAddress, e2eDM, goToTable, signIn, uniqueName } from './fixtures.ts';

// A 2×2 PNG.
const tinyPNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP4z8DAwMDAwMDAAAAdAAEi3H8BAAAAAElFTkSuQmCC',
  'base64',
);

// See waiting-room.spec.ts.
const livekitTeardownNoise =
  /^(DataChannel error on \w+: User-Initiated Abort|publisher data channel '\w+' closed unexpectedly)/;

const loadedWidth = (panel: Locator) =>
  panel.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth);

const surfaceTransform = (panel: Locator) =>
  panel.locator('.map-surface').evaluate((el: HTMLElement) => el.style.transform);

/** Whether the map is still shown whole, fitted to its viewport (never zoomed or panned). */
const isFitted = (panel: Locator, mapWidth: number, mapHeight: number) =>
  panel.locator('.map-viewport').evaluate(
    (box: HTMLElement, { w, h }) => {
      const surface = box.querySelector<HTMLElement>('.map-surface');
      const scale = Number(/scale\(([^)]+)\)/.exec(surface?.style.transform ?? '')?.[1]);
      return Math.abs(scale - Math.min(box.clientWidth / w, box.clientHeight / h)) < 0.01;
    },
    { w: mapWidth, h: mapHeight },
  );

test('the DM shows a battle map; players see it and pan and zoom on their own', async ({
  page,
  browser,
}) => {
  // Library: one map, uploaded through the page.
  await signIn(page, e2eDM);
  await page.goto('/library');
  const mapName = uniqueName('Mill');
  await page.getByLabel('Upload as').selectOption('map');
  await page.getByLabel('Upload images').setInputFiles({
    name: `${mapName}.png`,
    mimeType: 'image/png',
    buffer: tinyPNG,
  });
  await expect(page.getByRole('listitem', { name: mapName })).toBeVisible();

  // Campaign, invitation, a waiting player.
  await page.goto('/');
  const campaignName = uniqueName('Map campaign');
  await page.getByLabel('New campaign name').fill(campaignName);
  await page.getByRole('button', { name: 'Create campaign' }).click();
  await page
    .getByRole('list', { name: 'Campaigns' })
    .getByRole('link', { name: campaignName })
    .click();
  await page.getByRole('button', { name: 'Create invitation link' }).click();
  const link = await page.getByLabel('Share this link with your players').inputValue();

  const guestContext = await browser.newContext();
  const guest = await guestContext.newPage();
  const errors: string[] = [];
  guest.on('console', (m) => {
    if (m.type() === 'error' && !livekitTeardownNoise.test(m.text())) errors.push(m.text());
  });
  try {
    await guest.goto(link);
    await guest.getByLabel('Your display name').fill('Grog');
    await distinctAddress(guest);
    await guest.getByRole('button', { name: 'Join the table' }).click();
    await expect(guest.getByRole('heading', { name: 'Waiting room' })).toBeVisible();

    // The DM prepares a scene before starting.
    await goToTable(page);
    await page.getByRole('button', { name: 'Map', exact: true }).click();
    await page.getByRole('button', { name: 'New scene' }).click();
    const dialog = page.getByRole('dialog', { name: 'New scene' });
    await dialog.getByRole('button', { name: mapName }).click();
    await dialog.getByLabel('Scene name').fill('Ground floor');
    await dialog.getByRole('button', { name: 'Create scene' }).click();
    const dmPanel = page.getByRole('region', { name: 'Ground floor' });
    await expect.poll(() => loadedWidth(dmPanel)).toBe(2);
    await page.getByRole('button', { name: 'Show to players' }).click();
    await expect(page.getByText('Shown when the session starts')).toBeVisible();

    // Still waiting: the player sees nothing and cannot fetch the map.
    await expect(guest.getByRole('heading', { name: 'Waiting room' })).toBeVisible();
    await expect(guest.getByRole('region', { name: 'Ground floor' })).toHaveCount(0);
    const fileURL = await dmPanel.locator('img').getAttribute('src');
    expect(fileURL).toMatch(/^\/api\/campaigns\/[a-z2-7]{26}\/assets\/[a-z2-7]{26}\/file$/);
    if (!fileURL) throw new Error('no map URL');
    expect((await guest.request.get(fileURL)).status()).toBe(404);

    // Starting the session opens the map for the player, beside the call.
    await page.getByRole('button', { name: 'Start session' }).click();
    await expect(page.getByText('Shown to players')).toBeVisible();
    const guestPanel = guest.getByRole('region', { name: 'Ground floor' });
    await expect(guestPanel).toBeVisible();
    await expect.poll(() => loadedWidth(guestPanel)).toBe(2);
    await expect(guest.getByRole('button', { name: 'Map', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // Zooming is the player's own: the DM's view does not change.
    const guestBefore = await surfaceTransform(guestPanel);
    await guestPanel.getByRole('button', { name: 'Zoom in' }).click();
    await guestPanel.getByRole('group', { name: 'Battle map: Ground floor' }).press('ArrowLeft');
    await expect.poll(() => surfaceTransform(guestPanel)).not.toBe(guestBefore);
    expect(await isFitted(dmPanel, 2, 2)).toBe(true);
    expect(await isFitted(guestPanel, 2, 2)).toBe(false);

    // The player can close it and reopen it from the top bar.
    await guestPanel.getByRole('button', { name: 'Close map' }).click();
    await expect(guestPanel).toHaveCount(0);
    await guest.getByRole('button', { name: 'Map (shown by your game master)' }).click();
    await expect(guestPanel).toBeVisible();

    // Stopping removes it for the player and ends their access.
    await page.getByRole('button', { name: 'Stop showing' }).click();
    await expect(guestPanel).toHaveCount(0);
    await expect(guest.getByRole('button', { name: /^Map/ })).toHaveCount(0);
    expect((await guest.request.get(fileURL)).status()).toBe(404);
    // The DM keeps looking at it privately.
    await expect(dmPanel).toBeVisible();
    await expect(page.getByRole('button', { name: 'Show to players' })).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await guestContext.close();
  }
});
