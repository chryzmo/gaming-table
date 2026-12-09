import { connect, createServer, type Socket } from 'node:net';
import { expect, test, type Browser, type Page } from '@playwright/test';
import {
  distinctAddress,
  e2eDM,
  goToTable,
  makePNG,
  mediaE2E,
  signIn,
  tokenCentre,
  uniqueName,
} from './fixtures.ts';

// Network interruptions: a player, then the DM, lose their connection to the
// application in the middle of a session while the table changes, and
// recover everything; their call keeps working.
//
// Each browser reaches the application through a TCP relay that the test
// cuts: connections drop without a close frame and new ones are refused, as
// when a network goes away. (Chromium's offline emulation is no substitute:
// open WebSockets stay up and even answer pings, and the call's media is not
// affected at all.) The call goes straight to LiveKit and is not cut here;
// losing the media path is a manual check (docs/ROADMAP.md, M7).

test.skip(!!process.env.GT_E2E_BASE_URL, 'the relay forwards to the local test server only');

/** A TCP relay to the test server that can be cut and restored. */
async function relay(target: string) {
  const { hostname, port } = new URL(target);
  const open = new Set<Socket>();
  let cut = false;
  const server = createServer((client) => {
    if (cut) {
      client.destroy();
      return;
    }
    const upstream = connect(Number(port), hostname);
    open.add(client);
    open.add(upstream);
    const close = () => {
      client.destroy();
      upstream.destroy();
      open.delete(client);
      open.delete(upstream);
    };
    client.on('error', close).on('close', close);
    upstream.on('error', close).on('close', close);
    client.pipe(upstream).pipe(client);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('relay not listening');
  return {
    url: `http://127.0.0.1:${String(address.port)}`,
    /** Drops every connection, without closing handshakes, and refuses new ones. */
    cut() {
      cut = true;
      for (const s of open) s.resetAndDestroy();
      open.clear();
    },
    restore() {
      cut = false;
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of open) s.destroy();
        server.close(() => {
          resolve();
        });
      }),
  };
}
type Relay = Awaited<ReturnType<typeof relay>>;

/** A browser context that reaches the application only through net. */
async function browserVia(browser: Browser, net: Relay) {
  const context = await browser.newContext({ baseURL: net.url });
  const page = await context.newPage();
  return {
    context,
    page,
    lose() {
      net.cut();
    },
    regain() {
      net.restore();
    },
  };
}

const tiles = (p: Page) => p.getByRole('list', { name: 'Call participants' });

/** Each hears the other: the media server marks both as speaking. */
async function expectCall(dm: Page, player: Page, name: string) {
  if (!mediaE2E) return;
  await expect(tiles(player).getByRole('listitem')).toHaveCount(2, { timeout: 30_000 });
  await expect(tiles(player).getByRole('listitem', { name: 'Game master' })).toHaveAttribute(
    'data-speaking',
    'true',
    { timeout: 30_000 },
  );
  await expect(tiles(dm).getByRole('listitem', { name })).toHaveAttribute('data-speaking', 'true', {
    timeout: 30_000,
  });
}

