import { crc32 } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { e2eDM, e2eOtherDM, goToTable, signIn, uniqueName } from './fixtures.ts';

// A 2×2 PNG.
const tinyPNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP4z8DAwMDAwMDAAAAdAAEi3H8BAAAAAElFTkSuQmCC',
  'base64',
);

/** Two pages of different sizes; page one paints a solid red map. */
function makePDF(): Buffer {
  const paint = '1 0 0 rg 0 0 240 160 re f\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 160] /Contents 5 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 50 50] >>',
    `<< /Length ${String(paint.length)} >>\nstream\n${paint}endstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((obj, i) => {
    const offset = pdf.length;
    pdf += `${String(i + 1)} 0 obj\n${obj}\nendobj\n`;
    return `${String(offset).padStart(10, '0')} 00000 n \n`;
  });
  return Buffer.from(
    `${pdf}xref\n0 6\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${String(pdf.length)}\n%%EOF\n`,
  );
}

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

test('a DM organizes images into folders that other DMs cannot see', async ({ browser }) => {
  const ownerContext = await browser.newContext();
  const otherContext = await browser.newContext();
  try {
    const page = await ownerContext.newPage();
    await signIn(page, e2eDM);
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Library' })
      .click();
    await expect(page.getByRole('heading', { name: 'Library' })).toBeVisible();

    const folder = uniqueName('Crypts');
    const image = uniqueName('Crypt map');
    await page.getByText('Manage folders').click();
    await page.getByLabel('New folder').fill(folder);
    await page.getByRole('button', { name: 'Add folder' }).click();
    await expect(page.getByRole('listitem', { name: folder })).toContainText('0 images');

    // Viewing a folder makes uploads go into it.
    await page
      .getByRole('combobox', { name: 'Folder', exact: true })
      .selectOption({ label: `${folder} (0)` });
    await expect(page.getByLabel('Upload into')).toHaveText(new RegExp(folder));
    await page.getByLabel('Upload images').setInputFiles({
      name: `${image}.png`,
      mimeType: 'image/png',
      buffer: tinyPNG,
    });
    const card = page.getByRole('listitem', { name: image });
    await expect(card).toContainText(`In folder “${folder}”`);
    await expect(page.getByRole('listitem', { name: folder })).toContainText('1 image');

    // Another DM sees neither the folder nor the image, and cannot use the folder.
    const other = await otherContext.newPage();
    await signIn(other, e2eOtherDM);
    const otherList = (await (await other.request.get('/api/assets')).json()) as {
      folders: { name: string }[];
    };
    expect(otherList.folders.map((f) => f.name)).not.toContain(folder);
    const ownList = (await (await page.request.get('/api/assets')).json()) as {
      folders: { id: string; name: string }[];
    };
    const folderId = ownList.folders.find((f) => f.name === folder)?.id;
    if (!folderId) throw new Error('folder not listed');
    expect((await other.request.delete(`/api/folders/${folderId}`)).status()).toBe(404);

    // Deleting the folder keeps the image.
    await page.getByRole('button', { name: `Delete ${folder}` }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete folder' }).click();
    await expect(page.getByRole('listitem', { name: folder })).toHaveCount(0);
    await page.getByRole('combobox', { name: 'Folder', exact: true }).selectOption('all');
    await expect(card).toBeVisible();
    await expect(card).not.toContainText('In folder');

    await card.getByRole('button', { name: `Options for ${image}` }).click();
    await card.getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete image' }).click();
    await expect(card).toHaveCount(0);
  } finally {
    await ownerContext.close();
    await otherContext.close();
  }
});

test('the DM imports a PDF map from the live table without closing its WebSocket', async ({
  page,
}) => {
  let sockets = 0;
  let closed = 0;
  page.on('websocket', (ws) => {
    if (!new URL(ws.url()).pathname.endsWith('/live')) return;
    sockets++;
    ws.on('close', () => closed++);
  });
  await signIn(page, e2eDM);
  const campaign = uniqueName('Library at the table');
  await page.getByLabel('New campaign name').fill(campaign);
  await page.getByRole('button', { name: 'Create campaign' }).click();
  await page.getByRole('link', { name: campaign }).click();
  await goToTable(page);
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('button', { name: 'End session' })).toBeVisible();
  const location = page.url();
  const before = { sockets, closed };
  expect(before.sockets - before.closed).toBe(1);

  const library = page.getByRole('button', { name: 'Library' });
  await library.click();
  const upload = page.getByLabel('Upload images');
  const map = uniqueName('PDF map');
  const pdf = { name: `${map}.pdf`, mimeType: 'application/pdf', buffer: makePDF() };
  await upload.setInputFiles(pdf);
  const picker = page.getByRole('dialog', { name: `Choose pages from ${pdf.name}` });
  await picker.getByRole('checkbox', { name: /Page 1/ }).check();
  await picker.getByRole('button', { name: 'Import map' }).click();
  const card = page.getByRole('listitem', { name: `${map} page 1` });
  await expect(card).toContainText('Map · 480×320');
  const thumbnail = card.locator('img');
  const thumbnailUrl = await thumbnail.getAttribute('src');
  if (!thumbnailUrl) throw new Error('missing map image URL');
  const raster = await page.request.get(thumbnailUrl);
  expect(raster.headers()['content-type']).toBe('image/png');
  expect(
    await thumbnail.evaluate(async (img: HTMLImageElement) => {
      await img.decode();
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      ctx?.drawImage(img, 0, 0);
      return Array.from(ctx?.getImageData(10, 10, 1, 1).data ?? []);
    }),
  ).toEqual([255, 0, 0, 255]);

  await page.getByLabel('Upload as').selectOption('token');
  await upload.setInputFiles(pdf);
  await expect(page.getByRole('alert')).toContainText('PDFs can only be uploaded as maps.');
  await page.getByRole('button', { name: `Dismiss ${pdf.name}` }).click();
  await page.getByLabel('Upload as').selectOption('map');
  await upload.setInputFiles({ ...pdf, name: 'bad.pdf', buffer: Buffer.from('%PDF-1.4\n') });
  await expect(page.getByRole('alert')).toContainText('Could not import the PDF page');

  await library.click();
  await expect(page.getByRole('heading', { name: 'Library', exact: true })).toHaveCount(0);
  await expect(page).toHaveURL(location);
  expect({ sockets, closed }).toEqual(before);
  await page.getByRole('button', { name: 'Map', exact: true }).click();
  await page.getByRole('button', { name: 'New scene' }).click();
  await expect(
    page.getByRole('dialog', { name: 'New scene' }).getByRole('button', { name: map }),
  ).toBeVisible();
});
