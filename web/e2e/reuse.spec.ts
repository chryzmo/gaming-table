import { expect, test, type Page } from '@playwright/test';
import { e2eDM, makePNG, signIn, uniqueName } from './fixtures.ts';

async function campaignWithScene(page: Page, mapName: string, campaign: string, scene: string) {
  await page.goto('/');
  await page.getByLabel('New campaign name').fill(campaign);
  await page.getByRole('button', { name: 'Create campaign' }).click();
  await page.getByRole('list', { name: 'Campaigns' }).getByRole('link', { name: campaign }).click();
  await page.getByRole('link', { name: 'Prepare a scene' }).click();
  await page.getByRole('button', { name: 'New scene' }).click();
  const dialog = page.getByRole('dialog', { name: 'New scene' });
  await dialog.getByRole('button', { name: mapName }).click();
  await dialog.getByLabel('Scene name').fill(scene);
  await dialog.getByRole('button', { name: 'Create scene' }).click();
  await expect(dialog).toHaveCount(0);
}

test('the library shows where an image is used and keeps it while in use', async ({ page }) => {
  await signIn(page, e2eDM);
  await page.goto('/library');
  const mapName = uniqueName('Cave');
  await page.getByLabel('Upload as').selectOption('map');
  await page.getByLabel('Upload images').setInputFiles({
    name: `${mapName}.png`,
    mimeType: 'image/png',
    buffer: makePNG(400, 300),
  });
  const card = page.getByRole('listitem', { name: mapName });
  await expect(card.getByText('Not in any scene')).toBeVisible();

  // One map in two campaigns.
  const abbey = uniqueName('Abbey');
  const barrow = uniqueName('Barrow');
  await campaignWithScene(page, mapName, abbey, 'Crypt');
  await campaignWithScene(page, mapName, barrow, 'Tomb');

  await page.goto('/library');
  await card.getByText('Used in 2 scenes').click();
  await expect(card.getByText(`in ${abbey} · map`)).toBeVisible();
  await expect(card.getByText(`in ${barrow} · map`)).toBeVisible();

  // Deleting names the scenes instead, and each opens for preparation.
  await card.getByRole('button', { name: `Options for ${mapName}` }).click();
  await page.getByRole('button', { name: 'Delete' }).click();
  const dialog = page.getByRole('alertdialog', { name: `“${mapName}” is in use` });
  await expect(dialog.getByRole('button', { name: 'Delete image' })).toHaveCount(0);
  await dialog.getByRole('link', { name: 'Tomb' }).click();
  await expect(page).toHaveURL(/\/scenes\?scene=/);
  await expect(page.getByRole('heading', { name: `Scenes · ${barrow}` })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Scene' }).locator('option:checked')).toHaveText(
    'Tomb',
  );

  // Deleting the scenes frees the image.
  for (const campaign of [barrow, abbey]) {
    if (campaign === abbey) {
      await page.goto('/');
      await page
        .getByRole('list', { name: 'Campaigns' })
        .getByRole('link', { name: campaign })
        .click();
      await page.getByRole('link', { name: 'Crypt' }).click();
    }
    await page.getByRole('button', { name: /^Options for / }).click();
    await page.getByRole('button', { name: 'Delete scene' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete scene' }).click();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
  }
  await page.goto('/library');
  await expect(card.getByText('Not in any scene')).toBeVisible();
  await card.getByRole('button', { name: `Options for ${mapName}` }).click();
  await page.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete image' }).click();
  await expect(card).toHaveCount(0);
});
