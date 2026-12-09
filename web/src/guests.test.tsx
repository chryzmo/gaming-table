import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppRoutes } from './App.tsx';
import { PlayersPanel } from './PlayersPanel.tsx';
import { SessionProvider } from './session.tsx';

const urlOf = (input: RequestInfo | URL) =>
  input instanceof Request ? input.url : input.toString();

type Handler = (init: RequestInit | undefined) => Response;

function mockServer(routes: Record<string, Handler>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = urlOf(input);
    const handler = routes[`${init?.method ?? 'GET'} ${url}`];
    if (!handler) {
      return Promise.resolve(
        Response.json({ error: { code: 'not_found', message: 'not found' } }, { status: 404 }),
      );
    }
    return Promise.resolve(handler(init));
  });
}

const secret = 'A'.repeat(43);
const ref = { id: 'c1', name: 'Curse of the Mists' };
const grog = {
  id: 'g1',
  displayName: 'Grog',
  createdAt: '2026-12-07T00:00:00Z',
  lastSeenAt: '2026-12-07T00:00:00Z',
};
const invalid = () =>
  Response.json(
    { error: { code: 'invalid_invitation', message: 'invalid or revoked' } },
    { status: 404 },
  );

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <SessionProvider>
        <AppRoutes />
      </SessionProvider>
    </MemoryRouter>,
  );
}

