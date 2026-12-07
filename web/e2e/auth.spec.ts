import { expect, test, type Page } from '@playwright/test';
import { e2eDM } from './fixtures.ts';

async function submitSignIn(page: Page, username: string, password: string) {
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test('signed-out visitors are sent to sign-in', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('heading', { name: 'Game master sign-in' })).toBeVisible();
});

test('wrong password shows an error and sets no session', async ({ page, context }) => {
  await page.goto('/login');
  await submitSignIn(page, e2eDM.username, 'definitely the wrong password');
  await expect(page.getByRole('alert')).toHaveText('Incorrect username or password.');
  expect(await context.cookies()).toEqual([]);
});

test('DM signs in, stays signed in across reloads, and signs out', async ({ page, context }) => {
  await page.goto('/');
  await submitSignIn(page, e2eDM.username, e2eDM.password);
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByText(`Signed in as ${e2eDM.username}`)).toBeVisible();

  const [cookie] = await context.cookies();
  expect(cookie).toMatchObject({ name: 'gt_dm', httpOnly: true, sameSite: 'Strict', path: '/' });

  await page.reload();
  await expect(page.getByText(`Signed in as ${e2eDM.username}`)).toBeVisible();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Game master sign-in' })).toBeVisible();
  await page.goto('/');
  await expect(page).toHaveURL(/\/login$/);
});

test('cross-site sign-in requests are rejected', async ({ request }) => {
  const response = await request.post('/api/auth/login', {
    headers: { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' },
    data: { username: e2eDM.username, password: e2eDM.password },
  });
  expect(response.status()).toBe(403);
  expect(response.headers()['set-cookie']).toBeUndefined();
});
