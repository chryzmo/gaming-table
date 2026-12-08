import { expect, test } from '@playwright/test';
import { e2eDM, e2eOtherDM, signIn, uniqueName } from './fixtures.ts';

test('DM creates, renames and deletes campaigns, and changes persist', async ({ page }) => {
  await signIn(page, e2eDM);
  const first = uniqueName('Curse of the Mists');
  const second = uniqueName('Sunless Depths');
  const renamed = uniqueName('Sunlit Depths');
  const list = page.getByRole('list', { name: 'Campaigns' });

  for (const name of [first, second]) {
    await page.getByLabel('New campaign name').fill(name);
    await page.getByRole('button', { name: 'Create campaign' }).click();
    await expect(list.getByRole('link', { name })).toBeVisible();
  }

  await page.reload();
  await expect(list.getByRole('link', { name: first })).toBeVisible();

  await list.getByRole('link', { name: second }).click();
  await expect(page.getByRole('heading', { name: second })).toBeVisible();
  await page.getByRole('button', { name: 'Campaign settings' }).click();
  await page.getByRole('button', { name: 'Rename' }).click();
  await page.getByLabel('Campaign name').fill(renamed);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: renamed })).toBeVisible();

  await page.getByRole('button', { name: 'Campaign settings' }).click();
  await page.getByRole('button', { name: 'Delete campaign' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText(renamed);
  await dialog.getByRole('button', { name: 'Delete permanently' }).click();

  await expect(page.getByRole('heading', { name: 'Your campaigns' })).toBeVisible();
  await expect(list.getByRole('link', { name: first })).toBeVisible();
  await expect(page.getByText(renamed)).toHaveCount(0);
  await page.reload();
  await expect(list.getByRole('link', { name: first })).toBeVisible();
  await expect(page.getByText(renamed)).toHaveCount(0);
});

test('another DM cannot see or open a campaign', async ({ browser }) => {
  const ownerContext = await browser.newContext();
  const otherContext = await browser.newContext();
  try {
    const owner = await ownerContext.newPage();
    await signIn(owner, e2eDM);
    const name = uniqueName('Private campaign');
    await owner.getByLabel('New campaign name').fill(name);
    await owner.getByRole('button', { name: 'Create campaign' }).click();
    await owner.getByRole('link', { name }).click();
    await expect(owner.getByRole('heading', { name })).toBeVisible();
    const campaignURL = owner.url();
    expect(campaignURL).toMatch(/\/campaigns\/[a-z2-7]{26}$/);

    const other = await otherContext.newPage();
    await signIn(other, e2eOtherDM);
    await expect(other.getByRole('heading', { name: 'Your campaigns' })).toBeVisible();
    await expect(other.getByText(name)).toHaveCount(0);

    await other.goto(campaignURL);
    await expect(other.getByRole('heading', { name: 'Campaign not found' })).toBeVisible();
    await expect(other.getByText(name)).toHaveCount(0);

    const apiResponse = await other.request.get(
      campaignURL.replace('/campaigns/', '/api/campaigns/'),
    );
    expect(apiResponse.status()).toBe(404);
  } finally {
    await ownerContext.close();
    await otherContext.close();
  }
});
