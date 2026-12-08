import { expect, type Page } from '@playwright/test';

/** DM accounts created by the Playwright web server command (see playwright.config.ts). */
// Throwaway credential for a disposable test database. When testing a real
// server (GT_E2E_BASE_URL), set GT_E2E_DM_PASSWORD to a random password used
// to create the accounts there, and disable them afterwards
// (docs/M2-NETWORK-TEST.md).
const e2ePassword = process.env.GT_E2E_DM_PASSWORD ?? 'e2e only - not a real credential';

export const e2eDM = {
  username: 'e2e-dm',
  password: e2ePassword,
} as const;

export const e2eOtherDM = {
  username: 'e2e-other-dm',
  password: e2ePassword,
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

/** From the DM's campaign page to the live table. */
export async function goToTable(page: Page) {
  await page.getByRole('link', { name: 'Go to the table' }).click();
  await expect(
    page
      .getByRole('button', { name: 'Start session' })
      .or(page.getByRole('button', { name: 'End session' })),
  ).toBeVisible();
}

/** The DM removes a connected player from the table's People list. */
export async function removeAtTable(page: Page, name: string) {
  await page.getByRole('button', { name: /^People \(/ }).click();
  await page.getByRole('button', { name: `Remove ${name}` }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove player' }).click();
}
