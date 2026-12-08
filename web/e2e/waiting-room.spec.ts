import { expect, test, type Browser, type Page } from '@playwright/test';
import { e2eDM, signIn, uniqueName } from './fixtures.ts';

async function setUpCampaign(page: Page) {
  await signIn(page, e2eDM);
  const name = uniqueName('Live');
  await page.getByLabel('New campaign name').fill(name);
  await page.getByRole('button', { name: 'Create campaign' }).click();
  await page.getByRole('list', { name: 'Campaigns' }).getByRole('link', { name }).click();
  await page.getByRole('button', { name: 'Create invitation link' }).click();
  const link = await page.getByLabel('Share this link with your players').inputValue();
  return { name, link };
}

// When a session ends, the server deletes the call's room while the browser is
// leaving it; livekit-client then logs its data channels' closure as errors.
// Harmless, and timing-dependent, so not counted as an application error.
const livekitTeardownNoise =
  /^(DataChannel error on \w+: User-Initiated Abort|publisher data channel '\w+' closed unexpectedly)/;

async function joinAs(browser: Browser, link: string, displayName: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && !livekitTeardownNoise.test(m.text())) errors.push(m.text());
  });
  await page.goto(link);
  await page.getByLabel('Your display name').fill(displayName);
  await page.getByRole('button', { name: 'Join' }).click();
  return { context, page, errors };
}

test('guests wait until the DM starts, late arrivals go straight in, removal is immediate', async ({
  page,
  browser,
}) => {
  const { link } = await setUpCampaign(page);
  const live = page.getByRole('region', { name: 'Live session' });
  await expect(live.getByText(/Not started/)).toBeVisible();

  const grog = await joinAs(browser, link, 'Grog');
  await expect(grog.page.getByRole('heading', { name: 'Waiting room' })).toBeVisible();
  await expect(grog.page.getByText(/let in automatically/)).toBeVisible();
  await expect(live.getByRole('heading', { name: 'Waiting room (1)' })).toBeVisible();
  await expect(live.getByRole('list', { name: 'Connected players' })).toContainText('Grog');

  // D19: starting the session admits everyone waiting, without reloads.
  await live.getByRole('button', { name: 'Start session' }).click();
  await expect(live.getByText(/Session in progress/)).toBeVisible();
  await expect(grog.page.getByText('You’re in the session, Grog.')).toBeVisible();

  // Arriving while live: admitted directly.
  const pike = await joinAs(browser, link, 'Pike');
  await expect(pike.page.getByText('You’re in the session, Pike.')).toBeVisible();
  await expect(grog.page.getByRole('list', { name: 'Players here' })).toContainText('Pike');
  await expect(live.getByRole('heading', { name: 'In the session (2)' })).toBeVisible();
  // The DM's Players panel picks up both newcomers without a reload.
  const players = page.getByRole('list', { name: 'Players', exact: true });
  await expect(players).toContainText('Grog');
  await expect(players).toContainText('Pike');

  // A DM reload (temporary disconnection) does not end the session.
  await page.reload();
  await expect(live.getByText(/Session in progress/)).toBeVisible();

  // Removal disconnects the player at once.
  await page.getByRole('button', { name: 'Remove Pike' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove player' }).click();
  await expect(
    pike.page.getByRole('heading', { name: 'You’ve been removed from this game' }),
  ).toBeVisible();
  await expect(live.getByRole('heading', { name: 'In the session (1)' })).toBeVisible();

  // Ending returns players to the waiting room.
  await live.getByRole('button', { name: 'End session' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'End session' }).click();
  await expect(grog.page.getByText(/The session has ended/)).toBeVisible();
  await expect(live.getByText(/Not started/)).toBeVisible();

  // No CSP violations or other console errors for players.
  expect(grog.errors).toEqual([]);
  await grog.context.close();
  await pike.context.close();
});

test('deleting a campaign disconnects its players', async ({ page, browser }) => {
  const { name, link } = await setUpCampaign(page);
  const grog = await joinAs(browser, link, 'Grog');
  await expect(grog.page.getByRole('heading', { name: 'Waiting room' })).toBeVisible();
  await page.getByRole('button', { name: 'Delete campaign' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete permanently' }).click();
  await expect(page.getByRole('link', { name })).toHaveCount(0);
  await expect(
    grog.page.getByRole('heading', { name: 'This game no longer exists' }),
  ).toBeVisible();
  await grog.context.close();
});
