import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppRoutes } from './App.tsx';
import { SessionProvider } from './session.tsx';

type Handler = (init: RequestInit | undefined) => Response;

/** Routes mocked fetch calls by "METHOD path". */
function mockServer(routes: Record<string, Handler>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    const key = `${init?.method ?? 'GET'} ${url}`;
    const handler = routes[key];
    if (!handler) {
      // Health checks and the (empty) campaign list.
      return Promise.resolve(
        Response.json(url === '/api/campaigns' ? { campaigns: [] } : { status: 'ok' }),
      );
    }
    return Promise.resolve(handler(init));
  });
}

const alice = { id: 'abc', username: 'alice' };
const signedOut = () => Response.json({ dm: null });

function renderApp(path = '/') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <SessionProvider>
        <AppRoutes />
      </SessionProvider>
    </MemoryRouter>,
  );
}

describe('DM sign-in', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('redirects signed-out visitors to the sign-in page', async () => {
    mockServer({ 'GET /api/auth/session': signedOut });
    renderApp('/');
    expect(await screen.findByRole('heading', { name: 'Game master sign-in' })).toBeInTheDocument();
  });

  it('signs in and shows the signed-in DM', async () => {
    const fetchSpy = mockServer({
      'GET /api/auth/session': signedOut,
      'POST /api/auth/login': () => Response.json(alice),
    });
    const user = userEvent.setup();
    renderApp('/');
    await user.type(await screen.findByLabelText('Username'), 'alice');
    await user.type(screen.getByLabelText('Password'), 'correct horse battery');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('alice')).toBeInTheDocument();
    expect(screen.getByText(/Signed in as/)).toBeInTheDocument();
    const loginCall = fetchSpy.mock.calls.find(([url]) => url === '/api/auth/login');
    expect(loginCall?.[1]).toMatchObject({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: 'correct horse battery' }),
    });
  });

  it('shows an error and clears the password on bad credentials', async () => {
    mockServer({
      'GET /api/auth/session': signedOut,
      'POST /api/auth/login': () =>
        Response.json(
          { error: { code: 'invalid_credentials', message: 'invalid username or password' } },
          { status: 401 },
        ),
    });
    const user = userEvent.setup();
    renderApp('/login');
    await user.type(await screen.findByLabelText('Username'), 'alice');
    await user.type(screen.getByLabelText('Password'), 'wrong password');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Incorrect username or password.');
    expect(screen.getByLabelText('Password')).toHaveValue('');
  });

  it('explains rate limiting using Retry-After', async () => {
    mockServer({
      'GET /api/auth/session': signedOut,
      'POST /api/auth/login': () =>
        Response.json(
          { error: { code: 'rate_limited', message: 'too many' } },
          { status: 429, headers: { 'Retry-After': '600' } },
        ),
    });
    const user = userEvent.setup();
    renderApp('/login');
    await user.type(await screen.findByLabelText('Username'), 'alice');
    await user.type(screen.getByLabelText('Password'), 'whatever password');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Try again in 10 minutes.');
  });

  it('signs out', async () => {
    mockServer({
      'GET /api/auth/session': () => Response.json({ dm: alice }),
      'POST /api/auth/logout': () => new Response(null, { status: 204 }),
    });
    const user = userEvent.setup();
    renderApp('/');
    await user.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('heading', { name: 'Game master sign-in' })).toBeInTheDocument();
  });

  it('rejects malformed account data from the server', async () => {
    mockServer({ 'GET /api/auth/session': () => Response.json({ dm: { id: 1 } }) });
    renderApp('/');
    expect(await screen.findByRole('alert')).toHaveTextContent('Can’t reach the server');
  });
});
