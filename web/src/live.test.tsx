import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppRoutes } from './App.tsx';
import { closeRemoved, parseSnapshot, type LiveState } from './live.ts';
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
    protocol: 1,
    rev,
    state: {
      session: { live: false, startedAt: null },
      dmConnected: null,
      participants: [],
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
    expect(parseSnapshot({ ...good, protocol: 2 })).toBeNull();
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
      'GET /api/campaigns/c1/invitation': () => Response.json({ active: false, createdAt: null }),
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
