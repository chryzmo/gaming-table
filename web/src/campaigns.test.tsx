import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppRoutes } from './App.tsx';
import { SessionProvider } from './session.tsx';

type Handler = (init: RequestInit | undefined) => Response;

function mockServer(routes: Record<string, Handler>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    const handler = routes[`${init?.method ?? 'GET'} ${url}`];
    if (!handler) {
      return Promise.resolve(
        Response.json({ error: { code: 'not_found', message: 'not found' } }, { status: 404 }),
      );
    }
    return Promise.resolve(handler(init));
  });
}

const signedIn = () => Response.json({ dm: { id: 'dm1', username: 'alice' } });
const campaign = (id: string, name: string) => ({
  id,
  name,
  createdAt: '2026-12-07T00:00:00Z',
  updatedAt: '2026-12-07T00:00:00Z',
});

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <SessionProvider>
        <AppRoutes />
      </SessionProvider>
    </MemoryRouter>,
  );
}

describe('campaign list', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('shows an empty state', async () => {
    mockServer({
      'GET /api/auth/session': signedIn,
      'GET /api/campaigns': () => Response.json({ campaigns: [] }),
    });
    renderAt('/');
    expect(await screen.findByText(/No campaigns yet/)).toBeInTheDocument();
  });

  it('lists campaigns as links and adds a new one in name order', async () => {
    const fetchSpy = mockServer({
      'GET /api/auth/session': signedIn,
      'GET /api/campaigns': () => Response.json({ campaigns: [campaign('c2', 'Zeta')] }),
      'POST /api/campaigns': () => Response.json(campaign('c1', 'Alpha'), { status: 201 }),
    });
    const user = userEvent.setup();
    renderAt('/');
    const list = await screen.findByRole('list', { name: 'Campaigns' });
    expect(within(list).getByRole('link', { name: 'Zeta' })).toHaveAttribute(
      'href',
      '/campaigns/c2',
    );

    await user.type(screen.getByLabelText('New campaign name'), 'Alpha');
    await user.click(screen.getByRole('button', { name: 'Create campaign' }));
    await waitFor(() => {
      expect(
        within(list)
          .getAllByRole('link')
          .map((a) => a.textContent),
      ).toEqual(['Alpha', 'Zeta']);
    });
    expect(screen.getByLabelText('New campaign name')).toHaveValue('');
    const post = fetchSpy.mock.calls.find(([, init]) => init?.method === 'POST');
    expect(post?.[1]?.body).toBe(JSON.stringify({ name: 'Alpha' }));
  });

  it('explains validation and limit errors', async () => {
    let response = () =>
      Response.json({ error: { code: 'invalid_name', message: 'bad' } }, { status: 422 });
    mockServer({
      'GET /api/auth/session': signedIn,
      'GET /api/campaigns': () => Response.json({ campaigns: [] }),
      'POST /api/campaigns': () => response(),
    });
    const user = userEvent.setup();
    renderAt('/');
    await user.type(await screen.findByLabelText('New campaign name'), 'x');
    await user.click(screen.getByRole('button', { name: 'Create campaign' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a name of 1–80 characters.');

    response = () =>
      Response.json({ error: { code: 'limit_reached', message: 'too many' } }, { status: 409 });
    await user.click(screen.getByRole('button', { name: 'Create campaign' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('maximum number of campaigns');
  });

  it('reports a load failure', async () => {
    mockServer({
      'GET /api/auth/session': signedIn,
      'GET /api/campaigns': () => Response.json({ unexpected: true }),
    });
    renderAt('/');
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load your campaigns');
  });
});

describe('campaign page', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('shows not found for an unknown or foreign campaign', async () => {
    mockServer({ 'GET /api/auth/session': signedIn });
    renderAt('/campaigns/someone-elses');
    expect(await screen.findByRole('heading', { name: 'Campaign not found' })).toBeInTheDocument();
  });

  it('renames a campaign', async () => {
    mockServer({
      'GET /api/auth/session': signedIn,
      'GET /api/campaigns/c1': () => Response.json(campaign('c1', 'Old name')),
      'PATCH /api/campaigns/c1': () => Response.json(campaign('c1', 'New name')),
    });
    const user = userEvent.setup();
    renderAt('/campaigns/c1');
    await user.click(await screen.findByRole('button', { name: 'Campaign settings' }));
    await user.click(screen.getByRole('button', { name: 'Rename' }));
    const input = screen.getByLabelText('Campaign name');
    await user.clear(input);
    await user.type(input, 'New name');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('heading', { name: 'New name' })).toBeInTheDocument();
  });

  it('cancels deletion with Escape and restores focus', async () => {
    const fetchSpy = mockServer({
      'GET /api/auth/session': signedIn,
      'GET /api/campaigns/c1': () => Response.json(campaign('c1', 'Keep me')),
    });
    const user = userEvent.setup();
    renderAt('/campaigns/c1');
    const menuButton = await screen.findByRole('button', { name: 'Campaign settings' });
    await user.click(menuButton);
    await user.click(screen.getByRole('button', { name: 'Delete campaign' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Delete “Keep me”?' });
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.tab();
    expect(within(dialog).getByRole('button', { name: 'Delete permanently' })).toHaveFocus();
    await user.tab();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await waitFor(() => {
      expect(menuButton).toHaveFocus();
    });
    expect(fetchSpy.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
  });

  it('deletes after confirmation and returns to the list', async () => {
    mockServer({
      'GET /api/auth/session': signedIn,
      'GET /api/campaigns/c1': () => Response.json(campaign('c1', 'Doomed')),
      'DELETE /api/campaigns/c1': () => new Response(null, { status: 204 }),
      'GET /api/campaigns': () => Response.json({ campaigns: [] }),
    });
    const user = userEvent.setup();
    renderAt('/campaigns/c1');
    await user.click(await screen.findByRole('button', { name: 'Campaign settings' }));
    await user.click(screen.getByRole('button', { name: 'Delete campaign' }));
    await user.click(screen.getByRole('button', { name: 'Delete permanently' }));
    expect(await screen.findByRole('heading', { name: 'Your campaigns' })).toBeInTheDocument();
  });
});
