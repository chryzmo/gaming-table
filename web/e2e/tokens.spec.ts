import { crc32, deflateSync } from 'node:zlib';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { e2eDM, goToTable, signIn, uniqueName } from './fixtures.ts';

/** A plain w×h grey PNG. */
function makePNG(w: number, h: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // greyscale
  const rows = Buffer.alloc((w + 1) * h, 0x80);
  for (let y = 0; y < h; y++) rows[y * (w + 1)] = 0; // filter: none
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// See waiting-room.spec.ts.
const livekitTeardownNoise =
  /^(DataChannel error on \w+: User-Initiated Abort|publisher data channel '\w+' closed unexpectedly)/;

async function joinAs(browser: Browser, link: string, name: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && !livekitTeardownNoise.test(m.text())) errors.push(m.text());
  });
  await page.goto(link);
  await page.getByLabel('Your display name').fill(name);
  await page.getByRole('button', { name: 'Join the table' }).click();
  return { context, page, errors };
}

/** A token's centre in map pixels, from its element's position and size. */
const tokenCentre = (page: Page, name: string) =>
  page
    .getByRole('list', { name: 'Tokens' })
    .getByRole('button', { name, exact: true })
    .locator('xpath=..')
    .evaluate((li: HTMLElement) => {
      const size = parseFloat(li.style.width);
      return {
        x: Math.round(parseFloat(li.style.left) + size / 2),
        y: Math.round(parseFloat(li.style.top) + size / 2),
      };
    });

async function addToken(page: Page, name: string, color: string, hidden: boolean, art: string) {
  await page.getByRole('button', { name: 'Add token' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add token' });
  await dialog
    .getByRole('list', { name: 'Starter art (optional)' })
    .getByRole('button', { name: art })
    .click();
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByRole('radio', { name: color }).check();
  await dialog.getByRole('radio', { name: 'Huge' }).check();
  if (hidden) await dialog.getByLabel('Hidden from players').check();
  await dialog.getByRole('button', { name: 'Add token' }).click();
  await expect(dialog).toHaveCount(0);
  // Deselect, back to "Add token".
  await page.getByRole('button', { name: 'Done' }).click();
}

test('tokens: hidden ones stay private, moves reach everyone and survive a reload', async ({
  page,
  browser,
}) => {
  await signIn(page, e2eDM);
  await page.goto('/library');
  const mapName = uniqueName('Crypt');
  await page.getByLabel('Upload as').selectOption('map');
  await page.getByLabel('Upload images').setInputFiles({
    name: `${mapName}.png`,
    mimeType: 'image/png',
    buffer: makePNG(400, 300),
  });
  await expect(page.getByRole('listitem', { name: mapName })).toBeVisible();

  await page.goto('/');
  const campaignName = uniqueName('Token campaign');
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
  await addToken(page, 'Goblin', 'Green', false, 'Goblin');
  await addToken(page, 'Assassin', 'Purple', true, 'Rogue');
  await expect(page.getByRole('button', { name: 'Assassin (hidden from players)' })).toBeVisible();
  await page.getByRole('button', { name: 'Show to players' }).click();
  await page.getByRole('button', { name: 'Start session' }).click();

  const grog = await joinAs(browser, link, 'Grog');
  const pike = await joinAs(browser, link, 'Pike');
  try {
    for (const p of [grog.page, pike.page]) {
      await expect(p.getByRole('button', { name: 'Goblin', exact: true })).toBeVisible();
    }
    // The hidden token is not on the players' pages at all, art included.
    await expect(grog.page.getByRole('button', { name: /Assassin/ })).toHaveCount(0);
    expect(await grog.page.content()).not.toContain('Assassin');
    expect(await grog.page.content()).not.toContain('rogue');

    // Starter art: the bundled silhouette is drawn on the token, and loads.
    const art = grog.page
      .getByRole('button', { name: 'Goblin', exact: true })
      .locator('[data-art="goblin"]');
    await expect(art).toBeVisible();
    expect(await art.evaluate((el) => getComputedStyle(el).maskImage)).toContain(
      '/tokens/goblin.svg',
    );
    const svg = await grog.page.request.get('/tokens/goblin.svg');
    expect(svg.ok()).toBe(true);
    expect(svg.headers()['content-type']).toContain('image/svg+xml');

    // Grog drags the goblin with the mouse; everyone sees where it lands.
    const start = await tokenCentre(grog.page, 'Goblin');
    const box = await grog.page.getByRole('button', { name: 'Goblin', exact: true }).boundingBox();
    if (!box) throw new Error('goblin not laid out');
    await grog.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await grog.page.mouse.down();
    await grog.page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 + 30, {
      steps: 8,
    });
    await grog.page.mouse.up();
    const dropped = await tokenCentre(grog.page, 'Goblin');
    expect(dropped.x).toBeGreaterThan(start.x);
    expect(dropped.y).toBeGreaterThan(start.y);
    for (const p of [pike.page, page]) {
      await expect.poll(() => tokenCentre(p, 'Goblin')).toEqual(dropped);
    }

    // Pike nudges it with the keyboard.
    await pike.page.getByRole('button', { name: 'Goblin', exact: true }).focus();
    await pike.page.keyboard.press('ArrowLeft');
    await expect.poll(() => tokenCentre(page, 'Goblin')).not.toEqual(dropped);
    const nudged = await tokenCentre(page, 'Goblin');
    expect(nudged.x).toBeLessThan(dropped.x);
    await expect.poll(() => tokenCentre(grog.page, 'Goblin')).toEqual(nudged);

    // Revealing the hidden token shows it to the players.
    await page.getByRole('button', { name: 'Assassin (hidden from players)' }).click();
    await page.getByRole('button', { name: 'Reveal to players' }).click();
    await expect(grog.page.getByRole('button', { name: 'Assassin', exact: true })).toBeVisible();

    // A reload (reconnection) recovers the current positions.
    await grog.page.reload();
    await expect(grog.page.getByRole('button', { name: 'Goblin', exact: true })).toBeVisible();
    expect(await tokenCentre(grog.page, 'Goblin')).toEqual(nudged);

    expect(grog.errors).toEqual([]);
    expect(pike.errors).toEqual([]);
  } finally {
    await grog.context.close();
    await pike.context.close();
  }
});
