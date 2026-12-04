import { defineConfig, devices } from '@playwright/test';

// End-to-end tests run against the real Go server serving the production
// frontend build (run `npm run build` first; `make e2e` does both).
const port = Number(process.env.GT_E2E_PORT ?? 4180);
const baseURL = `http://127.0.0.1:${String(port)}`;

export default defineConfig({
  testDir: './e2e',
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    // A fresh data directory per run keeps tests independent of local state.
    command: 'rm -rf web/.e2e-data && go run ./cmd/gaming-table serve',
    cwd: '..',
    url: `${baseURL}/api/health`,
    env: {
      GT_ADDR: `127.0.0.1:${String(port)}`,
      GT_DATA_DIR: 'web/.e2e-data',
      GT_WEB_DIR: 'web/dist',
      GT_LOG_FORMAT: 'text',
    },
    reuseExistingServer: false,
    timeout: 180_000,
    stdout: 'pipe',
  },
});
