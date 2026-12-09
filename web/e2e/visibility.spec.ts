import { expect, test, type Page } from '@playwright/test';
import { e2eDM, goToTable, joinAs, makePNG, signIn, tokenCentre, uniqueName } from './fixtures.ts';

/** The visible area as the DM's outline shows it, in map pixels. */
const frameRect = (page: Page) =>
  page.getByTestId('visible-area').evaluate((el: HTMLElement) => ({
    x: parseFloat(el.style.left),
    y: parseFloat(el.style.top),
    width: parseFloat(el.style.width),
    height: parseFloat(el.style.height),
  }));

/** The clipping applied to a player's map image ('' when the whole map shows). */
const mapClip = (page: Page) =>
  page.locator('.map-surface img').evaluate((el: HTMLElement) => el.style.clipPath);

/** The clipping a player's page should apply for an area of the 400×300 map, as the browser writes it. */
const clipFor = (page: Page, r: { x: number; y: number; width: number; height: number }) =>
  page.evaluate(
    (value) => {
      const el = document.createElement('div');
      el.style.clipPath = value;
      return el.style.clipPath;
    },
    `inset(${String(r.y)}px ${String(400 - r.x - r.width)}px ${String(300 - r.y - r.height)}px ${String(r.x)}px)`,
  );

async function addToken(page: Page, name: string) {
  await page.getByRole('button', { name: 'Add token' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add token' });
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByRole('radio', { name: 'Huge' }).check();
  await dialog.getByRole('button', { name: 'Add token' }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: 'Done' }).click();
}

test('visible area: players see and move only what the DM reveals', async ({ page, browser }) => {
  await signIn(page, e2eDM);
  await page.goto('/library');
  const mapName = uniqueName('Keep');
  await page.getByLabel('Upload as').selectOption('map');
  await page.getByLabel('Upload images').setInputFiles({
    name: `${mapName}.png`,
    mimeType: 'image/png',
    buffer: makePNG(400, 300),
  });
  await expect(page.getByRole('listitem', { name: mapName })).toBeVisible();

  await page.goto('/');
  const campaignName = uniqueName('Visibility campaign');
  await page.getByLabel('New campaign name').fill(campaignName);
  await page.getByRole('button', { name: 'Create campaign' }).click();
  await page
    .getByRole('list', { name: 'Campaigns' })
    .getByRole('link', { name: campaignName })
    .click();
  await page.getByRole('button', { name: 'Create invitation link' }).click();
  const link = await page.getByLabel('Share this link with your players').inputValue();

  await goToTable(page);
  await page.getByRole('button', { name: 'Map', exact: true }).click();
  await page.getByRole('button', { name: 'New scene' }).click();
  const dialog = page.getByRole('dialog', { name: 'New scene' });
  await dialog.getByRole('button', { name: mapName }).click();
  await dialog.getByRole('button', { name: 'Create scene' }).click();

  // Both tokens start at the map's centre (200, 150); the wolf moves left.
  await addToken(page, 'Goblin');
  await addToken(page, 'Wolf');
  await page.getByRole('button', { name: 'Wolf', exact: true }).focus();
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Shift+ArrowLeft');
  await expect.poll(async () => (await tokenCentre(page, 'Wolf')).x).toBeLessThan(100);

  await page.getByRole('button', { name: 'Show to players' }).click();
  await page.getByRole('button', { name: 'Start session' }).click();
  const grog = await joinAs(browser, link, 'Grog');
  try {
    const gp = grog.page;
    await expect(gp.getByRole('button', { name: 'Wolf', exact: true })).toBeVisible();
    expect(await mapClip(gp)).toBe('');

    // The DM limits the view: the middle half of the map, ready to adjust.
    await page.getByRole('button', { name: 'Limit what players see' }).click();
    const first = { x: 100, y: 75, width: 200, height: 150 };
    await expect.poll(() => frameRect(page)).toEqual(first);
    await expect(page.getByRole('button', { name: /^Visible area\./ })).toBeFocused();
    await expect.poll(() => mapClip(gp)).toBe(await clipFor(gp, first));
    // The wolf, outside, is not on the player's page at all.
    await expect(gp.getByRole('button', { name: 'Wolf', exact: true })).toHaveCount(0);
    expect(await gp.content()).not.toContain('Wolf');
    await expect(gp.getByRole('button', { name: 'Goblin', exact: true })).toBeVisible();

    // Moving it with the keyboard reaches the player.
    await page.keyboard.press('ArrowDown');
    // Until it is sent the outline follows the keys unrounded; what is sent
    // (and stored) is rounded to whole map pixels.
    await expect
      .poll(async () => {
        const { y } = await frameRect(page);
        return Number.isInteger(y) && y > first.y;
      })
      .toBe(true);
    const moved = await frameRect(page);
    await expect.poll(() => mapClip(gp)).toBe(await clipFor(gp, moved));

    // Escape stops adjusting without closing the map.
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: /^Visible area\./ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Adjust visible area' })).toBeFocused();
    await expect(page.getByTestId('visible-area')).toBeVisible();

    // Dragging the top-left corner past the map's corner stops at it.
    await page.getByRole('button', { name: 'Adjust visible area' }).click();
    const handle = page.getByRole('button', {
      name: 'Resize the visible area from its top-left corner',
    });
    const hb = await handle.boundingBox();
    if (!hb) throw new Error('handle not laid out');
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
    await page.mouse.down();
    await page.mouse.move(5, 5, { steps: 10 });
    await page.mouse.up();
    const right = moved.x + moved.width;
    const bottom = moved.y + moved.height;
    await expect.poll(() => frameRect(page)).toEqual({ x: 0, y: 0, width: right, height: bottom });
    await expect(gp.getByRole('button', { name: 'Wolf', exact: true })).toBeVisible();

    // The player cannot push a token past the edge of what they see.
    await gp.getByRole('button', { name: 'Goblin', exact: true }).focus();
    for (let i = 0; i < 6; i++) await gp.keyboard.press('Shift+ArrowRight');
    await expect.poll(async () => (await tokenCentre(page, 'Goblin')).x).toBe(right);

    // Revealing the whole map removes the clipping.
    await page.getByRole('button', { name: 'Reveal whole map' }).click();
    await expect(page.getByTestId('visible-area')).toHaveCount(0);
    await expect.poll(() => mapClip(gp)).toBe('');

    // A new area is kept across the player's reload.
    await page.getByRole('button', { name: 'Limit what players see' }).click();
    await expect.poll(() => frameRect(page)).toEqual(first);
    await gp.reload();
    await expect(gp.getByRole('button', { name: 'Goblin', exact: true })).toBeVisible();
    expect(await mapClip(gp)).toBe(await clipFor(gp, first));
    await expect(gp.getByRole('button', { name: 'Wolf', exact: true })).toHaveCount(0);

    expect(grog.errors).toEqual([]);
  } finally {
    await grog.context.close();
  }
});
