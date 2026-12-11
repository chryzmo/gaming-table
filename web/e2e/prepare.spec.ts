import { expect, test, type Page } from '@playwright/test';
import { e2eDM, joinAs, makePNG, signIn, uniqueName } from './fixtures.ts';

async function addToken(page: Page, name: string) {
  await page.getByRole('button', { name: 'Add token' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add token' });
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByRole('button', { name: 'Add token' }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: 'Done' }).click();
}

async function newScene(page: Page, mapName: string, name: string) {
  await page.getByRole('button', { name: 'New scene' }).click();
  const dialog = page.getByRole('dialog', { name: 'New scene' });
  await dialog.getByRole('button', { name: mapName }).click();
  await dialog.getByLabel('Scene name').fill(name);
  await dialog.getByRole('button', { name: 'Create scene' }).click();
  await expect(dialog).toHaveCount(0);
}

test('scenes are prepared from the campaign page, before and during a session', async ({
  page,
  browser,
}) => {
  await signIn(page, e2eDM);
  await page.goto('/library');
  const mapName = uniqueName('Cavern');
  await page.getByLabel('Upload as').selectOption('map');
  await page.getByLabel('Upload images').setInputFiles({
    name: `${mapName}.png`,
    mimeType: 'image/png',
    buffer: makePNG(400, 300),
  });
  await expect(page.getByRole('listitem', { name: mapName })).toBeVisible();

  await page.goto('/');
  const campaignName = uniqueName('Prep campaign');
  await page.getByLabel('New campaign name').fill(campaignName);
  await page.getByRole('button', { name: 'Create campaign' }).click();
  await page
    .getByRole('list', { name: 'Campaigns' })
    .getByRole('link', { name: campaignName })
    .click();
  const campaignURL = page.url();
  await page.getByRole('button', { name: 'Create invitation link' }).click();
  const link = await page.getByLabel('Share this link with your players').inputValue();

  // No session: two scenes, with tokens and a visible area, from the
  // campaign page. Both reuse the same library map.
  const scenesPanel = page.getByRole('region', { name: 'Scenes' });
  await scenesPanel.getByRole('link', { name: 'Prepare a scene' }).click();
  await expect(page.getByText('Session not started')).toBeVisible();
  await newScene(page, mapName, 'Crypt');
  await addToken(page, 'Goblin');
  await page.getByRole('button', { name: 'Limit what players see' }).click();
  // Escape leaves editing the area once it has focus; sooner, it would
  // close the map panel instead.
  await expect(page.getByRole('button', { name: /^Visible area\./ })).toBeFocused();
  await page.keyboard.press('Escape');
  await newScene(page, mapName, 'Harbour');
  await addToken(page, 'Ship');
  await expect(page.getByRole('button', { name: 'Goblin', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Close scenes' }).click();
  await expect(page).toHaveURL(campaignURL);

  // Saved: listed on the campaign page, each opening the editor on itself.
  const list = scenesPanel.getByRole('list', { name: 'Scenes' });
  await expect(list.getByRole('link')).toHaveText(['Crypt', 'Harbour']);
  await list.getByRole('link', { name: 'Crypt' }).click();
  await expect(page.getByRole('combobox', { name: 'Scene' }).locator('option:checked')).toHaveText(
    'Crypt',
  );
  await expect(page.getByRole('button', { name: 'Goblin', exact: true })).toBeVisible();
  await expect(page.getByTestId('visible-area')).toBeVisible();

  // Shown from the preparation page before the session; the session starts
  // at the table.
  await page.getByRole('button', { name: 'Show to players' }).click();
  await expect(page.getByText('Shown when the session starts')).toBeVisible();
  await page.getByRole('link', { name: 'Go to the table' }).click();
  // This test checks scene sync, not media. If the DM publishes tracks and
  // leaves the table while the guest is still connecting, LiveKit can deliver
  // those tracks after removing the DM and log a console error.
  await page.getByLabel('Turn my camera on').uncheck();
  await page.getByLabel('Turn my microphone on').uncheck();
  await page.getByRole('button', { name: 'Start session' }).click();
  const grog = await joinAs(browser, link, 'Grog');
  try {
    const gp = grog.page;
    await expect(gp.getByRole('button', { name: 'Goblin', exact: true })).toBeVisible();
    await expect(gp.locator('.map-surface img')).toHaveAttribute('style', /clip-path/);

    // During the session the DM prepares the next scene privately.
    await page.goto(`${campaignURL}/scenes`);
    await expect(page.getByText('Session live')).toBeVisible();
    await page.getByRole('combobox', { name: 'Scene' }).selectOption({ label: 'Harbour' });
    await addToken(page, 'Kraken');
    await expect(page.getByRole('button', { name: 'Kraken', exact: true })).toBeVisible();
    // Editing the shown scene from here reaches the player at once.
    await page.getByRole('combobox', { name: 'Scene' }).selectOption({ label: 'Crypt (shown)' });
    await addToken(page, 'Bat');
    await expect(gp.getByRole('button', { name: 'Bat', exact: true })).toBeVisible();
    // Nothing of the other scene reached the player.
    const content = await gp.content();
    expect(content).not.toContain('Kraken');
    expect(content).not.toContain('Ship');
    expect(content).not.toContain('Harbour');

    expect(grog.errors).toEqual([]);
  } finally {
    await grog.context.close();
  }
});
