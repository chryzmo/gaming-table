import { expect, test } from '@playwright/test';

test('frontend is served by the Go server and reports healthy', async ({ page }) => {
  // Console errors include Content-Security-Policy violations.
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(error.message));

  const response = await page.goto('/login');
  expect(response?.status()).toBe(200);
  await expect(page.getByRole('heading', { name: 'Gaming Table' })).toBeVisible();
  await expect(page.getByRole('status')).toHaveText('Server is running');
  expect(consoleErrors).toEqual([]);
});

test('unknown client-side routes fall back to the application', async ({ page }) => {
  const response = await page.goto('/some/client/route');
  expect(response?.status()).toBe(200);
  await expect(page.getByRole('heading', { name: 'Gaming Table' })).toBeVisible();
});

test('responses carry security headers', async ({ request }) => {
  for (const path of ['/', '/api/health']) {
    const response = await request.get(path);
    const headers = response.headers();
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['x-frame-options']).toBe('DENY');
    expect(headers['content-security-policy']).toContain("default-src 'self'");
  }
});

test('unknown API routes return a JSON error', async ({ request }) => {
  const response = await request.get('/api/does-not-exist');
  expect(response.status()).toBe(404);
  expect(await response.json()).toEqual({
    error: { code: 'not_found', message: 'no such API endpoint' },
  });
});
