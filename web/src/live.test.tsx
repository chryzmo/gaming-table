import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppRoutes } from './App.tsx';
import type { Token } from './api.ts';
import { addDie } from './Dice.tsx';
import { closeRemoved, parseSnapshot, type LiveState, type Roll } from './live.ts';
import { SessionProvider } from './session.tsx';

/** Minimal stand-in for the browser WebSocket, driven by the test. */
class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeSocket[] = [];
  readyState = FakeSocket.CONNECTING;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  readonly url: string;
  constructor(url: string) {
    this.url = url;
    FakeSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = FakeSocket.CLOSED;
  }
  // Test controls:
  open() {
    act(() => {
      this.readyState = FakeSocket.OPEN;
      this.onopen?.();
    });
  }
  receive(msg: unknown) {
    act(() => {
      this.onmessage?.({ data: JSON.stringify(msg) });
    });
  }
  serverClose(code: number) {
    act(() => {
      this.readyState = FakeSocket.CLOSED;
      this.onclose?.({ code });
    });
  }
  lastCommand(): { type: string; requestId: string } {
    return JSON.parse(this.sent.at(-1) ?? '{}') as { type: string; requestId: string };
  }
}

const latest = () => {
  const s = FakeSocket.instances.at(-1);
  if (!s) throw new Error('no socket');
  return s;
};

let rev = 0;
function snapshot(state: Partial<LiveState> & { you: LiveState['you'] }) {
  rev++;
  return {
    type: 'snapshot',
    protocol: 3,
    rev,
    state: {
      session: { live: false, startedAt: null },
      dmConnected: null,
      participants: [],
      scene: null,
      presentation: null,
      ...state,
    },
  };
}

type Handler = () => Response;
function mockServer(routes: Record<string, Handler>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    const handler = routes[`${init?.method ?? 'GET'} ${url}`];
    return Promise.resolve(
      handler
        ? handler()
        : Response.json({ error: { code: 'not_found', message: 'not found' } }, { status: 404 }),
    );
  });
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <SessionProvider>
        <AppRoutes />
      </SessionProvider>
    </MemoryRouter>,
  );
}

const ref = { id: 'c1', name: 'Curse of the Mists' };
const grog = {
  id: 'g1',
  displayName: 'Grog',
  createdAt: '2026-12-07T00:00:00Z',
  lastSeenAt: '2026-12-07T00:00:00Z',
};
const guestYou = (admitted: boolean) => ({
  role: 'guest' as const,
  guestId: 'g1',
  displayName: 'Grog',
  admitted,
});

beforeEach(() => {
  vi.restoreAllMocks();
  FakeSocket.instances = [];
  vi.stubGlobal('WebSocket', FakeSocket);
});

describe('parseSnapshot', () => {
  it('accepts a valid snapshot and rejects other protocols and shapes', () => {
    const good = snapshot({ you: guestYou(false) });
    expect(parseSnapshot(good)?.state.you.displayName).toBe('Grog');
    expect(parseSnapshot({ ...good, protocol: 1 })).toBeNull();
    // Version 2 clients would ignore the visibility window.
    expect(parseSnapshot({ ...good, protocol: 2 })).toBeNull();
    const scene = {
      id: 's1',
      name: 'Mill',
      map: { assetId: 'a1', width: 300, height: 200 },
      visibility: null,
      tokens: [],
    };
    expect(parseSnapshot({ ...good, state: { ...good.state, scene } })?.state.scene).toEqual(scene);
    const windowed = { ...scene, visibility: { x: 10, y: 20, width: 100, height: 50 } };
    expect(
      parseSnapshot({ ...good, state: { ...good.state, scene: windowed } })?.state.scene,
    ).toEqual(windowed);
    // A missing or malformed window is an invalid snapshot, never "whole map".
    const noWindow = { id: scene.id, name: scene.name, map: scene.map, tokens: [] };
    for (const bad of [
      {},
      { ...scene, map: { assetId: 'a1', width: 0, height: 200 } },
      'x',
      noWindow,
      { ...scene, visibility: 'all' },
      { ...scene, visibility: { x: 0, y: 0, width: 0, height: 10 } },
      { ...scene, visibility: { x: 0, y: 0, width: 10 } },
    ]) {
      expect(parseSnapshot({ ...good, state: { ...good.state, scene: bad } })).toBeNull();
    }
    // Presentations: an image's ID and size, or none (also when missing).
    const presented = { assetId: 'a9', width: 640, height: 480 };
    expect(
      parseSnapshot({ ...good, state: { ...good.state, presentation: presented } })?.state
        .presentation,
    ).toEqual(presented);
    const withoutPresentation: Record<string, unknown> = { ...good.state };
    delete withoutPresentation.presentation;
    expect(parseSnapshot({ ...good, state: withoutPresentation })?.state.presentation).toBeNull();
    for (const bad of ['a9', { assetId: 'a9' }, { assetId: 'a9', width: 0, height: 10 }]) {
      expect(parseSnapshot({ ...good, state: { ...good.state, presentation: bad } })).toBeNull();
    }
    expect(parseSnapshot({ ...good, state: { ...good.state, participants: [{}] } })).toBeNull();
    expect(parseSnapshot({ ...good, state: { ...good.state, you: { role: 'admin' } } })).toBeNull();
  });
});

