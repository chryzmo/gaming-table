import { defineConfig, devices } from '@playwright/test';
import { e2eAccounts } from './e2e/fixtures.ts';

// End-to-end tests run against the real Go server serving the production
// frontend build (run `npm run build` first; `make e2e` does both).
//
// Set GT_E2E_BASE_URL to test an already running installation instead (for
// example a Compose stack; see docs/DEVELOPMENT.md). Its operator must have
// created the e2eAccounts DM accounts.
const port = Number(process.env.GT_E2E_PORT ?? 4180);
const external = process.env.GT_E2E_BASE_URL;
const baseURL = external ?? `http://127.0.0.1:${String(port)}`;

export default defineConfig({
  testDir: './e2e',
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL,
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        // Synthetic camera (test pattern) and microphone (beeps), granted
        // without a prompt.
        launchOptions: {
          args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
        },
      },
    },
  ],
  webServer: external
    ? undefined
    : {
        // A fresh data directory per run keeps tests independent of local state.
        // DM accounts are created through the real CLI, as an operator would.
        command: [
          'rm -rf web/.e2e-data',
          'mkdir -p web/.e2e-data',
          'go build -o web/.e2e-data/gaming-table ./cmd/gaming-table',
          ...e2eAccounts.map(
            (a) =>
              `printf '%s\\n' '${a.password}' | web/.e2e-data/gaming-table dm create ${a.username} --password-stdin`,
          ),
          'exec web/.e2e-data/gaming-table serve',
        ].join(' && '),
        cwd: '..',
        url: `${baseURL}/api/health`,
        env: {
          GT_ADDR: `127.0.0.1:${String(port)}`,
          GT_DATA_DIR: 'web/.e2e-data',
          GT_WEB_DIR: 'web/dist',
          GT_LOG_FORMAT: 'text',
          // Plain HTTP on loopback; production keeps Secure cookies.
          GT_COOKIE_SECURE: 'false',
        },
        reuseExistingServer: false,
        timeout: 180_000,
        stdout: 'pipe',
      },
});
