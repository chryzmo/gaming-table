import { expect, test, type Page } from '@playwright/test';
import {
  distinctAddress,
  e2eDM,
  goToTable,
  instrumentWebRTC,
  makePNG,
  mediaE2E,
  signIn,
  uniqueName,
} from './fixtures.ts';

// Presenting an image and switching between conversation, the battle map
// and the image, through a real LiveKit server (started by scripts/e2e.sh)
// with Chromium's fake microphone, must not interrupt anyone's audio.

test.skip(!mediaE2E && !process.env.CI, 'LiveKit not running: use make e2e or scripts/e2e.sh');
test.beforeAll(() => {
  if (!mediaE2E) throw new Error('CI must run the voice/video tests: use scripts/e2e.sh');
});

interface AudioSample {
  t: number;
  packets: number;
  tracks: string;
  connections: number;
}

/**
 * Samples the page's incoming audio every 250 ms: packets received, the
 * tracks they belong to and the peer connections in use.
 */
async function startAudioMonitor(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as {
      peerConnections: RTCPeerConnection[];
      audioSamples: AudioSample[];
      audioTimer: ReturnType<typeof setInterval>;
    };
    w.audioSamples = [];
    w.audioTimer = setInterval(() => {
      const live = w.peerConnections.filter((pc) => pc.connectionState !== 'closed');
      void Promise.all(live.map((pc) => pc.getStats())).then((all) => {
        let packets = 0;
        const tracks: string[] = [];
        for (const stats of all) {
          stats.forEach(
            (s: {
              type: string;
              kind?: string;
              packetsReceived?: number;
              trackIdentifier?: string;
            }) => {
              if (s.type !== 'inbound-rtp' || s.kind !== 'audio') return;
              packets += s.packetsReceived ?? 0;
              tracks.push(s.trackIdentifier ?? '');
            },
          );
        }
        w.audioSamples.push({
          t: performance.now(),
          packets,
          tracks: tracks.sort().join(','),
          connections: live.length,
        });
      });
    }, 250);
  });
}

async function stopAudioMonitor(page: Page): Promise<AudioSample[]> {
  return page.evaluate(() => {
    const w = window as unknown as {
      audioSamples: AudioSample[];
      audioTimer: ReturnType<typeof setInterval>;
    };
    clearInterval(w.audioTimer);
    return w.audioSamples;
  });
}

/** The audio kept flowing: same tracks and connections, never a pause over 1 s. */
function expectUninterrupted(who: string, samples: AudioSample[]) {
  expect(samples.length, who).toBeGreaterThan(20);
  const first = samples[0];
  if (!first) throw new Error('no samples');
  expect(first.tracks, `${who}: audio tracks`).not.toBe('');
  let lastIncrease = first.t;
  let longest = 0;
  for (let i = 1; i < samples.length; i++) {
    const s = samples[i];
    const prev = samples[i - 1];
    if (!s || !prev) continue;
    expect(s.tracks, `${who}: same audio tracks throughout`).toBe(first.tracks);
    expect(s.connections, `${who}: same peer connections throughout`).toBe(first.connections);
    if (s.packets > prev.packets) lastIncrease = s.t;
    longest = Math.max(longest, s.t - lastIncrease);
  }
  expect(longest, `${who}: longest pause in incoming audio (ms)`).toBeLessThan(1000);
  const last = samples.at(-1);
  expect((last?.packets ?? 0) - first.packets, `${who}: audio packets`).toBeGreaterThan(100);
}

/** Marks the page's <audio> elements, to check later that they were kept. */
const markAudio = (page: Page) =>
  page.locator('audio').evaluateAll((els) => {
    for (const el of els) el.dataset.e2eKept = 'yes';
    return els.length;
  });

const pause = (page: Page) => page.waitForTimeout(1500);

