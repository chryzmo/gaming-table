import { expect, test, type Browser, type Page } from '@playwright/test';
import {
  distinctAddress,
  e2eDM,
  e2eOtherDM,
  goToTable,
  mediaE2E,
  signIn,
  uniqueName,
} from './fixtures.ts';

// M1 acceptance (docs/ROADMAP.md): guest onboarding, isolation and
// revocation, demonstrated across separate browser profiles. With LiveKit
// (scripts/e2e.sh) it also shows the four guests and the DM in one call (M2).

async function createCampaign(page: Page, name: string): Promise<string> {
  await page.goto('/');
  await page.getByLabel('New campaign name').fill(name);
  await page.getByRole('button', { name: 'Create campaign' }).click();
  await page.getByRole('list', { name: 'Campaigns' }).getByRole('link', { name }).click();
  await expect(page.getByRole('heading', { name })).toBeVisible();
  return new URL(page.url()).pathname.split('/').at(-1) ?? '';
}

async function guestJoins(browser: Browser, link: string, displayName: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(link);
  await page.getByLabel('Your display name').fill(displayName);
  await distinctAddress(page);
  await page.getByRole('button', { name: 'Join the table' }).click();
  await expect(page.getByRole('heading', { name: 'Waiting room' })).toBeVisible();
  return { context, page };
}

test('four guests join one shared link without accounts and are admitted together', async ({
  page,
  browser,
}) => {
  // With voice/video, five browsers encode and decode video at once.
  test.slow();
  await signIn(page, e2eDM);
  const campaignId = await createCampaign(page, uniqueName('Acceptance'));
  await page.getByRole('button', { name: 'Create invitation link' }).click();
  const link = await page.getByLabel('Share this link with your players').inputValue();

  const names = ['Grog', 'Pike', 'Vex', 'Scanlan'];
  const guests = [];
  for (const name of names) guests.push(await guestJoins(browser, link, name));

  const live = page.getByRole('region', { name: 'Live session' });
  await expect(live.getByText('Not started · 4 waiting')).toBeVisible();
  // Waiting guests see nobody else.
  for (const g of guests) await expect(g.page.getByRole('list')).toHaveCount(0);

  await goToTable(page);
  await page.getByRole('button', { name: 'Start session' }).click();
  for (const [i, g] of guests.entries()) {
    await expect(g.page.getByText(`You’re in the session, ${names[i] ?? ''}.`)).toBeVisible();
    await expect(g.page.getByRole('button', { name: 'Players here (4)' })).toBeVisible();
  }
  // M2: all five are in the voice/video call together.
  if (mediaE2E) {
    for (const p of [page, ...guests.map((g) => g.page)]) {
      await expect(
        p.getByRole('list', { name: 'Call participants' }).getByRole('listitem'),
      ).toHaveCount(5, { timeout: 20_000 });
    }
  }

  // The DM's player list shows all four identities.
  await page.getByRole('link', { name: 'Back to campaign page' }).click();
  const players = page.getByRole('list', { name: 'Players', exact: true });
  for (const name of names) await expect(players.getByText(name)).toBeVisible();

  // Returning guests are recognized: a reload goes straight back in.
  const first = guests[0];
  if (!first) throw new Error('no guest');
  await first.page.reload();
  await expect(first.page.getByText('You’re in the session, Grog.')).toBeVisible();

  // Revoking the link stops newcomers but not players already in (D20).
  await page.getByRole('button', { name: 'Revoke link' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke link' }).click();
  const late = await browser.newContext();
  const latePage = await late.newPage();
  await latePage.goto(link);
  await expect(latePage.getByRole('alert')).toContainText(/invalid or has been revoked/);
  await first.page.reload();
  await expect(first.page.getByText('You’re in the session, Grog.')).toBeVisible();

  // Guests have no access to DM pages or APIs.
  const dmApi = await first.page.request.get('/api/campaigns');
  expect(dmApi.status()).toBe(401);
  const dmPage = await first.page.request.get(`/api/campaigns/${campaignId}/guests`);
  expect(dmPage.status()).toBe(401);

  for (const g of [...guests.map((x) => x.context), late]) await g.close();
});

test('campaigns, players and live sessions are isolated between DMs and campaigns', async ({
  page,
  browser,
}) => {
  await signIn(page, e2eDM);
  const mine = await createCampaign(page, uniqueName('Mine'));
  await page.getByRole('button', { name: 'Create invitation link' }).click();
  const link = await page.getByLabel('Share this link with your players').inputValue();
  const other = await createCampaign(page, uniqueName('Other of mine'));

  // A guest of one campaign cannot enter another campaign of the same DM.
  const guest = await guestJoins(browser, link, 'Grog');
  await guest.page.goto(`/play/${other}`);
  await expect(guest.page.getByRole('heading', { name: 'You’re not in this game' })).toBeVisible();
  const session = await guest.page.request.get(`/api/play/${other}/session`);
  expect(await session.json()).toEqual({ campaign: null, guest: null });

  // Another DM sees none of it, by page or API.
  const otherDMContext = await browser.newContext();
  const otherDM = await otherDMContext.newPage();
  await signIn(otherDM, e2eOtherDM);
  await expect(otherDM.getByRole('link', { name: /Mine/ })).toHaveCount(0);
  await otherDM.goto(`/campaigns/${mine}`);
  await expect(otherDM.getByRole('heading', { name: 'Campaign not found' })).toBeVisible();
  for (const path of [
    `/api/campaigns/${mine}`,
    `/api/campaigns/${mine}/invitation`,
    `/api/campaigns/${mine}/guests`,
  ]) {
    expect((await otherDM.request.get(path)).status(), path).toBe(404);
  }
  expect((await otherDM.request.delete(`/api/campaigns/${mine}/invitation`)).status()).toBe(404);

  // The other DM cannot open a live connection to the campaign.
  const liveURL = new URL(`/api/campaigns/${mine}/live`, otherDM.url()).href.replace(/^http/, 'ws');
  const wsResult = await otherDM.evaluate(
    (url) =>
      new Promise<string>((resolve) => {
        const ws = new WebSocket(url);
        ws.onmessage = () => {
          resolve('message');
        };
        ws.onclose = () => {
          resolve('closed');
        };
      }),
    liveURL,
  );
  expect(wsResult).toBe('closed');

  // Nothing the other DM tried changed the first DM's campaign.
  await page.goto(`/campaigns/${mine}`);
  await expect(page.getByLabel('Share this link with your players')).toHaveValue(link);
  await expect(page.getByRole('list', { name: 'Players', exact: true })).toContainText('Grog');

  await guest.context.close();
  await otherDMContext.close();
});
