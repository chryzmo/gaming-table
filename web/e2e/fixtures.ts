import { crc32, deflateSync } from 'node:zlib';
import { expect, type Browser, type Page } from '@playwright/test';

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

/** A plain w×h grey PNG. */
export function makePNG(w: number, h: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // greyscale
  const rows = Buffer.alloc((w + 1) * h, 0x80);
  for (let y = 0; y < h; y++) rows[y * (w + 1)] = 0; // filter: none
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// Harmless LiveKit messages when a page closes; see waiting-room.spec.ts.
const livekitTeardownNoise =
  /^(DataChannel error on \w+: User-Initiated Abort|publisher data channel '\w+' closed unexpectedly)/;

/**
 * Gives page's guest joins their own client address. Every browser connects
 * from 127.0.0.1, and the server limits new guests per address (20 an hour),
 * which the whole suite exceeds. The test server trusts loopback as a reverse
 * proxy (playwright.config.ts), as a real install trusts Caddy, so it takes
 * the address from X-Forwarded-For. Addresses come from 198.18.0.0/15, which
 * is reserved for testing.
 */
export async function distinctAddress(page: Page) {
  const address = `198.${String(18 + Math.floor(Math.random() * 2))}.${String(Math.floor(Math.random() * 256))}.${String(1 + Math.floor(Math.random() * 254))}`;
  await page.route('**/api/join', (route) =>
    route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': address } }),
  );
}

export async function joinAs(browser: Browser, link: string, name: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && !livekitTeardownNoise.test(m.text())) errors.push(m.text());
  });
  await page.goto(link);
  await page.getByLabel('Your display name').fill(name);
  await distinctAddress(page);
  await page.getByRole('button', { name: 'Join the table' }).click();
  return { context, page, errors };
}

/** A token's centre in map pixels, from its element's position and size. */
export const tokenCentre = (page: Page, name: string) =>
  page
    .getByRole('list', { name: 'Tokens' })
    .getByRole('button', { name, exact: true })
    .locator('xpath=..')
    .evaluate((li: HTMLElement) => {
      const size = parseFloat(li.style.width);
      return {
        x: Math.round(parseFloat(li.style.left) + size / 2),
        y: Math.round(parseFloat(li.style.top) + size / 2),
      };
    });

// GT_E2E_FORCE_RELAY=1 makes every browser send media only through TURN
// relays, to prove TURN works (used against the remote install, see
// docs/REMOTE-INSTALL.md).
export const forceRelay = process.env.GT_E2E_FORCE_RELAY === '1';

/**
 * Records each page's peer connections (to inspect ICE servers and the
 * connection used) and, with forceRelay, allows only relayed candidates.
 */
export async function instrumentWebRTC(page: Page) {
  await page.addInitScript((relayOnly: boolean) => {
    const Original = window.RTCPeerConnection;
    const w = window as unknown as { peerConnections: RTCPeerConnection[] };
    w.peerConnections = [];
    const adjust = (config?: RTCConfiguration): RTCConfiguration | undefined =>
      relayOnly ? { ...config, iceTransportPolicy: 'relay' } : config;
    const proto = Original.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'setConfiguration');
    const setConfiguration = descriptor?.value as
      ((this: RTCPeerConnection, config?: RTCConfiguration) => void) | undefined;
    proto.setConfiguration = function (this: RTCPeerConnection, config?: RTCConfiguration) {
      setConfiguration?.call(this, adjust(config));
    };
    window.RTCPeerConnection = function (config?: RTCConfiguration) {
      const pc = new Original(adjust(config));
      w.peerConnections.push(pc);
      return pc;
    } as unknown as typeof RTCPeerConnection;
  }, forceRelay);
}
