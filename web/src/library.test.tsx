import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppRoutes } from './App.tsx';
import type { Asset, Folder } from './api.ts';
import type { PdfMap } from './pdfMap.ts';
import { SessionProvider } from './session.tsx';

const pdfState = vi.hoisted(() => ({ pages: 3, rasterized: [] as string[], closed: 0 }));
vi.mock('./pdfMap.ts', () => ({
  openPdfMap: (file: File): Promise<PdfMap> => {
    if (file.name.startsWith('bad')) return Promise.reject(new Error('unreadable'));
    return Promise.resolve({
      pageCount: pdfState.pages,
      thumbnail: () => Promise.resolve(new Blob(['x'], { type: 'image/png' })),
      rasterize: (page, suffix) => {
        const base = file.name.replace(/\.pdf$/i, '');
        const name = `${suffix ? `${base} page ${String(page)}` : base}.png`;
        pdfState.rasterized.push(name);
        return Promise.resolve(new File(['png'], name, { type: 'image/png' }));
      },
      close: () => {
        pdfState.closed++;
        return Promise.resolve();
      },
    });
  },
}));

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
    folderId: null,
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

function library(assets: Asset[], folders: Folder[] = []) {
  return Response.json({
    assets,
    folders,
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

  it('searches, filters by use and sorts the library', async () => {
    mockServer({
      'GET /api/auth/session': signedIn,
      'GET /api/assets': () =>
        library([
          asset('a1', 'Crypt', 'map', [crypt]),
          asset('a2', 'Tomb', 'map', [tomb]),
          asset('a3', 'Old Mill', 'map'),
          asset('a4', 'Wolf', 'token'),
        ]),
    });
    const user = userEvent.setup();
    renderAt('/library');
    await screen.findByRole('list', { name: 'Images' });
    // The grid is replaced while nothing matches, so look it up each time.
    const names = () =>
      Array.from(screen.getByRole('list', { name: 'Images' }).querySelectorAll(':scope > li')).map(
        (li) => li.getAttribute('aria-label'),
      );
    expect(names()).toHaveLength(4);

    await user.type(screen.getByRole('searchbox', { name: 'Search' }), 'o');
    // The assets share a creation time, so ties fall back to name order.
    expect(names()).toEqual(['Old Mill', 'Tomb', 'Wolf']);
    expect(screen.getByRole('status')).toHaveTextContent('3 of 4 shown.');

    await user.selectOptions(screen.getByLabelText('Used in'), 'Nothing (unused)');
    expect(names()).toEqual(['Old Mill', 'Wolf']);
    await user.selectOptions(screen.getByLabelText('Sort'), 'Name');
    expect(names()).toEqual(['Old Mill', 'Wolf']);

    await user.type(screen.getByRole('searchbox', { name: 'Search' }), 'zzz');
    expect(screen.getByText('Nothing matches.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear search and filters' }));
    expect(names()).toHaveLength(4);
    expect(screen.getByRole('searchbox', { name: 'Search' })).toHaveValue('');

    // Campaigns that use images are offered by name.
    await user.selectOptions(screen.getByLabelText('Used in'), 'Abbey');
    expect(names()).toEqual(['Crypt']);
  });

  it('uploads as the kind being viewed, until changed', async () => {
    mockServer({ 'GET /api/auth/session': signedIn, 'GET /api/assets': () => library([]) });
    const user = userEvent.setup();
    renderAt('/library');
    await screen.findByText(/No images yet/);
    const uploadAs = screen.getByLabelText('Upload as');
    expect(uploadAs).toHaveValue('map');
    await user.click(screen.getByRole('button', { name: 'Tokens' }));
    expect(uploadAs).toHaveValue('token');
    await user.click(screen.getByRole('button', { name: 'Images' }));
    expect(uploadAs).toHaveValue('image');
    // "All" has no kind of its own, so the last choice stays.
    await user.click(screen.getByRole('button', { name: 'All' }));
    expect(uploadAs).toHaveValue('image');
    await user.selectOptions(uploadAs, 'map');
    expect(uploadAs).toHaveValue('map');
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

  describe('PDF maps', () => {
    beforeEach(() => {
      // jsdom has no blob URLs; the page thumbnails ask for them.
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:thumbnail');
      vi.spyOn(URL, 'revokeObjectURL').mockReturnValue(undefined);
      pdfState.pages = 3;
      pdfState.rasterized = [];
      pdfState.closed = 0;
    });

    function pdfServer() {
      let assets: Asset[] = [];
      const fetchSpy = mockServer({
        'GET /api/auth/session': signedIn,
        'GET /api/assets': () => library(assets),
        'POST /api/assets': (init) => {
          const file = (init?.body as FormData).get('file') as File;
          assets = [
            ...assets,
            asset(`a${String(assets.length + 1)}`, file.name.replace(/\.png$/, ''), 'map'),
          ];
          return Response.json(assets.at(-1), { status: 201 });
        },
        'POST /api/folders': (init) => {
          const { name } = JSON.parse(init?.body as string) as { name: string };
          return Response.json({ id: 'fnew', name, count: 0 }, { status: 201 });
        },
      });
      return fetchSpy;
    }

    it('imports each chosen page of a multipage PDF as its own map', async () => {
      const fetchSpy = pdfServer();
      const user = userEvent.setup({ applyAccept: false });
      renderAt('/library');
      await screen.findByText(/No images yet/);
      await user.upload(
        screen.getByLabelText('Upload images'),
        new File(['%PDF'], 'Atlas.pdf', { type: 'application/pdf' }),
      );
      const dialog = await screen.findByRole('dialog', { name: 'Choose pages from Atlas.pdf' });
      const submit = within(dialog).getByRole('button', { name: 'Import map' });
      expect(submit).toBeDisabled();
      await user.click(within(dialog).getByRole('checkbox', { name: /Page 3/ }));
      await user.click(within(dialog).getByRole('checkbox', { name: /Page 1/ }));
      await user.click(within(dialog).getByRole('button', { name: 'Import 2 maps' }));
      await waitFor(() => {
        expect(pdfState.rasterized).toEqual(['Atlas page 1.png', 'Atlas page 3.png']);
      });
      expect(await screen.findByRole('listitem', { name: 'Atlas page 3' })).toBeInTheDocument();
      // Two maps and, by default, a folder named after the file to hold them.
      const posts = fetchSpy.mock.calls.filter(([, init]) => init?.method === 'POST');
      expect(posts.map(([url]) => (url instanceof Request ? url.url : url.toString()))).toEqual([
        '/api/folders',
        '/api/assets',
        '/api/assets',
      ]);
      expect(JSON.parse(posts[0]?.[1]?.body as string)).toEqual({ name: 'Atlas' });
      for (const post of posts.slice(1)) {
        expect((post[1]?.body as FormData).get('folderId')).toBe('fnew');
      }
      expect(pdfState.closed).toBe(1);
    });

    it('can import pages without a folder', async () => {
      const fetchSpy = pdfServer();
      const user = userEvent.setup({ applyAccept: false });
      renderAt('/library');
      await screen.findByText(/No images yet/);
      await user.upload(
        screen.getByLabelText('Upload images'),
        new File(['%PDF'], 'Atlas.pdf', { type: 'application/pdf' }),
      );
      const dialog = await screen.findByRole('dialog', { name: /Choose pages/ });
      await user.click(within(dialog).getByRole('checkbox', { name: /Page 1/ }));
      // A single page never needs a folder of its own.
      expect(within(dialog).queryByRole('checkbox', { name: /folder named/ })).toBeNull();
      await user.click(within(dialog).getByRole('checkbox', { name: /Page 2/ }));
      await user.click(within(dialog).getByRole('checkbox', { name: /folder named “Atlas”/ }));
      await user.click(within(dialog).getByRole('button', { name: 'Import 2 maps' }));
      expect(await screen.findByRole('listitem', { name: 'Atlas page 2' })).toBeInTheDocument();
      const posts = fetchSpy.mock.calls.filter(([, init]) => init?.method === 'POST');
      expect(posts.map(([url]) => (url instanceof Request ? url.url : url.toString()))).toEqual([
        '/api/assets',
        '/api/assets',
      ]);
      expect((posts[0]?.[1]?.body as FormData).get('folderId')).toBeNull();
    });

    it('imports nothing when the page choice is cancelled', async () => {
      const fetchSpy = pdfServer();
      const user = userEvent.setup({ applyAccept: false });
      renderAt('/library');
      await screen.findByText(/No images yet/);
      await user.upload(
        screen.getByLabelText('Upload images'),
        new File(['%PDF'], 'Atlas.pdf', { type: 'application/pdf' }),
      );
      const dialog = await screen.findByRole('dialog', { name: /Choose pages/ });
      await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });
      expect(fetchSpy.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
      expect(pdfState.closed).toBe(1);
    });

    it('imports a single-page PDF without asking', async () => {
      pdfState.pages = 1;
      pdfServer();
      const user = userEvent.setup({ applyAccept: false });
      renderAt('/library');
      await screen.findByText(/No images yet/);
      await user.upload(
        screen.getByLabelText('Upload images'),
        new File(['%PDF'], 'Cave.pdf', { type: 'application/pdf' }),
      );
      expect(await screen.findByRole('listitem', { name: 'Cave' })).toBeInTheDocument();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(pdfState.rasterized).toEqual(['Cave.png']);
    });

    it('limits how many pages one import can take', async () => {
      pdfState.pages = 25;
      pdfServer();
      const user = userEvent.setup({ applyAccept: false });
      renderAt('/library');
      await screen.findByText(/No images yet/);
      await user.upload(
        screen.getByLabelText('Upload images'),
        new File(['%PDF'], 'Atlas.pdf', { type: 'application/pdf' }),
      );
      const dialog = await screen.findByRole('dialog', { name: /Choose pages/ });
      for (let page = 1; page <= 20; page++) {
        await user.click(
          within(dialog).getByRole('checkbox', { name: new RegExp(`Page ${String(page)}$`) }),
        );
      }
      expect(within(dialog).getByRole('checkbox', { name: /Page 21/ })).toBeDisabled();
    });

    it('explains a PDF that cannot be read', async () => {
      pdfServer();
      const user = userEvent.setup({ applyAccept: false });
      renderAt('/library');
      await screen.findByText(/No images yet/);
      await user.upload(
        screen.getByLabelText('Upload images'),
        new File(['nope'], 'bad.pdf', { type: 'application/pdf' }),
      );
      expect(await screen.findByRole('alert')).toHaveTextContent('Could not import the PDF page');
    });
  });

  describe('folders', () => {
    const crypts: Folder = { id: 'f1', name: 'Crypts', count: 1 };
    const inCrypts: Asset = { ...asset('a1', 'Crypt level 1', 'map'), folderId: 'f1' };

    it('shows one folder at a time and uploads into the folder being viewed', async () => {
      const fetchSpy = mockServer({
        'GET /api/auth/session': signedIn,
        'GET /api/assets': () => library([inCrypts, asset('a2', 'Wolf', 'token')], [crypts]),
        'POST /api/assets': () => Response.json(asset('a3', 'New', 'map'), { status: 201 }),
      });
      const user = userEvent.setup();
      renderAt('/library');
      const grid = await screen.findByRole('list', { name: 'Images' });
      expect(within(grid).getByRole('listitem', { name: 'Crypt level 1' })).toHaveTextContent(
        'In folder “Crypts”',
      );

      await user.selectOptions(screen.getByLabelText('Folder'), 'f1');
      expect(within(grid).getAllByRole('listitem')).toHaveLength(1);
      expect(screen.getByLabelText('Upload into')).toHaveValue('f1');
      await user.selectOptions(screen.getByLabelText('Folder'), 'none');
      expect(within(grid).getByText('Wolf')).toBeInTheDocument();
      expect(screen.getByLabelText('Upload into')).toHaveValue('');

      await user.selectOptions(screen.getByLabelText('Upload into'), 'f1');
      await user.upload(screen.getByLabelText('Upload images'), png('New.png'));
      await waitFor(() => {
        expect(fetchSpy.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(true);
      });
      const post = fetchSpy.mock.calls.find(([, init]) => init?.method === 'POST');
      expect((post?.[1]?.body as FormData).get('folderId')).toBe('f1');
    });

    it('moves an image to a folder when editing it, and only then sends the folder', async () => {
      const bodies: unknown[] = [];
      mockServer({
        'GET /api/auth/session': signedIn,
        'GET /api/assets': () => library([asset('a2', 'Wolf', 'token')], [crypts]),
        'PATCH /api/assets/a2': (init) => {
          bodies.push(JSON.parse(init?.body as string));
          return Response.json(asset('a2', 'Wolf', 'token'));
        },
      });
      const user = userEvent.setup();
      renderAt('/library');
      const card = await screen.findByRole('listitem', { name: 'Wolf' });
      await user.click(within(card).getByRole('button', { name: 'Options for Wolf' }));
      await user.click(screen.getByRole('button', { name: 'Edit' }));
      await user.click(screen.getByRole('button', { name: 'Save' }));
      await user.click(within(card).getByRole('button', { name: 'Options for Wolf' }));
      await user.click(screen.getByRole('button', { name: 'Edit' }));
      await user.selectOptions(within(card).getByLabelText('Folder'), 'f1');
      await user.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => {
        expect(bodies).toHaveLength(2);
      });
      expect(bodies[0]).toEqual({ kind: 'token', name: 'Wolf' });
      expect(bodies[1]).toEqual({ kind: 'token', name: 'Wolf', folderId: 'f1' });
    });

    it('creates, renames and deletes folders, keeping their images', async () => {
      let folders: Folder[] = [crypts];
      const calls: string[] = [];
      mockServer({
        'GET /api/auth/session': signedIn,
        'GET /api/assets': () => library([inCrypts], folders),
        'POST /api/folders': (init) => {
          const { name } = JSON.parse(init?.body as string) as { name: string };
          if (name === 'Crypts') {
            return Response.json(
              { error: { code: 'folder_name_taken', message: 'taken' } },
              { status: 409 },
            );
          }
          calls.push(`create ${name}`);
          folders = [...folders, { id: 'f2', name, count: 0 }];
          return Response.json(folders[1], { status: 201 });
        },
        'PATCH /api/folders/f2': (init) => {
          const { name } = JSON.parse(init?.body as string) as { name: string };
          calls.push(`rename ${name}`);
          folders = [crypts, { id: 'f2', name, count: 0 }];
          return Response.json(folders[1]);
        },
        'DELETE /api/folders/f1': () => {
          calls.push('delete f1');
          folders = folders.filter((f) => f.id !== 'f1');
          inCrypts.folderId = null;
          return new Response(null, { status: 204 });
        },
      });
      const user = userEvent.setup();
      renderAt('/library');
      await screen.findByRole('list', { name: 'Images' });
      await user.click(screen.getByText('Manage folders'));

      await user.type(screen.getByLabelText('New folder'), 'Crypts');
      await user.click(screen.getByRole('button', { name: 'Add folder' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'You already have a folder with that name.',
      );

      await user.clear(screen.getByLabelText('New folder'));
      await user.type(screen.getByLabelText('New folder'), 'Harbour');
      await user.click(screen.getByRole('button', { name: 'Add folder' }));
      const harbour = await screen.findByRole('listitem', { name: 'Harbour' });

      await user.click(within(harbour).getByRole('button', { name: 'Rename Harbour' }));
      await user.clear(screen.getByLabelText('Folder name'));
      await user.type(screen.getByLabelText('Folder name'), 'Docks');
      await user.click(screen.getByRole('button', { name: 'Save' }));
      expect(await screen.findByRole('listitem', { name: 'Docks' })).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Delete Crypts' }));
      expect(screen.getByText(/will not be deleted/)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Delete folder' }));
      await waitFor(() => {
        expect(screen.queryByRole('listitem', { name: 'Crypts' })).not.toBeInTheDocument();
      });
      expect(calls).toEqual(['create Harbour', 'rename Docks', 'delete f1']);
      // The image is still listed, without a folder.
      const card = screen.getByRole('listitem', { name: 'Crypt level 1' });
      expect(card).not.toHaveTextContent('In folder');
    });
  });

  it('moves several selected images into a folder at once', async () => {
    const patches: string[] = [];
    mockServer({
      'GET /api/auth/session': signedIn,
      'GET /api/assets': () =>
        library(
          [
            asset('a1', 'Crypt 1', 'map'),
            asset('a2', 'Crypt 2', 'map'),
            asset('a3', 'Wolf', 'token'),
          ],
          [{ id: 'f1', name: 'Crypts', count: 0 }],
        ),
      'PATCH /api/assets/a1': (init) => {
        patches.push(`a1 ${init?.body as string}`);
        return Response.json(asset('a1', 'Crypt 1', 'map'));
      },
      'PATCH /api/assets/a2': (init) => {
        patches.push(`a2 ${init?.body as string}`);
        return Response.json(asset('a2', 'Crypt 2', 'map'));
      },
    });
    const user = userEvent.setup();
    renderAt('/library');
    await screen.findByRole('list', { name: 'Images' });
    await user.click(screen.getByRole('button', { name: 'Select images' }));
    expect(screen.getByRole('button', { name: 'Move' })).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: 'Select Crypt 1' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Crypt 2' }));
    expect(screen.getByRole('status', { name: '' })).toHaveTextContent('2 selected');
    await user.selectOptions(screen.getByLabelText('Move to'), 'f1');
    await user.click(screen.getByRole('button', { name: 'Move' }));
    await waitFor(() => {
      expect(patches).toHaveLength(2);
    });
    expect(patches).toEqual([
      'a1 {"kind":"map","name":"Crypt 1","folderId":"f1"}',
      'a2 {"kind":"map","name":"Crypt 2","folderId":"f1"}',
    ]);
    // Selecting everything shown, then leaving select mode.
    await user.click(screen.getByRole('button', { name: 'Select all shown' }));
    expect(screen.getByRole('status', { name: '' })).toHaveTextContent('3 selected');
    await user.click(screen.getByRole('button', { name: 'Done selecting' }));
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('accepts a JPEG the browser reports without a type, leaving the check to the server', async () => {
    let assets: Asset[] = [];
    const fetchSpy = mockServer({
      'GET /api/auth/session': signedIn,
      'GET /api/assets': () => library(assets),
      'POST /api/assets': () => {
        assets = [asset('a4', 'Photo', 'map')];
        return Response.json(assets[0], { status: 201 });
      },
    });
    const user = userEvent.setup({ applyAccept: false });
    renderAt('/library');
    await screen.findByText(/No images yet/);
    await user.upload(
      screen.getByLabelText('Upload images'),
      new File(['jpeg bytes'], 'Photo.JPG', { type: '' }),
    );
    expect(await screen.findByRole('listitem', { name: 'Photo' })).toBeInTheDocument();
    expect(fetchSpy.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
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