async function addToken(page: Page, name: string) {
  await page.getByRole('button', { name: 'Add token' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add token' });
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByRole('radio', { name: 'Huge' }).check();
  await dialog.getByRole('button', { name: 'Add token' }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: 'Done' }).click();
}

async function roll(page: Page, expression: string, audience: string) {
  const tray = page.getByRole('complementary', { name: 'Dice' });
  if (!(await tray.isVisible())) await page.getByRole('button', { name: /^Dice/ }).click();
  await tray.getByLabel('Dice to roll').fill(expression);
  await tray.getByRole('radio', { name: audience }).check();
  await tray.getByRole('button', { name: 'Roll' }).click();
}

const rolls = (page: Page) =>
  page.getByRole('complementary', { name: 'Dice' }).getByRole('list', { name: 'Rolls' });

test('network interruptions: a player and the DM recover the table and the call', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const base = test.info().project.use.baseURL ?? '';
  const dmNet = await relay(base);
  const grogNet = await relay(base);
  const dm = await browserVia(browser, dmNet);
  const grog = await browserVia(browser, grogNet);
  try {
    const page = dm.page;
    const gp = grog.page;
    await signIn(page, e2eDM);
    await page.goto('/library');
    const mapName = uniqueName('Crypt');
    const imageName = uniqueName('Ghost');
    await page.getByLabel('Upload as').selectOption('map');
    await page.getByLabel('Upload images').setInputFiles({
      name: `${mapName}.png`,
      mimeType: 'image/png',
      buffer: makePNG(400, 300),
    });
    await expect(page.getByRole('listitem', { name: mapName })).toBeVisible();
    await page.getByLabel('Upload as').selectOption('image');
    await page.getByLabel('Upload images').setInputFiles({
      name: `${imageName}.png`,
      mimeType: 'image/png',
      buffer: makePNG(120, 160),
    });
    await expect(page.getByRole('listitem', { name: imageName })).toBeVisible();

    await page.goto('/');
    const campaignName = uniqueName('Reconnection');
    await page.getByLabel('New campaign name').fill(campaignName);
    await page.getByRole('button', { name: 'Create campaign' }).click();
    await page
      .getByRole('list', { name: 'Campaigns' })
      .getByRole('link', { name: campaignName })
      .click();
    await page.getByRole('button', { name: 'Create invitation link' }).click();
    const link = new URL(await page.getByLabel('Share this link with your players').inputValue());

    await goToTable(page);
    await page.getByRole('button', { name: 'Map', exact: true }).click();
    await page.getByRole('button', { name: 'New scene' }).click();
    const sceneDialog = page.getByRole('dialog', { name: 'New scene' });
    await sceneDialog.getByRole('button', { name: mapName }).click();
    await sceneDialog.getByRole('button', { name: 'Create scene' }).click();
    // Both start at the centre (200, 150); the wolf moves left, out of the
    // area the DM will reveal later.
    await addToken(page, 'Goblin');
    await addToken(page, 'Wolf');
    await page.getByRole('button', { name: 'Wolf', exact: true }).focus();
    await page.keyboard.press('Shift+ArrowLeft');
    await page.keyboard.press('Shift+ArrowLeft');
    await expect.poll(async () => (await tokenCentre(page, 'Wolf')).x).toBeLessThan(100);
    await page.getByRole('button', { name: 'Show to players' }).click();
    await page.getByRole('button', { name: 'Start session' }).click();

    await gp.goto(link.pathname + link.hash);
    await gp.getByLabel('Your display name').fill('Grog');
    await distinctAddress(gp);
    await gp.getByRole('button', { name: 'Join the table' }).click();
    await expect(gp.getByRole('button', { name: 'Wolf', exact: true })).toBeVisible();
    await expectCall(page, gp, 'Grog');
    await roll(gp, '1d20', 'Everyone');
    await expect(rolls(gp).getByRole('listitem', { name: /^You rolled 1d20: / })).toBeVisible();

    // Grog's network goes away.
    grog.lose();
    await expect(gp.getByText('Connection lost. Reconnecting…')).toBeVisible();
    await expect(page.getByRole('button', { name: 'People (0)' })).toBeVisible();

    // The table moves on without him: a token moves, the view narrows (the
    // wolf is now outside it), an image is presented, the DM rolls.
    await page.getByRole('button', { name: 'Goblin', exact: true }).focus();
    await page.keyboard.press('Shift+ArrowDown');
    await expect.poll(async () => (await tokenCentre(page, 'Goblin')).y).toBeGreaterThan(150);
    const goblin = await tokenCentre(page, 'Goblin');
    await page.getByRole('button', { name: 'Limit what players see' }).click();
    await expect(page.getByRole('button', { name: /^Visible area\./ })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('visible-area')).toBeVisible();
    await page.getByRole('button', { name: 'Present image' }).click();
    const picker = page.getByRole('dialog', { name: 'Present an image' });
    await picker.getByRole('button', { name: imageName }).click();
    await picker.getByRole('button', { name: 'Present to players' }).click();
    await roll(page, '1d100', 'Everyone');
    await roll(page, '4d6', 'Only me');
    await expect(rolls(page).getByRole('listitem', { name: /^You rolled 4d6: / })).toBeVisible();

    // Back online: everything that changed arrives, and nothing hidden.
    grog.regain();
    await expect(gp.getByText('Connection lost. Reconnecting…')).toHaveCount(0, {
      timeout: 30_000,
    });
    await expect(page.getByRole('button', { name: 'People (1)' })).toBeVisible();
    await expect(gp.getByRole('img', { name: 'Image shown by the game master' })).toBeVisible();
    await gp.getByRole('button', { name: 'Close image' }).click();
    await expect(gp.getByRole('region', { name: mapName })).toBeVisible();
    await expect.poll(() => tokenCentre(gp, 'Goblin')).toEqual(goblin);
    await expect(gp.getByRole('button', { name: 'Wolf', exact: true })).toHaveCount(0);
    expect(await gp.content()).not.toContain('Wolf');
    await expect(rolls(gp).getByRole('listitem', { name: /^You rolled 1d20: / })).toBeVisible();
    await expect(
      rolls(gp).getByRole('listitem', { name: /^Game master rolled 1d100: / }),
    ).toBeVisible();
    await expect(rolls(gp).getByRole('listitem')).toHaveCount(2);
    await expectCall(page, gp, 'Grog');

    // Now the DM's network goes away. The session goes on.
    dm.lose();
    await expect(page.getByText('Connection lost. Reconnecting…')).toBeVisible();
    await expect(gp.getByText('Your game master is temporarily disconnected.')).toBeVisible();
    await gp.getByRole('button', { name: 'Goblin', exact: true }).focus();
    await gp.keyboard.press('ArrowRight');
    await expect.poll(async () => (await tokenCentre(gp, 'Goblin')).x).toBeGreaterThan(goblin.x);
    const moved = await tokenCentre(gp, 'Goblin');
    await roll(gp, '2d8', 'Me and the game master');
    await expect(rolls(gp).getByRole('listitem', { name: /^You rolled 2d8: / })).toBeVisible();

    dm.regain();
    await expect(page.getByText('Connection lost. Reconnecting…')).toHaveCount(0, {
      timeout: 30_000,
    });
    await expect(gp.getByText('Your game master is temporarily disconnected.')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'End session' })).toBeVisible();
    await expect(rolls(page).getByRole('listitem', { name: /^Grog rolled 2d8: / })).toBeVisible();
    await expect(rolls(page).getByRole('listitem', { name: /^You rolled 4d6: / })).toBeVisible();
    // Still presenting; stopping (a command on the new connection) shows the
    // map with Grog's move and the visible area.
    await page.getByRole('button', { name: 'Stop presenting' }).click();
    await expect(gp.getByRole('button', { name: /^Image/ })).toHaveCount(0);
    await expect.poll(() => tokenCentre(page, 'Goblin')).toEqual(moved);
    await expect(page.getByTestId('visible-area')).toBeVisible();
    await expectCall(page, gp, 'Grog');
  } finally {
    await grog.context.close();
    await dm.context.close();
    await grogNet.close();
    await dmNet.close();
  }
});
