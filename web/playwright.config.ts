import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig, devices } from '@playwright/test';
import { e2eAccounts, mediaE2E } from './e2e/fixtures.ts';

// End-to-end tests run against the real Go server serving the production
// frontend build (run `npm run build` first; `make e2e` does both).
//
// Set GT_E2E_BASE_URL to test an already running installation instead (for
// example a Compose stack; see docs/DEVELOPMENT.md). Its operator must have
// created the e2eAccounts DM accounts.
/**
 * Writes a one-second 440 Hz tone (16-bit mono WAV), which Chromium's fake
 * microphone loops: continuous sound, unlike the default short beeps, so the
 * media server's speaker detection reliably hears it.
 */
function writeTone(): string {
  const rate = 48_000;
  const samples = rate;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(1, 22); // mono
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) {
    wav.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 16_000), 44 + i * 2);
  }
  const path = join(tmpdir(), 'gaming-table-e2e-tone.wav');
  writeFileSync(path, wav);
  return path;
}

const port = Number(process.env.GT_E2E_PORT ?? 4180);
const external = process.env.GT_E2E_BASE_URL;
const baseURL = external ?? `http://127.0.0.1:${String(port)}`;

export default defineConfig({
  testDir: './e2e',
  // With voice/video, every multi-browser test also encodes and decodes video.
  timeout: mediaE2E ? 60_000 : 30_000,
  // Unset: Playwright's default (half the CPU cores). scripts/e2e.sh lowers it
  // on Docker Desktop, where media through port forwarding costs more.
  ...(process.env.GT_E2E_WORKERS ? { workers: Number(process.env.GT_E2E_WORKERS) } : {}),
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL,
    trace: 'retain-on-failure',
    // For a local test of the remote install, whose certificate comes from
    // Caddy's local CA (docs/REMOTE-INSTALL.md). Never set against real hosts.
    ignoreHTTPSErrors: process.env.GT_E2E_IGNORE_HTTPS_ERRORS === '1',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        // Synthetic camera (test pattern) and microphone (a steady tone),
        // granted without a prompt.
        launchOptions: {
          args: [
            '--use-fake-ui-for-media-stream',
            '--use-fake-device-for-media-stream',
            `--use-file-for-fake-audio-capture=${writeTone()}`,
          ],
        },
      },
    },
  ],
  webServer: external
    ? undefined
    : {
        // A fresh data directory per run keeps tests independent of local state.
        // DM accounts are created through the real CLI, as an operator would.
        // Run through bash explicitly: on Windows the default shell is cmd.exe.
        command: 'bash scripts/e2e-server.sh',
        cwd: '..',
        url: `${baseURL}/api/health`,
        env: {
          GT_E2E_ACCOUNTS: e2eAccounts.map((a) => `${a.username}:${a.password}`).join('\n'),
          GT_ADDR: `127.0.0.1:${String(port)}`,
          GT_DATA_DIR: 'web/.e2e-data',
          GT_WEB_DIR: 'web/dist',
          GT_LOG_FORMAT: 'text',
          // Plain HTTP on loopback; production keeps Secure cookies.
          GT_COOKIE_SECURE: 'false',
          // Browsers reach the server from loopback; tests give guests their own
          // addresses in X-Forwarded-For (distinctAddress in e2e/fixtures.ts).
          GT_TRUSTED_PROXIES: '127.0.0.1,::1',
          // Voice/video against the throwaway LiveKit of scripts/e2e.sh.
          ...(mediaE2E
            ? {
                GT_LIVEKIT_URL: process.env.GT_E2E_LIVEKIT_URL ?? '',
                GT_LIVEKIT_API_KEY: process.env.GT_E2E_LIVEKIT_API_KEY ?? '',
                GT_LIVEKIT_API_SECRET: process.env.GT_E2E_LIVEKIT_API_SECRET ?? '',
              }
            : {}),
        },
        reuseExistingServer: false,
        timeout: 180_000,
        stdout: 'pipe',
      },
});
