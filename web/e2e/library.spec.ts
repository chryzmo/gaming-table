import { crc32 } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { e2eDM, e2eOtherDM, signIn, uniqueName } from './fixtures.ts';

// A 2×2 PNG.
const tinyPNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP4z8DAwMDAwMDAAAAdAAEi3H8BAAAAAElFTkSuQmCC',
  'base64',
);

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** The PNG with a private text comment after its header. */
function pngWithComment(comment: string): Buffer {
  return Buffer.concat([
    tinyPNG.subarray(0, 33),
    pngChunk('tEXt', Buffer.from(`Comment\0${comment}`, 'latin1')),
    tinyPNG.subarray(33),
  ]);
}

test('a DM uploads images privately; metadata is removed', async ({ browser }) => {
  const ownerContext = await browser.newContext();
  const otherContext = await browser.newContext();
  const anonContext = await browser.newContext();
  try {
    const page = await ownerContext.newPage();
    const errors: string[] = [];
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    await signIn(page, e2eDM);
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Library' })
      .click();
    await expect(page.getByRole('heading', { name: 'Library' })).toBeVisible();

    const name = uniqueName('Old Mill');
    await page.getByLabel('Upload as').selectOption('map');
    await page.getByLabel('Upload images').setInputFiles({
      name: `${name}.png`,
      mimeType: 'image/png',
      buffer: pngWithComment('the DM lives at 1 Secret Lane'),
    });
    const card = page.getByRole('listitem', { name });
    await expect(card).toContainText('Map · 2×2');
    // The thumbnail actually loads (served, allowed by the CSP, decodable).
    await expect
      .poll(() => card.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBe(2);
    const fileURL = await card.locator('img').getAttribute('src');
    expect(fileURL).toMatch(/^\/api\/assets\/[a-z2-7]{26}\/file$/);
    if (!fileURL) throw new Error('no image URL');

    // Stored without the comment, served privately and safely.
    const file = await page.request.get(fileURL);
    expect(file.status()).toBe(200);
    expect(file.headers()['content-type']).toBe('image/png');
    expect(file.headers()['x-content-type-options']).toBe('nosniff');
    expect(file.headers()['cache-control']).toBe('private, no-cache');
    const bytes = await file.body();
    expect(bytes.includes('Secret Lane')).toBe(false);
    expect(bytes.subarray(0, 8)).toEqual(tinyPNG.subarray(0, 8));

    // No CSP violations or other errors so far. (The refused upload below
    // logs its HTTP 415 response.)
    expect(errors).toEqual([]);

    // SVG is refused, even when named .png.
    await page.getByLabel('Upload images').setInputFiles({
      name: 'sneaky.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      ),
    });
    await expect(page.getByRole('list', { name: 'Uploads' })).toContainText(
      'Only PNG, JPEG and WebP images can be uploaded.',
    );

    // Nobody else can see or fetch it.
    const other = await otherContext.newPage();
    await signIn(other, e2eOtherDM);
    expect((await other.request.get(fileURL)).status()).toBe(404);
    expect((await other.request.get(fileURL.replace(/\/file$/, ''))).status()).toBe(404);
    const otherList = (await (await other.request.get('/api/assets')).json()) as {
      assets: { name: string }[];
    };
    expect(otherList.assets.map((a) => a.name)).not.toContain(name);
    expect((await anonContext.request.get(fileURL)).status()).toBe(401);

    // Deleting removes it.
    await card.getByRole('button', { name: `Options for ${name}` }).click();
    await card.getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete image' }).click();
    await expect(card).toHaveCount(0);
    expect((await page.request.get(fileURL)).status()).toBe(404);
  } finally {
    await ownerContext.close();
    await otherContext.close();
    await anonContext.close();
  }
});
