import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { e2eDM, mediaE2E, signIn, uniqueName } from './fixtures.ts';

// Voice and video through a real LiveKit server (started by scripts/e2e.sh),
// with Chromium's fake camera (test pattern) and microphone (a steady tone).
//
// GT_E2E_FORCE_RELAY=1 makes every browser send media only through TURN
// relays, to prove TURN works (used against the remote install, see
// docs/REMOTE-INSTALL.md).
const forceRelay = process.env.GT_E2E_FORCE_RELAY === '1';

/**
 * Records each page's peer connections (to inspect ICE servers and the
 * connection used) and, with forceRelay, allows only relayed candidates.
 */
async function instrumentWebRTC(page: Page) {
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

/** Candidate types (host, srflx, prflx, relay) of the page's active connections. */
async function activeCandidateTypes(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const pcs = (window as unknown as { peerConnections: RTCPeerConnection[] }).peerConnections;
    const types: string[] = [];
    for (const pc of pcs) {
      const stats = await pc.getStats();
      stats.forEach(
        (s: { type: string; state?: string; nominated?: boolean; localCandidateId?: string }) => {
          if (s.type !== 'candidate-pair' || s.state !== 'succeeded' || !s.nominated) return;
          const local = stats.get(s.localCandidateId ?? '') as
            { candidateType?: string } | undefined;
          if (local?.candidateType) types.push(local.candidateType);
        },
      );
    }
    return types;
  });
}

test.skip(!mediaE2E && !process.env.CI, 'LiveKit not running: use make e2e or scripts/e2e.sh');
test.beforeAll(() => {
  if (!mediaE2E) throw new Error('CI must run the voice/video tests: use scripts/e2e.sh');
});

async function guestJoins(browser: Browser, link: string, displayName: string, camera = true) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await instrumentWebRTC(page);
  await page.goto(link);
  await page.getByLabel('Your display name').fill(displayName);
  await page.getByRole('button', { name: 'Join' }).click();
  await expect(page.getByRole('heading', { name: 'Waiting room' })).toBeVisible();
  if (!camera) await page.getByLabel('Turn my camera on').uncheck();
  return { context, page };
}

const callTiles = (page: Page) => page.getByRole('list', { name: 'Call participants' });
const tile = (page: Page, name: string) => callTiles(page).getByRole('listitem', { name });

/** Waits until a tile shows moving video (frames decoded from the remote stream). */
async function expectVideo(t: Locator) {
  const video = t.locator('video');
  await expect(video).toHaveCount(1);
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.videoWidth), { timeout: 20_000 })
    .toBeGreaterThan(0);
}

test('the DM and guests talk in conversation mode', async ({ page, browser }) => {
  test.setTimeout(120_000);
  await instrumentWebRTC(page);
  await signIn(page, e2eDM);
  const campaign = uniqueName('Call');
  await page.getByLabel('New campaign name').fill(campaign);
  await page.getByRole('button', { name: 'Create campaign' }).click();
  await page.getByRole('list', { name: 'Campaigns' }).getByRole('link', { name: campaign }).click();
  await page.getByRole('button', { name: 'Create invitation link' }).click();
  const link = await page.getByLabel('Share this link with your players').inputValue();

  const grog = await guestJoins(browser, link, 'Grog');
  const pike = await guestJoins(browser, link, 'Pike', false);
  // No media before admission.
  for (const g of [grog, pike]) await expect(callTiles(g.page)).toHaveCount(0);

  const live = page.getByRole('region', { name: 'Live session' });
  await live.getByRole('button', { name: 'Start session' }).click();

  // Everyone sees everyone, the game master first.
  for (const p of [page, grog.page, pike.page]) {
    await expect(callTiles(p).getByRole('listitem')).toHaveCount(3, { timeout: 20_000 });
    await expect(callTiles(p).getByRole('listitem').first()).toHaveAccessibleName(/^Game master/);
  }
  await expect(tile(grog.page, 'Grog (you)')).toBeVisible();

  // Video crosses the media server; Pike joined audio-only.
  await expectVideo(tile(pike.page, 'Game master'));
  // Browsers are never sent to third-party STUN servers (LiveKit's default
  // is Google's and Twilio's), only to the media server itself.
  const iceURLs = await page.evaluate(() =>
    (window as unknown as { peerConnections: RTCPeerConnection[] }).peerConnections.flatMap((pc) =>
      (pc.getConfiguration().iceServers ?? []).flatMap((s) => s.urls),
    ),
  );
  expect(iceURLs.length).toBeGreaterThan(0);
  // The media server's hostname, plus any other addresses of the same server
  // (LiveKit names its TURN server by IP address).
  const mediaHosts = [
    new URL(process.env.GT_E2E_LIVEKIT_URL ?? 'ws://127.0.0.1').hostname,
    ...(process.env.GT_E2E_MEDIA_ADDRESSES ?? '').split(',').filter(Boolean),
  ];
  for (const url of iceURLs) {
    const host = /^(?:stun|turns?):([^:?]+)/.exec(url)?.[1];
    expect(mediaHosts, `ICE server ${url}`).toContain(host);
  }
  await expectVideo(tile(page, 'Grog'));
  await expect(tile(page, 'Pike').locator('video')).toHaveCount(0);
  await expect(tile(page, 'Pike').getByText('P', { exact: true })).toBeVisible();
  await expect(pike.page.getByRole('button', { name: 'Turn camera on' })).toBeEnabled();

  if (forceRelay) {
    // Media flows through TURN only.
    for (const p of [page, grog.page, pike.page]) {
      const types = await activeCandidateTypes(p);
      expect(types.length).toBeGreaterThan(0);
      expect(new Set(types)).toEqual(new Set(['relay']));
    }
  }

  // Audio reaches the server: its speaker detection hears Grog's microphone.
  await expect(tile(page, 'Grog')).toHaveAttribute('data-speaking', 'true', {
    timeout: 20_000,
  });
  // And is played back for the others (not for the speaker).
  await expect(grog.page.locator('audio')).toHaveCount(2);

  // Microphone and camera controls are visible to everyone.
  await grog.page.getByRole('button', { name: 'Mute microphone' }).click();
  await expect(tile(page, 'Grog').getByRole('img', { name: 'Microphone off' })).toBeVisible();
  await grog.page.getByRole('button', { name: 'Turn camera off' }).click();
  await expect(tile(pike.page, 'Grog').locator('video')).toHaveCount(0);
  await pike.page.getByRole('button', { name: 'Turn camera on' }).click();
  await expectVideo(tile(grog.page, 'Pike'));

  // The DM drops out (reload) and rejoins; the others see them come back.
  await page.reload();
  await expect(callTiles(page).getByRole('listitem')).toHaveCount(3, { timeout: 20_000 });
  await expectVideo(tile(grog.page, 'Game master'));

  // Removing a guest takes them out of the call.
  await page.getByRole('button', { name: 'Remove Pike' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove player' }).click();
  await expect(
    pike.page.getByRole('heading', { name: 'You’ve been removed from this game' }),
  ).toBeVisible();
  await expect(tile(grog.page, 'Pike')).toHaveCount(0);
  await expect(callTiles(page).getByRole('listitem')).toHaveCount(2);

  // Ending the session ends the call.
  await live.getByRole('button', { name: 'End session' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'End session' }).click();
  await expect(grog.page.getByRole('heading', { name: 'Waiting room' })).toBeVisible();
  await expect(callTiles(grog.page)).toHaveCount(0);
  await expect(callTiles(page)).toHaveCount(0);

  await grog.context.close();
  await pike.context.close();
});