describe('guest live view', () => {
  beforeEach(() => {
    mockServer({
      'GET /api/auth/session': () => Response.json({ dm: null }),
      'GET /api/play/c1/session': () => Response.json({ campaign: ref, guest: grog }),
    });
  });

  it('waits, is admitted when the session starts, and returns when it ends', async () => {
    const user = userEvent.setup();
    renderAt('/play/c1');
    await waitFor(() => {
      expect(FakeSocket.instances).toHaveLength(1);
    });
    expect(latest().url).toBe(`ws://${window.location.host}/api/campaigns/c1/live`);
    latest().open();
    latest().receive(snapshot({ you: guestYou(false) }));
    expect(screen.getByRole('heading', { name: 'Waiting room' })).toBeVisible();
    expect(screen.getByText(/let in automatically/)).toBeVisible();

    latest().receive(
      snapshot({
        you: guestYou(true),
        session: { live: true, startedAt: '2026-12-07T20:00:00Z' },
        dmConnected: true,
        participants: [
          { guestId: 'g1', displayName: 'Grog' },
          { guestId: 'g2', displayName: 'Pike' },
        ],
      }),
    );
    expect(screen.getByText('You’re in the session, Grog.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Players here (2)' }));
    const list = screen.getByRole('list', { name: 'Players here' });
    expect(within(list).getByText('Pike')).toBeVisible();

    latest().receive(snapshot({ you: guestYou(false) }));
    expect(screen.getByRole('heading', { name: 'Waiting room' })).toBeVisible();
    expect(screen.getByText(/The session has ended/)).toBeVisible();
  });

  it('shows removal and does not reconnect', async () => {
    renderAt('/play/c1');
    await waitFor(() => {
      expect(FakeSocket.instances).toHaveLength(1);
    });
    latest().open();
    latest().receive(snapshot({ you: guestYou(false) }));
    latest().serverClose(closeRemoved);
    expect(
      screen.getByRole('heading', { name: 'You’ve been removed from this game' }),
    ).toBeVisible();
    await new Promise((r) => setTimeout(r, 700));
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it('reconnects after a network drop, rechecking access first', async () => {
    renderAt('/play/c1');
    await waitFor(() => {
      expect(FakeSocket.instances).toHaveLength(1);
    });
    latest().open();
    latest().receive(snapshot({ you: guestYou(false) }));
    latest().serverClose(1006);
    expect(screen.getByText('Connection lost. Reconnecting…')).toBeVisible();
    await waitFor(
      () => {
        expect(FakeSocket.instances).toHaveLength(2);
      },
      { timeout: 3000 },
    );
    latest().open();
    latest().receive(snapshot({ you: guestYou(false) }));
    expect(screen.queryByText('Connection lost. Reconnecting…')).not.toBeInTheDocument();
  });

  it('stops when access was revoked while disconnected', async () => {
    renderAt('/play/c1');
    await waitFor(() => {
      expect(FakeSocket.instances).toHaveLength(1);
    });
    latest().open();
    vi.restoreAllMocks();
    vi.stubGlobal('WebSocket', FakeSocket);
    mockServer({
      'GET /api/play/c1/session': () => Response.json({ campaign: null, guest: null }),
    });
    latest().serverClose(1006);
    expect(
      await screen.findByRole('heading', { name: 'You’re not in this game' }, { timeout: 3000 }),
    ).toBeVisible();
    expect(FakeSocket.instances).toHaveLength(1);
  });
});

describe('DM live session panel', () => {
  beforeEach(() => {
    mockServer({
      'GET /api/auth/session': () => Response.json({ dm: { id: 'dm1', username: 'alice' } }),
      'GET /api/campaigns/c1': () =>
        Response.json({
          ...ref,
          createdAt: '2026-12-07T00:00:00Z',
          updatedAt: '2026-12-07T00:00:00Z',
        }),
      'GET /api/campaigns/c1/invitation': () =>
        Response.json({ id: null, active: false, createdAt: null }),
      'GET /api/campaigns/c1/guests': () => Response.json({ guests: [grog] }),
    });
  });

  it('shows who is waiting on the campaign page, with the way to the table', async () => {
    renderAt('/campaigns/c1');
    await waitFor(() => {
      expect(FakeSocket.instances).toHaveLength(1);
    });
    latest().open();
    latest().receive(
      snapshot({
        you: { role: 'dm', admitted: true },
        dmConnected: true,
        participants: [{ guestId: 'g1', displayName: 'Grog' }],
      }),
    );
    const panel = screen.getByRole('region', { name: 'Live session' });
    expect(within(panel).getByText('Not started · 1 waiting')).toBeVisible();
    expect(within(panel).getByRole('list', { name: 'Connected players' })).toHaveTextContent(
      'Grog',
    );
    expect(within(panel).getByRole('link', { name: 'Go to the table' })).toHaveAttribute(
      'href',
      '/campaigns/c1/table',
    );
  });

  it('starts the session at the table and ends it after confirmation', async () => {
    const user = userEvent.setup();
    renderAt('/campaigns/c1/table');
    await waitFor(() => {
      expect(FakeSocket.instances).toHaveLength(1);
    });
    latest().open();
    latest().receive(
      snapshot({
        you: { role: 'dm', admitted: true },
        dmConnected: true,
        participants: [{ guestId: 'g1', displayName: 'Grog' }],
      }),
    );
    expect(await screen.findByRole('heading', { name: 'Curse of the Mists' })).toBeVisible();
    expect(screen.getByText('Not started · 1 waiting')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'People (1)' }));
    expect(screen.getByRole('list', { name: 'Connected players' })).toHaveTextContent('Grog');
    expect(screen.getByRole('button', { name: 'Remove Grog' })).toBeVisible();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('list', { name: 'Connected players' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'People (1)' })).toHaveFocus();

    await user.click(screen.getByRole('button', { name: 'Start session' }));
    const start = latest().lastCommand();
    expect(start.type).toBe('startSession');
    latest().receive(
      snapshot({
        you: { role: 'dm', admitted: true },
        session: { live: true, startedAt: '2026-12-07T20:00:00Z' },
        dmConnected: true,
        participants: [{ guestId: 'g1', displayName: 'Grog' }],
      }),
    );
    latest().receive({ type: 'result', requestId: start.requestId });
    expect(screen.getByText(/^Live since .* · 1 player here$/)).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'End session' }));
    const dialog = screen.getByRole('alertdialog', { name: 'End the session?' });
    await user.click(within(dialog).getByRole('button', { name: 'End session' }));
    const end = latest().lastCommand();
    expect(end.type).toBe('endSession');
    latest().receive({ type: 'result', requestId: end.requestId });
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
  });

  it('reports a rejected command', async () => {
    const user = userEvent.setup();
    renderAt('/campaigns/c1/table');
    await waitFor(() => {
      expect(FakeSocket.instances).toHaveLength(1);
    });
    latest().open();
    latest().receive(snapshot({ you: { role: 'dm', admitted: true }, dmConnected: true }));
    await user.click(screen.getByRole('button', { name: 'Start session' }));
    latest().receive({
      type: 'error',
      requestId: latest().lastCommand().requestId,
      code: 'internal',
      message: 'internal server error',
    });
    expect(await screen.findByText('That didn’t work. Try again.')).toBeVisible();
  });
});

