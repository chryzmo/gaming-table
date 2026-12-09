import { expect, test } from '@playwright/test';
import { distinctAddress, e2eDM, goToTable, signIn, uniqueName } from './fixtures.ts';

test('guests check camera and microphone in the waiting room; nothing is sent', async ({
  page,
  browser,
}) => {
  await signIn(page, e2eDM);
  const name = uniqueName('Devices');
  await page.getByLabel('New campaign name').fill(name);
  await page.getByRole('button', { name: 'Create campaign' }).click();
  await page.getByRole('list', { name: 'Campaigns' }).getByRole('link', { name }).click();
  await page.getByRole('button', { name: 'Create invitation link' }).click();
  const link = await page.getByLabel('Share this link with your players').inputValue();

  const context = await browser.newContext();
  const guest = await context.newPage();
  const mediaRequests: string[] = [];
  guest.on('request', (r) => {
    if (r.url().includes('media-token')) mediaRequests.push(r.url());
  });
  await guest.goto(link);
  await guest.getByLabel('Your display name').fill('Grog');
  await distinctAddress(guest);
  await guest.getByRole('button', { name: 'Join the table' }).click();
  await expect(guest.getByRole('heading', { name: 'Waiting room' })).toBeVisible();

  const check = guest.getByRole('region', { name: 'Camera and microphone' });
  await check.getByRole('button', { name: 'Test camera and microphone' }).click();
  const preview = check.getByLabel('Your camera preview');
  await expect(preview).toBeVisible();
  // The fake camera produces real frames.
  await expect
    .poll(async () =>
      Number(await guest.evaluate("document.querySelector('video.preview')?.videoWidth ?? 0")),
    )
    .toBeGreaterThan(0);
  // The fake microphone beeps; the meter must move.
  await expect
    .poll(async () => Number(await check.getByRole('meter').getAttribute('value')), {
      timeout: 10_000,
    })
    .toBeGreaterThan(0);
  await expect(check.getByRole('combobox', { name: 'Camera' })).toBeVisible();
  await expect(check.getByRole('combobox', { name: 'Microphone' })).toBeVisible();

  await check.getByLabel('Turn my camera on').uncheck();
  await check.getByRole('button', { name: 'Stop test' }).click();
  await expect(preview).toHaveCount(0);

  await guest.reload();
  await expect(guest.getByLabel('Turn my camera on')).not.toBeChecked();
  await expect(guest.getByLabel('Turn my microphone on')).toBeChecked();
  // No media before admission.
  expect(mediaRequests).toEqual([]);
  await context.close();
});

test('the DM can check devices before starting the session', async ({ page }) => {
  await signIn(page, e2eDM);
  const name = uniqueName('DM devices');
  await page.getByLabel('New campaign name').fill(name);
  await page.getByRole('button', { name: 'Create campaign' }).click();
  await page.getByRole('list', { name: 'Campaigns' }).getByRole('link', { name }).click();
  await goToTable(page);
  const check = page.getByRole('region', { name: 'Camera and microphone' });
  await check.getByRole('button', { name: 'Test camera and microphone' }).click();
  await expect(check.getByLabel('Your camera preview')).toBeVisible();
  // Starting the session releases the preview; the call takes over.
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByText(/^Live since/)).toBeVisible();
  await expect(page.getByLabel('Your camera preview')).toHaveCount(0);
});