describe('join page', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState(null, '', `/join#${secret}`);
  });
  afterEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it('removes the secret from the address bar, joins and shows the waiting room', async () => {
    const fetchSpy = mockServer({
      'POST /api/join/lookup': () =>
        Response.json({ campaign: ref, invitationActive: true, guest: null }),
      'POST /api/join': () => Response.json({ campaign: ref, guest: grog }, { status: 201 }),
      'GET /api/play/c1/session': () => Response.json({ campaign: ref, guest: grog }),
    });
    const user = userEvent.setup();
    renderAt('/join');
    expect(await screen.findByText(/You’re invited to/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Curse of the Mists' })).toBeInTheDocument();
    expect(window.location.hash).toBe('');
    expect(window.location.href).not.toContain(secret);

    await user.type(screen.getByLabelText('Your display name'), 'Grog');
    await user.click(screen.getByRole('button', { name: 'Join the table' }));
    expect(await screen.findByRole('heading', { name: 'Waiting room' })).toBeInTheDocument();
    const join = fetchSpy.mock.calls.find(([url]) => url === '/api/join');
    expect(join?.[1]?.body).toBe(JSON.stringify({ secret, displayName: 'Grog' }));
    // The secret never appears in a request URL.
    for (const [url] of fetchSpy.mock.calls) expect(urlOf(url)).not.toContain(secret);
  });

  it('welcomes a returning guest with their name filled in', async () => {
    mockServer({
      'POST /api/join/lookup': () =>
        Response.json({ campaign: ref, invitationActive: false, guest: grog }),
    });
    renderAt('/join');
    expect(await screen.findByText(/Welcome back to/)).toBeInTheDocument();
    expect(screen.getByLabelText('Your display name')).toHaveValue('Grog');
    expect(screen.getByRole('button', { name: 'Join the table' })).toBeEnabled();
  });

  it('explains an invalid or revoked link', async () => {
    mockServer({ 'POST /api/join/lookup': invalid });
    renderAt('/join');
    expect(await screen.findByRole('alert')).toHaveTextContent(/invalid or has been revoked/);
  });

  it('explains a link without its secret', async () => {
    window.history.replaceState(null, '', '/join');
    const fetchSpy = mockServer({});
    renderAt('/join');
    expect(await screen.findByRole('alert')).toHaveTextContent(/incomplete/);
    expect(fetchSpy.mock.calls.some(([url]) => urlOf(url).startsWith('/api/join'))).toBe(false);
  });

  it('shows the server reason when joining fails', async () => {
    mockServer({
      'POST /api/join/lookup': () =>
        Response.json({ campaign: ref, invitationActive: true, guest: null }),
      'POST /api/join': () =>
        Response.json({ error: { code: 'campaign_full', message: 'full' } }, { status: 409 }),
    });
    const user = userEvent.setup();
    renderAt('/join');
    await user.type(await screen.findByLabelText('Your display name'), 'Grog');
    await user.click(screen.getByRole('button', { name: 'Join the table' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/no room for more players/);
  });
});

describe('play page', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('tells a browser without an identity to use the invitation link', async () => {
    mockServer({
      'GET /api/play/c1/session': () => Response.json({ campaign: null, guest: null }),
    });
    renderAt('/play/c1');
    expect(await screen.findByRole('heading', { name: 'You’re not in this game' })).toBeVisible();
  });
});

describe('campaign invitation and players', () => {
  const signedIn = () => Response.json({ dm: { id: 'dm1', username: 'alice' } });
  const campaign = () =>
    Response.json({ ...ref, createdAt: '2026-12-07T00:00:00Z', updatedAt: '2026-12-07T00:00:00Z' });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('creates a link, remembers it on a remount, and revokes it', async () => {
    const inactive = { id: null, active: false, createdAt: null };
    const active = { id: 'invite-1', active: true, createdAt: '2026-12-07T00:00:00Z' };
    let invitation: typeof active | typeof inactive = inactive;
    mockServer({
      'GET /api/auth/session': signedIn,
      'GET /api/campaigns/c1': campaign,
      'GET /api/campaigns/c1/invitation': () => Response.json(invitation),
      'POST /api/campaigns/c1/invitation': () => {
        invitation = active;
        return Response.json({ secret, invitation }, { status: 201 });
      },
      'DELETE /api/campaigns/c1/invitation': () => {
        invitation = inactive;
        return new Response(null, { status: 204 });
      },
      'GET /api/campaigns/c1/guests': () => Response.json({ guests: [] }),
    });
    const user = userEvent.setup();
    const view = renderAt('/campaigns/c1');
    await user.click(await screen.findByRole('button', { name: 'Create invitation link' }));
    const link = await screen.findByLabelText('Share this link with your players');
    expect(link).toHaveValue(`${window.location.origin}/join#${secret}`);
    view.unmount();
    renderAt('/campaigns/c1');
    expect(await screen.findByLabelText('Share this link with your players')).toHaveValue(
      `${window.location.origin}/join#${secret}`,
    );

    await user.click(screen.getByRole('button', { name: 'Revoke link' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Revoke the invitation link?' });
    await user.click(within(dialog).getByRole('button', { name: 'Revoke link' }));
    expect(await screen.findByText(/No active link/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Share this link with your players')).not.toBeInTheDocument();
  });

  it('lists players and removes one after confirmation', async () => {
    const fetchSpy = mockServer({
      'GET /api/auth/session': signedIn,
      'GET /api/campaigns/c1': campaign,
      'GET /api/campaigns/c1/invitation': () =>
        Response.json({ id: 'invite-1', active: true, createdAt: '2026-12-07T00:00:00Z' }),
      'GET /api/campaigns/c1/guests': () => Response.json({ guests: [grog] }),
      'DELETE /api/campaigns/c1/guests/g1': () => new Response(null, { status: 204 }),
    });
    const user = userEvent.setup();
    renderAt('/campaigns/c1');
    const list = await screen.findByRole('list', { name: 'Players' });
    expect(within(list).getByText('Grog')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Remove Grog' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Remove Grog?' });
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.click(within(dialog).getByRole('button', { name: 'Remove player' }));
    expect(await screen.findByText('Nobody has joined yet.')).toBeInTheDocument();
    expect(
      fetchSpy.mock.calls.some(
        ([url, init]) => url === '/api/campaigns/c1/guests/g1' && init?.method === 'DELETE',
      ),
    ).toBe(true);
  });
});

describe('players panel', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('picks up a newly connected player without a reload', async () => {
    const pike = { ...grog, id: 'g2', displayName: 'Pike' };
    let guests = [grog];
    const fetchSpy = mockServer({
      'GET /api/campaigns/c1/guests': () => Response.json({ guests }),
    });
    const { rerender } = render(<PlayersPanel campaignId="c1" connectedGuestIds={['g1']} />);
    const list = await screen.findByRole('list', { name: 'Players' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Pike joins and connects: the panel reloads once and shows them.
    guests = [grog, pike];
    rerender(<PlayersPanel campaignId="c1" connectedGuestIds={['g1', 'g2']} />);
    expect(await within(list).findByText('Pike')).toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    // Known players connecting or leaving cause no further requests.
    rerender(<PlayersPanel campaignId="c1" connectedGuestIds={['g2']} />);
    rerender(<PlayersPanel campaignId="c1" connectedGuestIds={['g1', 'g2']} />);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('does not reload repeatedly for a connected player the server no longer lists', async () => {
    const fetchSpy = mockServer({
      'GET /api/campaigns/c1/guests': () => Response.json({ guests: [grog] }),
    });
    render(<PlayersPanel campaignId="c1" connectedGuestIds={['g1', 'gone']} />);
    await screen.findByRole('list', { name: 'Players' });
    await vi.waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});
