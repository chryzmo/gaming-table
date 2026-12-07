import { expect, type Page } from '@playwright/test';

/** DM accounts created by the Playwright web server command (see playwright.config.ts). */
export const e2eDM = {
  username: 'e2e-dm',
  // Throwaway credential for a disposable test database.
  password: 'e2e only - not a real credential',
} as const;

export const e2eOtherDM = {
  username: 'e2e-other-dm',
  password: 'e2e only - not a real credential',
} as const;

export const e2eAccounts = [e2eDM, e2eOtherDM] as const;

/** Whether scripts/e2e.sh started LiveKit, so voice/video can be tested. */
export const mediaE2E = !!process.env.GT_E2E_LIVEKIT_API_KEY;

export async function signIn(page: Page, account: { username: string; password: string }) {
  await page.goto('/login');
  await page.getByLabel('Username').fill(account.username);
  await page.getByLabel('Password').fill(account.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText(`Signed in as ${account.username}`)).toBeVisible();
}

/** A name unlikely to collide with other tests sharing the database. */
export function uniqueName(prefix: string) {
  return `${prefix} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}