describe('battle map', () => {
  const scene = {
    id: 's1',
    name: 'Old Mill',
    map: { assetId: 'a1', width: 300, height: 200 },
    visibility: null,
    tokens: [] as Token[],
  };
  const liveGuest = (sharedScene: typeof scene | null) =>
    snapshot({
      you: guestYou(true),
      session: { live: true, startedAt: '2026-12-07T20:00:00Z' },
      dmConnected: true,
      participants: [{ guestId: 'g1', displayName: 'Grog' }],
      scene: sharedScene,
    });

  it('opens for players when shared; each can close and reopen it', async () => {
    mockServer({
      'GET /api/auth/session': () => Response.json({ dm: null }),
      'GET /api/play/c1/session': () => Response.json({ campaign: ref, guest: grog }),
    });
    const user = userEvent.setup();
    renderAt('/play/c1');
    await waitFor(() => {
      expect(FakeSocket.instances).toHaveLength(1);
    });
    latest().open();
    latest().receive(liveGuest(null));
    expect(screen.queryByRole('button', { name: /^Map/ })).not.toBeInTheDocument();

    latest().receive(liveGuest(scene));
    const panel = screen.getByRole('region', { name: 'Old Mill' });
    expect(panel.querySelector('img')).toHaveAttribute('src', '/api/campaigns/c1/assets/a1/file');
    expect(within(panel).getByRole('group', { name: 'Battle map: Old Mill' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Map' })).toHaveAttribute('aria-pressed', 'true');

    await user.click(within(panel).getByRole('button', { name: 'Close map' }));
    expect(screen.queryByRole('region', { name: 'Old Mill' })).not.toBeInTheDocument();
    const reopen = screen.getByRole('button', { name: 'Map (shown by your game master)' });
    expect(reopen).toHaveAttribute('data-unseen', 'true');
    // Closing restores focus on the next animation frame.
    await waitFor(() => {
      expect(reopen).toHaveFocus();
    });
    await user.click(reopen);
    expect(screen.getByRole('region', { name: 'Old Mill' })).toBeVisible();

    // Escape closes it too.
    screen.getByRole('group', { name: 'Battle map: Old Mill' }).focus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('region', { name: 'Old Mill' })).not.toBeInTheDocument();

    // A new share opens it again; stopping removes it.
    latest().receive(liveGuest({ ...scene, id: 's2', name: 'Crypt' }));
    expect(screen.getByRole('region', { name: 'Crypt' })).toBeVisible();
    latest().receive(liveGuest(null));
    expect(screen.queryByRole('region', { name: 'Crypt' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Map/ })).not.toBeInTheDocument();
  });

  it('lets the DM create a scene from a library map and show it', async () => {
    let scenes: (typeof scene)[] = [];
    mockServer({
      'GET /api/auth/session': () => Response.json({ dm: { id: 'dm1', username: 'alice' } }),
      'GET /api/campaigns/c1': () =>
        Response.json({
          ...ref,
          createdAt: '2026-12-07T00:00:00Z',
          updatedAt: '2026-12-07T00:00:00Z',
        }),
      'GET /api/campaigns/c1/scenes': () => Response.json({ scenes }),
      'GET /api/campaigns/c1/scenes/s1/tokens': () => Response.json({ tokens: [] }),
      'POST /api/campaigns/c1/scenes': () => {
        scenes = [scene];
        return Response.json(scene, { status: 201 });
      },
      'GET /api/assets': () =>
        Response.json({
          assets: [
            {
              id: 'a1',
              kind: 'map',
              name: 'Old Mill',
              mime: 'image/png',
              width: 300,
              height: 200,
              bytes: 1000,
              createdAt: '2026-12-08T00:00:00Z',
              updatedAt: '2026-12-08T00:00:00Z',
            },
          ],
          usage: { bytes: 1000, quotaBytes: 1 << 30, count: 1, maxCount: 2000 },
          maxUploadBytes: 20 << 20,
          maxDimension: 8192,
        }),
    });
    const user = userEvent.setup();
    renderAt('/campaigns/c1/table');
    await waitFor(() => {
      expect(FakeSocket.instances).toHaveLength(1);
    });
    latest().open();
    const dmState = (shared: typeof scene | null) =>
      snapshot({ you: { role: 'dm', admitted: true }, dmConnected: true, scene: shared });
    latest().receive(dmState(null));

    await user.click(await screen.findByRole('button', { name: 'Map' }));
    expect(await screen.findByRole('heading', { name: 'No scenes yet' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'New scene' }));
    const dialog = await screen.findByRole('dialog', { name: 'New scene' });
    const pick = await within(dialog).findByRole('button', { name: 'Old Mill' });
    expect(within(dialog).getByRole('button', { name: 'Create scene' })).toBeDisabled();
    await user.click(pick);
    expect(within(dialog).getByLabelText('Scene name')).toHaveValue('Old Mill');
    await user.click(within(dialog).getByRole('button', { name: 'Create scene' }));
    expect(await screen.findByRole('region', { name: 'Old Mill' })).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Show to players' }));
    expect(latest().lastCommand()).toMatchObject({ type: 'shareScene', sceneId: 's1' });
    latest().receive(dmState(scene));
    latest().receive({ type: 'result', requestId: latest().lastCommand().requestId });
    expect(await screen.findByText('Shown when the session starts')).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Stop showing' }));
    expect(latest().lastCommand().type).toBe('stopSharing');
  });

  it('lets players move visible tokens with the keyboard, sending only the final position', async () => {
    mockServer({
      'GET /api/auth/session': () => Response.json({ dm: null }),
      'GET /api/play/c1/session': () => Response.json({ campaign: ref, guest: grog }),
    });
    const user = userEvent.setup();
    renderAt('/play/c1');
    await waitFor(() => {
      expect(FakeSocket.instances).toHaveLength(1);
    });
    latest().open();
    const wolf = {
      id: 't1',
      label: 'Dire Wolf',
      color: 'gray' as const,
      assetId: null,
      art: null,
      x: 100,
      y: 50,
      size: 20,
      hidden: false,
    };
    latest().receive(liveGuest({ ...scene, tokens: [wolf] }));
    const token = screen.getByRole('button', { name: 'Dire Wolf' });
    expect(token).toHaveTextContent('DW');
    token.focus();
    const sentBefore = latest().sent.length;
    await user.keyboard('{ArrowRight}{ArrowRight}{ArrowDown}');
    // Held keys coalesce: nothing is sent until the keys stop.
    expect(latest().sent.length).toBe(sentBefore);
    await waitFor(() => {
      expect(latest().lastCommand()).toMatchObject({
        type: 'moveToken',
        tokenId: 't1',
        x: 120,
        y: 60,
      });
    });
    expect(latest().sent.length).toBe(sentBefore + 1);
    // The server's state wins.
    latest().receive(liveGuest({ ...scene, tokens: [{ ...wolf, x: 120, y: 60 }] }));
    latest().receive({ type: 'result', requestId: latest().lastCommand().requestId });
    expect(token.closest('li')).toHaveStyle({ left: '110px', top: '50px' });
  });

  it('lets the DM add a token and hide it from players', async () => {
    const mill = { ...scene, tokens: undefined };
    let tokens: unknown[] = [];
    const fetchSpy = mockServer({
      'GET /api/auth/session': () => Response.json({ dm: { id: 'dm1', username: 'alice' } }),
      'GET /api/campaigns/c1': () =>
        Response.json({
          ...ref,
          createdAt: '2026-12-07T00:00:00Z',
          updatedAt: '2026-12-07T00:00:00Z',
        }),
      'GET /api/campaigns/c1/scenes': () => Response.json({ scenes: [mill] }),
      'GET /api/campaigns/c1/scenes/s1/tokens': () => Response.json({ tokens }),
      'GET /api/assets': () =>
        Response.json({
          assets: [],
          usage: { bytes: 0, quotaBytes: 1 << 30, count: 0, maxCount: 2000 },
          maxUploadBytes: 20 << 20,
          maxDimension: 8192,
        }),
      'POST /api/campaigns/c1/scenes/s1/tokens': () => {
        tokens = [
          {
            id: 't1',
            label: 'Goblin',
            color: 'green',
            assetId: null,
            x: 150,
            y: 100,
            size: 10,
            hidden: false,
          },
        ];
        return Response.json(tokens[0], { status: 201 });
      },
      'PATCH /api/campaigns/c1/scenes/s1/tokens/t1': () => {
        tokens = [{ ...(tokens[0] as object), hidden: true }];
        return Response.json(tokens[0]);
      },
    });
    const user = userEvent.setup();
    renderAt('/campaigns/c1/table');
    await waitFor(() => {
      expect(FakeSocket.instances).toHaveLength(1);
    });
    latest().open();
    latest().receive(snapshot({ you: { role: 'dm', admitted: true }, dmConnected: true }));
    await user.click(await screen.findByRole('button', { name: 'Map' }));
    await user.click(await screen.findByRole('button', { name: 'Add token' }));
    const dialog = screen.getByRole('dialog', { name: 'Add token' });
    await user.type(within(dialog).getByLabelText('Name'), 'Goblin');
    await user.click(within(dialog).getByRole('radio', { name: 'Green' }));
    await user.click(within(dialog).getByRole('radio', { name: 'Small' }));
    await user.click(within(dialog).getByRole('button', { name: 'Add token' }));

    const post = fetchSpy.mock.calls.find(([, init]) => init?.method === 'POST');
    // Centre of the map (no layout in tests); small = 3% of the shorter side.
    expect(JSON.parse(post?.[1]?.body as string)).toEqual({
      label: 'Goblin',
      color: 'green',
      hidden: false,
      size: 6,
      x: 150,
      y: 100,
    });
    // The new token is selected, ready to edit.
    // (No layout in tests, so the map surface stays transparent.)
    expect(
      await screen.findByRole('button', { name: 'Goblin', pressed: true }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Hide from players' }));
    const patch = fetchSpy.mock.calls.find(([, init]) => init?.method === 'PATCH');
    expect(patch?.[1]?.body).toBe(JSON.stringify({ hidden: true }));
    expect(
      await screen.findByRole('button', { name: 'Goblin (hidden from players)' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reveal to players' })).toBeVisible();
  });
  it('lets the DM add a token with starter art', async () => {
    const mill = { ...scene, tokens: undefined };
    let tokens: unknown[] = [];
    const fetchSpy = mockServer({
      'GET /api/auth/session': () => Response.json({ dm: { id: 'dm1', username: 'alice' } }),
      'GET /api/campaigns/c1': () =>
        Response.json({
          ...ref,
          createdAt: '2026-12-07T00:00:00Z',
          updatedAt: '2026-12-07T00:00:00Z',
        }),
      'GET /api/campaigns/c1/scenes': () => Response.json({ scenes: [mill] }),
      'GET /api/campaigns/c1/scenes/s1/tokens': () => Response.json({ tokens }),
      // An empty library: starter art is offered anyway.
      'GET /api/assets': () =>
        Response.json({
          assets: [],
          usage: { bytes: 0, quotaBytes: 1 << 30, count: 0, maxCount: 2000 },
          maxUploadBytes: 20 << 20,
          maxDimension: 8192,
        }),
      'POST /api/campaigns/c1/scenes/s1/tokens': () => {
        tokens = [
          {
            id: 't1',
            label: 'Dragon',
            color: 'purple',
            assetId: null,
            art: 'dragon',
            x: 150,
            y: 100,
            size: 10,
            hidden: false,
          },
        ];
        return Response.json(tokens[0], { status: 201 });
      },
    });
    const user = userEvent.setup();
    renderAt('/campaigns/c1/table');
    await waitFor(() => {
      expect(FakeSocket.instances).toHaveLength(1);
    });
    latest().open();
    latest().receive(snapshot({ you: { role: 'dm', admitted: true }, dmConnected: true }));
    await user.click(await screen.findByRole('button', { name: 'Map' }));
    await user.click(await screen.findByRole('button', { name: 'Add token' }));
    const dialog = screen.getByRole('dialog', { name: 'Add token' });
    await user.click(within(dialog).getByRole('radio', { name: 'Purple' }));
    const art = within(dialog).getByRole('list', { name: 'Starter art (optional)' });
    await user.click(within(art).getByRole('button', { name: 'Dragon' }));
    // The token is named after the art unless the DM typed a name.
    expect(within(dialog).getByLabelText('Name')).toHaveValue('Dragon');
    expect(within(art).getByRole('button', { name: 'Dragon' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Add token' }));

    const post = fetchSpy.mock.calls.find(([, init]) => init?.method === 'POST');
    expect(JSON.parse(post?.[1]?.body as string)).toMatchObject({
      label: 'Dragon',
      color: 'purple',
      art: 'dragon',
    });
    const token = await screen.findByRole('button', { name: 'Dragon', pressed: true });
    // The silhouette replaces the initials.
    expect(token).not.toHaveTextContent('D');
    // (jsdom ignores mask-image; the browser tests check the drawing.)
    expect(token.querySelector('[data-art="dragon"]')).toBeInTheDocument();
  });
});

describe('presentation', () => {
  const scene = {
    id: 's1',
    name: 'Old Mill',
    map: { assetId: 'a1', width: 300, height: 200 },
    visibility: null,
    tokens: [] as Token[],
  };
  const liveGuest = (presentation: LiveState['presentation']) =>
    snapshot({
      you: guestYou(true),
      session: { live: true, startedAt: '2026-12-07T20:00:00Z' },
      dmConnected: true,
      participants: [{ guestId: 'g1', displayName: 'Grog' }],
      scene,
      presentation,
    });

  it('shows players a presented image over the map; each can close and reopen it', async () => {
    mockServer({
      'GET /api/auth/session': () => Response.json({ dm: null }),
      'GET /api/play/c1/session': () => Response.json({ campaign: ref, guest: grog }),
    });
    const user = userEvent.setup();
    renderAt('/play/c1');
    await waitFor(() => {
      expect(FakeSocket.instances).toHaveLength(1);
    });
    latest().open();
    latest().receive(liveGuest(null));
    expect(screen.getByRole('region', { name: 'Old Mill' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /^Image/ })).not.toBeInTheDocument();

    // It takes the map's place while shown.
    latest().receive(liveGuest({ assetId: 'p1', width: 640, height: 480 }));
    const panel = screen.getByRole('region', { name: 'Presented image' });
    expect(
      within(panel).getByRole('img', { name: 'Image shown by the game master' }),
    ).toHaveAttribute('src', '/api/campaigns/c1/assets/p1/file');
    expect(screen.queryByRole('region', { name: 'Old Mill' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Image' })).toHaveAttribute('aria-pressed', 'true');

    // Closing it shows the map again; it can be reopened.
    await user.click(within(panel).getByRole('button', { name: 'Close image' }));
    expect(screen.getByRole('region', { name: 'Old Mill' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Image (shown by your game master)' }));
    expect(screen.getByRole('region', { name: 'Presented image' })).toBeVisible();

    // Closed, a new image opens again; stopping returns to the map.
    await user.click(screen.getByRole('button', { name: 'Close image' }));
    latest().receive(liveGuest({ assetId: 'p2', width: 100, height: 100 }));
    expect(screen.getByRole('img', { name: 'Image shown by the game master' })).toHaveAttribute(
      'src',
      '/api/campaigns/c1/assets/p2/file',
    );
    latest().receive(liveGuest(null));
    expect(screen.queryByRole('region', { name: 'Presented image' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Old Mill' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /^Image/ })).not.toBeInTheDocument();
  });
});

describe('dice', () => {
  const roll = (id: string, roller: Roll['roller'], extra: Partial<Roll> = {}): Roll => ({
    id,
    at: '2026-12-09T20:00:00Z',
    roller,
    audience: 'public',
    expression: '2d20kh1 + 5',
    terms: [
      {
        sign: 1,
        count: 2,
        sides: 20,
        keep: 1,
        keepLowest: false,
        value: 0,
        dice: [
          { value: 7, dropped: true },
          { value: 17, dropped: false },
        ],
        total: 17,
      },
      {
        sign: 1,
        count: 0,
        sides: 0,
        keep: 0,
        keepLowest: false,
        value: 5,
        dice: [],
        total: 5,
      },
    ],
    total: 22,
    ...extra,
  });
  const me = { role: 'guest' as const, guestId: 'g1', displayName: 'Grog' };
  const pike = { role: 'guest' as const, guestId: 'g2', displayName: 'Pike' };
  const liveGuest = (rolls: Roll[]) =>
    snapshot({
      you: guestYou(true),
      session: { live: true, startedAt: '2026-12-09T20:00:00Z' },
      dmConnected: true,
      participants: [{ guestId: 'g1', displayName: 'Grog' }],
      rolls,
    });

  it('adds dice from the quick buttons to the expression', () => {
    expect(addDie('', 20)).toBe('1d20');
    expect(addDie('1d20', 20)).toBe('2d20');
    expect(addDie('2d20 + 5', 20)).toBe('3d20 + 5');
    expect(addDie('d20', 20)).toBe('2d20');
    expect(addDie('2d20kh1', 20)).toBe('2d20kh1 + 1d20');
    expect(addDie('1d6', 20)).toBe('1d6 + 1d20');
    expect(addDie('1d6 + 1d20', 20)).toBe('1d6 + 2d20');
    expect(addDie('1d6 - 1d20', 20)).toBe('1d6 - 1d20 + 1d20');
    expect(addDie('1d20', 2)).toBe('1d20 + 1d2');
    expect(addDie('1d2', 20)).toBe('1d2 + 1d20');
    expect(addDie('d%', 100)).toBe('2d100');
  });

  it('parses rolls in snapshots, and rejects malformed ones', () => {
    const good = liveGuest([roll('r1', me)]);
    expect(parseSnapshot(good)?.state.rolls).toEqual([roll('r1', me)]);
    // Older servers send none.
    const old = snapshot({ you: guestYou(true) });
    expect(parseSnapshot(old)?.state.rolls).toEqual([]);
    for (const bad of [
      { ...roll('r1', me), audience: 'everyone' },
      { ...roll('r1', me), total: '22' },
      { ...roll('r1', me), terms: [{ sign: 2 }] },
      { ...roll('r1', me), roller: { role: 'admin' } },
    ]) {
      expect(parseSnapshot({ ...good, state: { ...good.state, rolls: [bad] } })).toBeNull();
    }
  });

  async function atTheTable(rolls: Roll[] = []) {
    mockServer({
      'GET /api/auth/session': () => Response.json({ dm: null }),
      'GET /api/play/c1/session': () => Response.json({ campaign: ref, guest: grog }),
    });
    const user = userEvent.setup();
    renderAt('/play/c1');
    await waitFor(() => {
      expect(FakeSocket.instances).toHaveLength(1);
    });
    latest().open();
    latest().receive(liveGuest(rolls));
    return user;
  }

  it('rolls from the tray and shows the history with dropped dice', async () => {
    const user = await atTheTable();
    await user.click(screen.getByRole('button', { name: 'Dice' }));
    const tray = screen.getByRole('complementary', { name: 'Dice' });
    await waitFor(() => {
      expect(within(tray).getByLabelText('Dice to roll')).toHaveFocus();
    });
    expect(within(tray).getByText('No rolls yet this session.')).toBeVisible();

    await user.click(within(tray).getByRole('button', { name: 'Add a d20' }));
    await user.click(within(tray).getByRole('button', { name: 'Add a d20' }));
    await user.type(within(tray).getByLabelText('Dice to roll'), ' + 5');
    await user.click(within(tray).getByRole('radio', { name: 'Me and the game master' }));
    await user.click(within(tray).getByRole('button', { name: 'Roll' }));
    const cmd = JSON.parse(latest().sent.at(-1) ?? '{}') as Record<string, unknown>;
    expect(cmd).toMatchObject({ type: 'roll', expression: '2d20 + 5', audience: 'dm' });
    expect(within(tray).getByRole('button', { name: 'Rolling…' })).toBeDisabled();

    // The server's result arrives as a snapshot, then the reply.
    latest().receive(liveGuest([roll('r1', me, { audience: 'dm' })]));
    latest().receive({ type: 'result', requestId: cmd.requestId });
    const item = within(tray).getByRole('listitem', { name: 'You rolled 2d20kh1 + 5: 22' });
    expect(within(item).getByText('You and the game master')).toBeVisible();
    expect(within(item).getByText('(dropped)')).toBeInTheDocument();
    expect(await within(tray).findByRole('button', { name: 'Roll' })).toBeEnabled();

    // An invalid expression explains why.
    await user.clear(within(tray).getByLabelText('Dice to roll'));
    await user.type(within(tray).getByLabelText('Dice to roll'), '500d6');
    await user.click(within(tray).getByRole('button', { name: 'Roll' }));
    latest().receive({
      type: 'error',
      requestId: latest().lastCommand().requestId,
      code: 'invalid_expression',
      message: 'invalid dice expression: at most 100 dice',
    });
    expect(await within(tray).findByRole('alert')).toHaveTextContent(
      'Check the dice: at most 100 dice.',
    );

    // Escape closes the tray and returns focus to its button.
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('complementary', { name: 'Dice' })).not.toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Dice' })).toHaveFocus();
    });
  });

  it('notices other people’s rolls while the tray is closed, not earlier ones', async () => {
    await atTheTable([roll('r0', pike, { expression: '1d4', total: 3 })]);
    // History from before this page loaded is not news.
    expect(screen.getByRole('button', { name: 'Dice' })).toBeVisible();
    expect(screen.queryByText(/Pike rolled/)).not.toBeInTheDocument();

    // Others' rolls are.
    latest().receive(
      liveGuest([roll('r0', pike, { expression: '1d4', total: 3 }), roll('r1', pike)]),
    );
    expect(screen.getByText('Pike rolled 2d20kh1 + 5: 22')).toBeVisible();
    const button = screen.getByRole('button', { name: 'Dice (new rolls)' });
    expect(button).toHaveAttribute('data-unseen', 'true');

    // Your own are not.
    const user = userEvent.setup();
    await user.click(button);
    expect(screen.getByRole('button', { name: 'Dice' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('Pike rolled 2d20kh1 + 5: 22', { selector: 'p' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Close dice' }));
    latest().receive(
      liveGuest([
        roll('r0', pike, { expression: '1d4', total: 3 }),
        roll('r1', pike),
        roll('r2', me),
      ]),
    );
    expect(screen.getByRole('button', { name: 'Dice' })).toHaveAttribute('data-unseen', 'false');
  });

  it('offers the DM everyone or only themselves', async () => {
    mockServer({
      'GET /api/auth/session': () => Response.json({ dm: { id: 'dm1', username: 'alice' } }),
      'GET /api/campaigns/c1': () =>
        Response.json({
          ...ref,
          createdAt: '2026-12-07T00:00:00Z',
          updatedAt: '2026-12-07T00:00:00Z',
        }),
    });
    const user = userEvent.setup();
    renderAt('/campaigns/c1/table');
    await waitFor(() => {
      expect(FakeSocket.instances.length).toBeGreaterThan(0);
    });
    latest().open();
    latest().receive(snapshot({ you: { role: 'dm', admitted: true }, dmConnected: true }));
    // Not before the session starts.
    expect(screen.queryByRole('button', { name: 'Dice' })).not.toBeInTheDocument();
    latest().receive(
      snapshot({
        you: { role: 'dm', admitted: true },
        dmConnected: true,
        session: { live: true, startedAt: '2026-12-09T20:00:00Z' },
        rolls: [roll('r1', pike, { audience: 'dm' })],
      }),
    );
    await user.click(screen.getByRole('button', { name: 'Dice' }));
    const tray = screen.getByRole('complementary', { name: 'Dice' });
    expect(
      within(tray)
        .getAllByRole('radio')
        .map((r) => r.getAttribute('value')),
    ).toEqual(['public', 'private']);
    const item = within(tray).getByRole('listitem', { name: 'Pike rolled 2d20kh1 + 5: 22' });
    expect(within(item).getByText('Only you and them')).toBeVisible();
  });
});
