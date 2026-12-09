import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppRoutes } from './App.tsx';
import type { Asset } from './api.ts';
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

function asset(id: string, name: string, kind: Asset['kind'], uses: Asset['uses'] = []): Asset {
  return {
    id,
    kind,
    name,
    mime: 'image/png',
    width: 2048,
    height: 1536,
    bytes: 3 << 20,
    createdAt: '2026-12-08T00:00:00Z',
    updatedAt: '2026-12-08T00:00:00Z',
    uses,
  };
}

const crypt = {
  campaignId: 'c1',
  campaignName: 'Abbey',
  sceneId: 's1',
  sceneName: 'Crypt',
  map: true,
  tokens: 2,
};
const tomb = {
  campaignId: 'c2',
  campaignName: 'Barrow',
  sceneId: 's2',
  sceneName: 'Tomb',
  map: false,
  tokens: 1,
};

function library(assets: Asset[]) {
  return Response.json({
    assets,
    usage: { bytes: 3 << 20, quotaBytes: 1 << 30, count: assets.length, maxCount: 2000 },
    maxUploadBytes: 20 << 20,
    maxDimension: 8192,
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

const png = (name: string, size = 100) =>
  new File([new Uint8Array(size)], name, { type: 'image/png' });

describe('library', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('lists images with their details and filters by kind', async () => {
    mockServer({
      'GET /api/auth/session': signedIn,
      'GET /api/assets': () =>
        library([asset('a1', 'The Old Mill', 'map'), asset('a2', 'Wolf', 'token')]),
    });
    const user = userEvent.setup();
    renderAt('/library');
    const grid = await screen.findByRole('list', { name: 'Images' });
    expect(within(grid).getAllByRole('listitem')).toHaveLength(2);
    const mill = within(grid).getByRole('listitem', { name: 'The Old Mill' });
    expect(mill).toHaveTextContent('Map · 2048×1536 · 3.0 MB');
    expect(mill.querySelector('img')).toHaveAttribute('src', '/api/assets/a1/file');
    expect(screen.getByText(/3\.0 MB of 1\.0 GB used/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Tokens' }));
    expect(within(grid).getAllByRole('listitem')).toHaveLength(1);
    expect(within(grid).getByText('Wolf')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tokens' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('uploads chosen files as the selected kind', async () => {
    let assets: Asset[] = [];
    const fetchSpy = mockServer({
      'GET /api/auth/session': signedIn,
      'GET /api/assets': () => library(assets),
      'POST /api/assets': () => {
        assets = [asset('a3', 'Crypt', 'token')];
        return Response.json(assets[0], { status: 201 });
      },
    });
    const user = userEvent.setup();
    renderAt('/library');
    await screen.findByText(/No images yet/);
    await user.selectOptions(screen.getByLabelText('Upload as'), 'token');
    await user.upload(screen.getByLabelText('Upload images'), png('Crypt.png'));
    expect(await screen.findByRole('listitem', { name: 'Crypt' })).toBeInTheDocument();

    const post = fetchSpy.mock.calls.find(([, init]) => init?.method === 'POST');
    const form = post?.[1]?.body;
    expect(form).toBeInstanceOf(FormData);
    expect((form as FormData).get('kind')).toBe('token');
    expect(((form as FormData).get('file') as File).name).toBe('Crypt.png');
    // The browser chooses the multipart content type.
    expect(post?.[1]?.headers).toBeUndefined();
  });

  it('explains rejected uploads without losing the others', async () => {
    const fetchSpy = mockServer({
      'GET /api/auth/session': signedIn,
      'GET /api/assets': () => library([]),
      'POST /api/assets': () =>
        Response.json({ error: { code: 'quota_exceeded', message: 'full' } }, { status: 409 }),
    });
    const user = userEvent.setup({ applyAccept: false });
    renderAt('/library');
    await screen.findByText(/No images yet/);
    await user.upload(screen.getByLabelText('Upload images'), [
      new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' }),
      png('huge.png', (20 << 20) + 1),
      png('map.png'),
    ]);
    const list = await screen.findByRole('list', { name: 'Uploads' });
    await waitFor(() => {
      expect(within(list).getAllByRole('alert')).toHaveLength(3);
    });
    expect(list).toHaveTextContent('logo.svgOnly PNG, JPEG and WebP images can be uploaded.');
    expect(list).toHaveTextContent('huge.pngFiles can be at most 20.0 MB.');
    expect(list).toHaveTextContent('map.pngYour library is full.');
    // Only the acceptable file was sent.
    expect(fetchSpy.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: 'Dismiss logo.svg' }));
    expect(within(list).getAllByRole('alert')).toHaveLength(2);
  });

  it('renames, changes kind and deletes', async () => {
    let assets = [asset('a1', 'Old Mill', 'map')];
    const fetchSpy = mockServer({
      'GET /api/auth/session': signedIn,
      'GET /api/assets': () => library(assets),
      'PATCH /api/assets/a1': (init) => {
        const body = JSON.parse(init?.body as string) as { kind: Asset['kind']; name: string };
        assets = [{ ...asset('a1', body.name, body.kind) }];
        return Response.json(assets[0]);
      },
      'DELETE /api/assets/a1': () => {
        assets = [];
        return new Response(null, { status: 204 });
      },
    });
    const user = userEvent.setup();
    renderAt('/library');
    await user.click(await screen.findByRole('button', { name: 'Options for Old Mill' }));
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const name = screen.getByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'Baron’s portrait');
    await user.selectOptions(screen.getByLabelText('Kind'), 'image');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const card = await screen.findByRole('listitem', { name: 'Baron’s portrait' });
    expect(card).toHaveTextContent('Image ·');
    const patch = fetchSpy.mock.calls.find(([, init]) => init?.method === 'PATCH');
    expect(patch?.[1]?.body).toBe(JSON.stringify({ kind: 'image', name: 'Baron’s portrait' }));

    await user.click(screen.getByRole('button', { name: 'Options for Baron’s portrait' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Delete image' }));
    expect(await screen.findByText(/No images yet/)).toBeInTheDocument();
  });

  it('is reachable from the main navigation', async () => {
    mockServer({
      'GET /api/auth/session': signedIn,
      'GET /api/campaigns': () => Response.json({ campaigns: [] }),
      'GET /api/assets': () => library([]),
    });
    const user = userEvent.setup();
    renderAt('/');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Campaigns' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await user.click(within(nav).getByRole('link', { name: 'Library' }));
    expect(await screen.findByRole('heading', { name: 'Library' })).toBeInTheDocument();
  });

  it('shows where each image is used', async () => {
    mockServer({
      'GET /api/auth/session': signedIn,
      'GET /api/assets': () =>
        library([asset('a1', 'Cave', 'map', [crypt, tomb]), asset('a2', 'Spare', 'map')]),
    });
    const user = userEvent.setup();
    renderAt('/library');
    const cave = await screen.findByRole('listitem', { name: 'Cave' });
    await user.click(within(cave).getByText('Used in 2 scenes'));
    expect(within(cave).getByRole('link', { name: 'Crypt' })).toHaveAttribute(
      'href',
      '/campaigns/c1/scenes?scene=s1',
    );
    expect(within(cave).getByText('in Abbey · map, 2 tokens')).toBeVisible();
    expect(within(cave).getByText('in Barrow · 1 token')).toBeVisible();
    expect(
      within(screen.getByRole('listitem', { name: 'Spare' })).getByText('Not in any scene'),
    ).toBeVisible();
  });

  it('names the scenes using an image instead of deleting it', async () => {
    const deleted = vi.fn();
    mockServer({
      'GET /api/auth/session': signedIn,
      'GET /api/assets': () => library([asset('a1', 'Cave', 'map', [crypt, tomb])]),
      'DELETE /api/assets/a1': () => {
        deleted();
        return new Response(null, { status: 204 });
      },
    });
    const user = userEvent.setup();
    renderAt('/library');
    await user.click(await screen.findByRole('button', { name: 'Options for Cave' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    const dialog = screen.getByRole('alertdialog', { name: '“Cave” is in use' });
    expect(
      within(dialog).getByText(
        'It can’t be deleted while scenes use it. Delete the tokens showing it and the scene using it as a map first.',
      ),
    ).toBeVisible();
    expect(within(dialog).getByRole('link', { name: 'Tomb' })).toBeVisible();
    expect(within(dialog).queryByRole('button', { name: 'Delete image' })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(deleted).not.toHaveBeenCalled();
  });

  it('lists the scenes when one starts using an image during deletion', async () => {
    let inUse = false;
    mockServer({
      'GET /api/auth/session': signedIn,
      'GET /api/assets': () => library([asset('a1', 'Old Mill', 'map', inUse ? [crypt] : [])]),
      'DELETE /api/assets/a1': () => {
        inUse = true;
        return Response.json(
          { error: { code: 'asset_in_use', message: 'in use' }, uses: [crypt] },
          { status: 409 },
        );
      },
    });
    const user = userEvent.setup();
    renderAt('/library');
    await user.click(await screen.findByRole('button', { name: 'Options for Old Mill' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Delete image' }));
    const dialog = await screen.findByRole('alertdialog', { name: '“Old Mill” is in use' });
    expect(within(dialog).getByRole('link', { name: 'Crypt' })).toBeVisible();
  });
});
