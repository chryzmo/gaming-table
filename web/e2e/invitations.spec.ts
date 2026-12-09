import { expect, test, type Page } from '@playwright/test';
import { distinctAddress, e2eDM, signIn, uniqueName } from './fixtures.ts';

async function createCampaign(page: Page, name: string) {
  await page.getByLabel('New campaign name').fill(name);
  await page.getByRole('button', { name: 'Create campaign' }).click();
  await page.getByRole('list', { name: 'Campaigns' }).getByRole('link', { name }).click();
  await expect(page.getByRole('heading', { name })).toBeVisible();
}

async function createLink(page: Page): Promise<string> {
  await page.getByRole('button', { name: 'Create invitation link' }).click();
  return page.getByLabel('Share this link with your players').inputValue();
}

test('guest joins through the shared link, is remembered, and loses access when removed', async ({
  page,
  browser,
}) => {
  await signIn(page, e2eDM);
  const name = uniqueName('Invite');
  await createCampaign(page, name);
  const link = await createLink(page);
  expect(link).toMatch(/\/join#[A-Za-z0-9_-]{43}$/);

  // The guest uses a separate browser profile with no account.
  const guestContext = await browser.newContext();
  const guest = await guestContext.newPage();
  await guest.goto(link);
  await expect(guest.getByText(/You’re invited to/)).toBeVisible();
  await expect(guest.getByRole('heading', { name })).toBeVisible();
  expect(guest.url()).not.toContain('#');
  await guest.getByLabel('Your display name').fill('Grog');
  await distinctAddress(guest);
  await guest.getByRole('button', { name: 'Join the table' }).click();
  await expect(guest.getByRole('heading', { name: 'Waiting room' })).toBeVisible();
  await expect(guest.getByText(/Hi Grog/)).toBeVisible();

  // Returning: a reload keeps the identity.
  await guest.reload();
  await expect(guest.getByRole('heading', { name: 'Waiting room' })).toBeVisible();

  // The DM sees the player; revoking the link keeps them in (D20).
  await page.reload();
  await expect(page.getByLabel('Share this link with your players')).toHaveValue(link);
  const players = page.getByRole('list', { name: 'Players', exact: true });
  await expect(players.getByText('Grog')).toBeVisible();
  await page.getByRole('button', { name: 'Revoke link' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke link' }).click();
  await page.reload();
  await expect(page.getByText(/No active link/)).toBeVisible();
  await expect(page.getByLabel('Share this link with your players')).toHaveCount(0);
  await guest.reload();
  await expect(guest.getByRole('heading', { name: 'Waiting room' })).toBeVisible();

  // A newcomer cannot use the revoked link.
  const lateContext = await browser.newContext();
  const late = await lateContext.newPage();
  await late.goto(link);
  await expect(late.getByRole('alert')).toContainText(/invalid or has been revoked/);
  await expect(late.getByText(name)).toHaveCount(0);

  // Removing the player revokes their access.
  await page.getByRole('button', { name: 'Remove Grog' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove player' }).click();
  await expect(page.getByText('Nobody has joined yet.')).toBeVisible();
  await guest.reload();
  await expect(guest.getByRole('heading', { name: 'You’re not in this game' })).toBeVisible();

  await guestContext.close();
  await lateContext.close();
});

test('a new link replaces the old one for newcomers', async ({ page, browser }) => {
  await signIn(page, e2eDM);
  await createCampaign(page, uniqueName('Replace'));
  const oldLink = await createLink(page);
  const otherTab = await page.context().newPage();
  await otherTab.goto(page.url());
  await expect(otherTab.getByText(/isn’t saved in this tab/)).toBeVisible();
  await otherTab.getByRole('button', { name: 'Create new link' }).click();
  await otherTab.getByRole('alertdialog').getByRole('button', { name: 'Create new link' }).click();
  const field = otherTab.getByLabel('Share this link with your players');
  const newLink = await field.inputValue();
  expect(newLink).not.toBe(oldLink);
  await otherTab.reload();
  await expect(field).toHaveValue(newLink);
  await page.reload();
  await expect(page.getByText(/isn’t saved in this tab/)).toBeVisible();
  await expect(page.getByLabel('Share this link with your players')).toHaveCount(0);

  const ctx = await browser.newContext();
  const guest = await ctx.newPage();
  await guest.goto(oldLink);
  await expect(guest.getByRole('alert')).toContainText(/invalid or has been revoked/);
  // Opening a link is a fresh page load, not a fragment change on the same page.
  const fresh = await ctx.newPage();
  await fresh.goto(newLink);
  await expect(fresh.getByLabel('Your display name')).toBeVisible();
  await ctx.close();
});