test('presenting an image and opening the library never interrupts audio', async ({
  page,
  browser,
}) => {
  test.setTimeout(150_000);
  await instrumentWebRTC(page);
  await signIn(page, e2eDM);
  await page.goto('/library');
  const mapName = uniqueName('Harbour');
  const imageName = uniqueName('Secret portrait');
  await page.getByLabel('Upload as').selectOption('map');
  await page.getByLabel('Upload images').setInputFiles({
    name: `${mapName}.png`,
    mimeType: 'image/png',
    buffer: makePNG(400, 300),
  });
  await expect(page.getByRole('listitem', { name: mapName })).toBeVisible();
  await page.getByLabel('Upload as').selectOption('image');
  await page.getByLabel('Upload images').setInputFiles({
    name: `${imageName}.png`,
    mimeType: 'image/png',
    buffer: makePNG(120, 160),
  });
  await expect(page.getByRole('listitem', { name: imageName })).toBeVisible();

  await page.goto('/');
  const campaignName = uniqueName('Presentation');
  await page.getByLabel('New campaign name').fill(campaignName);
  await page.getByRole('button', { name: 'Create campaign' }).click();
  await page
    .getByRole('list', { name: 'Campaigns' })
    .getByRole('link', { name: campaignName })
    .click();
  await page.getByRole('button', { name: 'Create invitation link' }).click();
  const link = await page.getByLabel('Share this link with your players').inputValue();

  await goToTable(page);
  await page.getByRole('button', { name: 'Map', exact: true }).click();
  await page.getByRole('button', { name: 'New scene' }).click();
  const sceneDialog = page.getByRole('dialog', { name: 'New scene' });
  await sceneDialog.getByRole('button', { name: mapName }).click();
  await sceneDialog.getByRole('button', { name: 'Create scene' }).click();
  // Back to conversation for the DM: the map closes.
  await page.getByRole('button', { name: 'Close map' }).click();
  await page.getByRole('button', { name: 'Start session' }).click();

  const context = await browser.newContext();
  const grog = await context.newPage();
  await instrumentWebRTC(grog);
  const grogErrors: string[] = [];
  grog.on('console', (m) => {
    if (m.type() === 'error') grogErrors.push(m.text());
  });
  try {
    await grog.goto(link);
    await grog.getByLabel('Your display name').fill('Grog');
    await distinctAddress(grog);
    await grog.getByRole('button', { name: 'Join the table' }).click();

    // Conversation: each hears the other.
    const tiles = (p: Page) => p.getByRole('list', { name: 'Call participants' });
    await expect(tiles(grog).getByRole('listitem')).toHaveCount(2, { timeout: 20_000 });
    await expect(tiles(grog).getByRole('listitem', { name: 'Game master' })).toHaveAttribute(
      'data-speaking',
      'true',
      { timeout: 20_000 },
    );
    await expect(tiles(page).getByRole('listitem', { name: 'Grog' })).toHaveAttribute(
      'data-speaking',
      'true',
      { timeout: 20_000 },
    );
    expect(await markAudio(grog)).toBe(1);
    expect(await markAudio(page)).toBe(1);
    await startAudioMonitor(grog);
    await startAudioMonitor(page);
    await pause(grog);

    // The Library is private to the DM, and both sides stay in the call.
    const library = page.getByRole('button', { name: 'Library' });
    await library.click();
    await expect(page.getByRole('heading', { name: 'Library' })).toBeVisible();
    await expect(grog.getByRole('heading', { name: 'Library' })).toHaveCount(0);
    await pause(grog);
    await library.click();
    await expect(page.getByRole('heading', { name: 'Library' })).toHaveCount(0);

    // Tabletop: the DM shows the map.
    await page.getByRole('button', { name: 'Map', exact: true }).click();
    await page.getByRole('button', { name: 'Show to players' }).click();
    await expect(grog.getByRole('region', { name: mapName })).toBeVisible();
    await pause(grog);

    // Presentation: the image covers the map for everyone.
    await page.getByRole('button', { name: 'Present image' }).click();
    const picker = page.getByRole('dialog', { name: 'Present an image' });
    await picker.getByRole('button', { name: imageName }).click();
    await picker.getByRole('button', { name: 'Present to players' }).click();
    await expect(picker).toHaveCount(0);
    const shown = grog.getByRole('img', { name: 'Image shown by the game master' });
    await expect(shown).toBeVisible();
    await expect(grog.getByRole('region', { name: mapName })).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Presented image' })).toBeVisible();
    // It loads, and its library name never reaches the player.
    await expect.poll(() => shown.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(120);
    expect(await grog.content()).not.toContain(imageName);
    const src = (await shown.getAttribute('src')) ?? '';
    expect((await grog.request.get(src)).status()).toBe(200);
    await pause(grog);

    // Grog looks at the map instead, then back at the image (local choices).
    await grog.getByRole('button', { name: 'Close image' }).click();
    await expect(grog.getByRole('region', { name: mapName })).toBeVisible();
    await grog.getByRole('button', { name: 'Image (shown by your game master)' }).click();
    await expect(shown).toBeVisible();
    await pause(grog);

    // Stopping returns everyone to the map; the image is no longer served.
    await page.getByRole('button', { name: 'Stop presenting' }).click();
    await expect(grog.getByRole('region', { name: mapName })).toBeVisible();
    await expect(grog.getByRole('button', { name: /^Image/ })).toHaveCount(0);
    expect((await grog.request.get(src)).status()).toBe(404);
    await pause(grog);

    // Back to conversation.
    await page.getByRole('button', { name: 'Stop showing' }).click();
    await expect(grog.getByRole('region', { name: mapName })).toHaveCount(0);
    await pause(grog);

    expectUninterrupted('player', await stopAudioMonitor(grog));
    expectUninterrupted('DM', await stopAudioMonitor(page));
    // The same audio elements played throughout.
    for (const p of [grog, page]) {
      const audio = p.locator('audio');
      await expect(audio).toHaveCount(1);
      await expect(audio).toHaveAttribute('data-e2e-kept', 'yes');
      expect(await audio.evaluate((a: HTMLAudioElement) => a.paused)).toBe(false);
    }
    expect(grogErrors).toEqual([]);
  } finally {
    await context.close();
  }
});
