import { useEffect, useId, useRef, useState, type DragEvent, type SubmitEvent } from 'react';
import { Link } from 'react-router';
import {
  ApiError,
  assetFileURL,
  assetKinds,
  createFolder,
  deleteAsset,
  listAssets,
  maxAssetNameChars,
  updateAsset,
  uploadAsset,
  type Asset,
  type AssetKind,
  type AssetUse,
  type AssetLibrary,
  type Folder,
} from './api.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { FolderManager } from './FolderManager.tsx';
import { MoreIcon } from './icons.tsx';
import type { PdfMap } from './pdfMap.ts';
import { PdfPagePicker, pdfFolderName } from './PdfPagePicker.tsx';
import {
  campaignsUsing,
  defaultView,
  isNarrowed,
  viewAssets,
  type LibrarySort,
} from './libraryView.ts';
import { Popover } from './Popover.tsx';

type LoadState =
  { status: 'loading' } | { status: 'error' } | { status: 'ready'; lib: AssetLibrary };

interface UploadItem {
  key: number;
  name: string;
  status: 'uploading' | 'failed';
  error?: string;
}

const kindLabel: Record<AssetKind, string> = { map: 'Map', token: 'Token', image: 'Image' };
const kindPlural: Record<AssetKind, string> = { map: 'Maps', token: 'Tokens', image: 'Images' };
const accepted = ['image/png', 'image/jpeg', 'image/webp'];
const pdfType = 'application/pdf';
// Some systems report no type for a file; the server checks the actual bytes.
const extensionTypes: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};

function imageType(file: File): string {
  if (file.type !== '') return file.type;
  const ext = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase() ?? '';
  return extensionTypes[ext] ?? '';
}

export function formatBytes(n: number): string {
  if (n >= 1 << 30) return `${(n / (1 << 30)).toFixed(1)} GB`;
  if (n >= 1 << 20) return `${(n / (1 << 20)).toFixed(1)} MB`;
  return `${String(Math.max(1, Math.round(n / 1024)))} KB`;
}

/** How a scene uses an image, e.g. "map, 2 tokens". */
export function usageLabel(u: AssetUse): string {
  const parts: string[] = [];
  if (u.map) parts.push('map');
  if (u.tokens > 0) parts.push(u.tokens === 1 ? '1 token' : `${String(u.tokens)} tokens`);
  return parts.join(', ');
}

function scenesLabel(n: number): string {
  return n === 1 ? '1 scene' : `${String(n)} scenes`;
}

/** The scenes using an image, each opening it for preparation. */
function UseList({ uses, linkScenes }: { uses: AssetUse[]; linkScenes: boolean }) {
  return (
    <ul className="use-list">
      {uses.map((u) => (
        <li key={u.sceneId}>
          {linkScenes ? (
            <Link
              to={`/campaigns/${encodeURIComponent(u.campaignId)}/scenes?scene=${encodeURIComponent(u.sceneId)}`}
            >
              {u.sceneName}
            </Link>
          ) : (
            u.sceneName
          )}{' '}
          <span className="hint">
            in {u.campaignName} · {usageLabel(u)}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** What to remove before an image can be deleted. */
export function inUseAdvice(uses: AssetUse[]): string {
  const maps = uses.filter((u) => u.map).length;
  const tokens = uses.some((u) => u.tokens > 0);
  const what = [
    tokens ? 'the tokens showing it' : '',
    maps === 1 ? 'the scene using it as a map' : maps > 1 ? 'the scenes using it as a map' : '',
  ]
    .filter(Boolean)
    .join(' and ');
  return `It can’t be deleted while ${uses.length === 1 ? 'a scene uses' : 'scenes use'} it. Delete ${what} first.`;
}

function uploadError(err: unknown, lib: AssetLibrary): string {
  if (err instanceof ApiError) {
    switch (err.code) {
      case 'unsupported_image':
        return 'Only PNG, JPEG and WebP images can be uploaded.';
      case 'invalid_pdf':
        return 'Could not import the PDF page. Use a readable, unlocked PDF or export it as an image.';
      case 'pdf_image_too_large':
        return `The converted map exceeds ${formatBytes(lib.maxUploadBytes)}. Export a smaller image and try again.`;
      case 'invalid_image':
        return 'This file is damaged or isn’t really an image.';
      case 'image_too_large':
        return `Images can be at most ${String(lib.maxDimension)}×${String(lib.maxDimension)} pixels.`;
      case 'file_too_large':
        return `Files can be at most ${formatBytes(lib.maxUploadBytes)}.`;
      case 'quota_exceeded':
        return 'Your library is full. Delete some images to make room.';
      case 'invalid_folder':
        return 'That folder no longer exists. Choose another and try again.';
      case 'limit_reached':
        return `You can keep at most ${String(lib.usage.maxCount)} images.`;
      case 'rate_limited':
        return 'Too many uploads. Try again later.';
    }
  }
  return 'Upload failed. Check your connection and try again.';
}

/** The DM's image library: maps, tokens and images for any campaign. */
export function LibraryPage({ atTable = false }: { atTable?: boolean }) {
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [view, setView] = useState(defaultView);
  const filter = view.kind;
  const [uploadKind, setUploadKind] = useState<AssetKind>('map');
  // The folder uploads go into: a folder id, or '' for none.
  const [uploadFolder, setUploadFolder] = useState('');
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [dragging, setDragging] = useState(false);
  // Choosing several images to move into a folder together.
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const nextKey = useRef(0);
  const inputId = useId();
  const headingId = useId();
  const uploading = useRef(false);
  const chooserRef = useRef<HTMLInputElement>(null);
  // A multipage PDF waiting for the DM to choose its pages.
  const [picking, setPicking] = useState<{
    name: string;
    pdf: PdfMap;
    done: (choice: { pages: number[]; intoFolder: boolean } | null) => void;
  } | null>(null);

  const reload = () =>
    listAssets().then(
      (lib) => {
        setState({ status: 'ready', lib });
      },
      () => {
        setState({ status: 'error' });
      },
    );

  useEffect(() => {
    void reload();
  }, []);

  async function uploadFiles(files: File[]) {
    if (state.status !== 'ready' || uploading.current) return;
    uploading.current = true;
    try {
      for (const file of files) await uploadFile(file, state.lib);
      await reload();
    } finally {
      uploading.current = false;
    }
  }

  // A folder deleted since it was chosen no longer receives uploads.
  const folderFor = (lib: AssetLibrary) =>
    lib.folders.some((f) => f.id === uploadFolder) ? uploadFolder : null;

  // The folder for a multipage PDF's maps: the one already named after the
  // file, else a new one. If it cannot be made the maps go where uploads
  // normally do.
  async function pdfFolder(filename: string, lib: AssetLibrary): Promise<string | null> {
    const name = pdfFolderName(filename);
    const existing = lib.folders.find((f) => f.name.toLowerCase() === name.toLowerCase());
    if (existing) return existing.id;
    try {
      return (await createFolder(name)).id;
    } catch {
      return folderFor(lib);
    }
  }

  async function uploadFile(file: File, lib: AssetLibrary) {
    const key = nextKey.current++;
    let error: string | null = null;
    const pdf = file.type === pdfType || (file.type === '' && /\.pdf$/i.test(file.name));
    if (pdf && uploadKind !== 'map') {
      error = 'PDFs can only be uploaded as maps.';
    } else if (!pdf && !accepted.includes(imageType(file))) {
      error = 'Only PNG, JPEG and WebP images can be uploaded.';
    } else if (file.size > lib.maxUploadBytes) {
      error = `Files can be at most ${formatBytes(lib.maxUploadBytes)}.`;
    }
    if (error) {
      setUploads((u) => [...u, { key, name: file.name, status: 'failed', error }]);
      return;
    }
    setUploads((u) => [...u, { key, name: file.name, status: 'uploading' }]);
    const fail = (err: unknown, k: number) => {
      setUploads((u) =>
        u.map((x) => (x.key === k ? { ...x, status: 'failed', error: uploadError(err, lib) } : x)),
      );
    };
    if (!pdf) {
      try {
        await uploadAsset(file, uploadKind, undefined, folderFor(lib));
        setUploads((u) => u.filter((x) => x.key !== key));
      } catch (err) {
        fail(err, key);
      }
      return;
    }

    let doc: PdfMap;
    try {
      const { openPdfMap } = await import('./pdfMap.ts');
      doc = await openPdfMap(file, lib.maxDimension);
    } catch {
      fail(new ApiError(0, 'invalid_pdf', 'Could not import PDF'), key);
      return;
    }
    try {
      const choice =
        doc.pageCount === 1
          ? { pages: [1], intoFolder: false }
          : await new Promise<{ pages: number[]; intoFolder: boolean } | null>((done) => {
              setPicking({ name: file.name, pdf: doc, done });
            });
      setPicking(null);
      const pages = choice?.pages ?? null;
      const folderId = choice?.intoFolder ? await pdfFolder(file.name, lib) : folderFor(lib);
      setUploads((u) => u.filter((x) => x.key !== key));
      for (const page of pages ?? []) {
        const pageKey = nextKey.current++;
        const name = pages && pages.length > 1 ? `${file.name} (page ${String(page)})` : file.name;
        setUploads((u) => [...u, { key: pageKey, name, status: 'uploading' }]);
        try {
          let image: File;
          try {
            image = await doc.rasterize(page, doc.pageCount > 1);
          } catch {
            throw new ApiError(0, 'invalid_pdf', 'Could not import PDF');
          }
          if (image.size > lib.maxUploadBytes) {
            throw new ApiError(0, 'pdf_image_too_large', 'Converted map is too large');
          }
          await uploadAsset(image, uploadKind, undefined, folderId);
          setUploads((u) => u.filter((x) => x.key !== pageKey));
        } catch (err) {
          fail(err, pageKey);
        }
      }
    } finally {
      setPicking(null);
      await doc.close();
    }
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    void uploadFiles(Array.from(e.dataTransfer.files));
  };

  if (state.status === 'loading') return <p aria-busy="true">Loading your library…</p>;
  if (state.status === 'error') {
    return (
      <div className="stack-tight">
        <p role="alert" className="error">
          Could not load your library.
        </p>
        <button
          type="button"
          className="secondary"
          onClick={() => {
            setState({ status: 'loading' });
            void reload();
          }}
        >
          Try again
        </button>
      </div>
    );
  }
  const { lib } = state;
  // A folder that was deleted no longer narrows the view.
  const folderGone =
    view.folder !== 'all' &&
    view.folder !== 'none' &&
    !lib.folders.some((f) => f.id === view.folder);
  const activeView = folderGone ? { ...view, folder: 'all' } : view;
  const shown = viewAssets(lib.assets, activeView);
  const campaigns = campaignsUsing(lib.assets);

  return (
    <section aria-labelledby={headingId} className="stack">
      <div className="stack-tight">
        {atTable ? <h2 id={headingId}>Library</h2> : <h1 id={headingId}>Library</h1>}
        <p className="hint">
          Maps, tokens and images for any of your campaigns. {formatBytes(lib.usage.bytes)} of{' '}
          {formatBytes(lib.usage.quotaBytes)} used.
        </p>
      </div>

      <div
        className="dropzone"
        data-dragging={dragging}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => {
          setDragging(false);
        }}
        onDrop={onDrop}
      >
        <p>
          Drop {uploadKind === 'map' ? 'images or PDFs' : 'images'} here, or{' '}
          <label htmlFor={inputId} className="link-label">
            choose files
          </label>
          . PNG, JPEG or WebP, up to {formatBytes(lib.maxUploadBytes)} and {lib.maxDimension}×
          {lib.maxDimension} pixels. Location and camera details are removed.
          {uploadKind === 'map' && ' Each PDF page you choose is imported as its own map.'}
        </p>
        <input
          ref={chooserRef}
          id={inputId}
          className="visually-hidden"
          type="file"
          accept={(uploadKind === 'map' ? [...accepted, pdfType, '.pdf'] : accepted).join(',')}
          disabled={uploads.some((u) => u.status === 'uploading')}
          multiple
          aria-label="Upload images"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = '';
            void uploadFiles(files);
          }}
        />
        <label className="inline-select">
          Upload as
          <select
            value={uploadKind}
            onChange={(e) => {
              setUploadKind(e.target.value as AssetKind);
            }}
          >
            {assetKinds.map((k) => (
              <option key={k} value={k}>
                {kindPlural[k]}
              </option>
            ))}
          </select>
        </label>
        {lib.folders.length > 0 && (
          <label className="inline-select">
            Upload into
            <select
              value={folderFor(lib) ?? ''}
              onChange={(e) => {
                setUploadFolder(e.target.value);
              }}
            >
              <option value="">No folder</option>
              {lib.folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {picking && (
        <PdfPagePicker
          name={picking.name}
          pdf={picking.pdf}
          returnFocusTo={chooserRef}
          onChoose={(pages, intoFolder) => {
            picking.done({ pages, intoFolder });
          }}
          onCancel={() => {
            picking.done(null);
          }}
        />
      )}

      {uploads.length > 0 && (
        <ul className="upload-list" aria-label="Uploads">
          {uploads.map((u) => (
            <li key={u.key} data-status={u.status}>
              <span className="player-name">{u.name}</span>
              {u.status === 'uploading' ? (
                <span className="hint" role="status">
                  Uploading…
                </span>
              ) : (
                <>
                  <span role="alert" className="error">
                    {u.error}
                  </span>
                  <button
                    type="button"
                    className="ghost"
                    aria-label={`Dismiss ${u.name}`}
                    onClick={() => {
                      setUploads((all) => all.filter((x) => x.key !== u.key));
                    }}
                  >
                    Dismiss
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      <div className="filter-row" role="group" aria-label="Show">
        {(['all', ...assetKinds] as const).map((k) => (
          <button
            key={k}
            type="button"
            className="chip-button"
            aria-pressed={filter === k}
            onClick={() => {
              setView((v) => ({ ...v, kind: k }));
              // Uploads follow the tab being viewed; "Upload as" can still be changed.
              if (k !== 'all') setUploadKind(k);
            }}
          >
            {k === 'all' ? 'All' : kindPlural[k]}
          </button>
        ))}
      </div>

      <div className="library-tools">
        <label className="inline-select">
          Folder
          <select
            value={activeView.folder}
            onChange={(e) => {
              setView((v) => ({ ...v, folder: e.target.value }));
              // Uploads follow the folder being viewed; "Upload into" can still be changed.
              setUploadFolder(
                e.target.value === 'all' || e.target.value === 'none' ? '' : e.target.value,
              );
            }}
          >
            <option value="all">All folders</option>
            <option value="none">No folder</option>
            {lib.folders.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name} ({f.count})
              </option>
            ))}
          </select>
        </label>
        <label className="inline-select">
          Search
          <input
            type="search"
            value={view.query}
            placeholder="Name"
            onChange={(e) => {
              setView((v) => ({ ...v, query: e.target.value }));
            }}
          />
        </label>
        <label className="inline-select">
          Used in
          <select
            value={view.usage}
            onChange={(e) => {
              setView((v) => ({ ...v, usage: e.target.value }));
            }}
          >
            <option value="any">Anywhere</option>
            <option value="unused">Nothing (unused)</option>
            {campaigns.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label className="inline-select">
          Sort
          <select
            value={view.sort}
            onChange={(e) => {
              setView((v) => ({ ...v, sort: e.target.value as LibrarySort }));
            }}
          >
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
            <option value="name">Name</option>
            <option value="most-used">Most used</option>
          </select>
        </label>
      </div>

      <details className="folder-manager">
        <summary>Manage folders</summary>
        <FolderManager folders={lib.folders} onChanged={() => void reload()} />
      </details>

      {isNarrowed(activeView) && (
        <p className="hint" role="status">
          {shown.length} of {lib.assets.length} shown.{' '}
          <button
            type="button"
            className="ghost"
            onClick={() => {
              setView((v) => ({ ...v, query: '', usage: 'any', folder: 'all' }));
            }}
          >
            Clear search and filters
          </button>
        </p>
      )}

      {lib.assets.length > 0 && (
        <div className="library-tools">
          <button
            type="button"
            className="secondary"
            aria-pressed={selecting}
            onClick={() => {
              setSelecting(!selecting);
              setSelected(new Set());
            }}
          >
            {selecting ? 'Done selecting' : 'Select images'}
          </button>
          {selecting && (
            <MoveBar
              folders={lib.folders}
              assets={lib.assets}
              shown={shown}
              selected={selected}
              onSelect={setSelected}
              onMoved={() => {
                setSelected(new Set());
                void reload();
              }}
            />
          )}
        </div>
      )}

      {shown.length === 0 ? (
        <p className="hint">
          {lib.assets.length === 0
            ? 'No images yet. Upload your first map above.'
            : isNarrowed(activeView)
              ? 'Nothing matches.'
              : 'None here.'}
        </p>
      ) : (
        <ul className="asset-grid" aria-label="Images">
          {shown.map((a) => (
            <AssetCard
              key={a.id}
              asset={a}
              folders={lib.folders}
              selecting={selecting}
              selected={selected.has(a.id)}
              onToggle={() => {
                setSelected((s) => {
                  const next = new Set(s);
                  if (!next.delete(a.id)) next.add(a.id);
                  return next;
                });
              }}
              linkScenes={!atTable}
              onChanged={() => void reload()}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

/** Moves the chosen images into a folder, or out of any folder, in one go. */
function MoveBar({
  folders,
  assets,
  shown,
  selected,
  onSelect,
  onMoved,
}: {
  folders: Folder[];
  assets: Asset[];
  shown: Asset[];
  selected: ReadonlySet<string>;
  onSelect: (ids: ReadonlySet<string>) => void;
  onMoved: () => void;
}) {
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chosen = assets.filter((a) => selected.has(a.id));

  async function move() {
    setBusy(true);
    setError(null);
    let failed = 0;
    for (const a of chosen) {
      try {
        await updateAsset(a.id, a.kind, a.name, target === '' ? null : target);
      } catch {
        failed++;
      }
    }
    setBusy(false);
    if (failed > 0) {
      setError(`Could not move ${String(failed)} of ${String(chosen.length)}. Try again.`);
    }
    onMoved();
  }

  return (
    <>
      <span role="status">{chosen.length} selected</span>
      <button
        type="button"
        className="ghost"
        onClick={() => {
          onSelect(new Set(shown.map((a) => a.id)));
        }}
      >
        Select all shown
      </button>
      <label className="inline-select">
        Move to
        <select
          value={target}
          onChange={(e) => {
            setTarget(e.target.value);
          }}
        >
          <option value="">No folder</option>
          {folders.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
      </label>
      <button type="button" disabled={busy || chosen.length === 0} onClick={() => void move()}>
        {busy ? 'Moving…' : 'Move'}
      </button>
      {error && (
        <span role="alert" className="error">
          {error}
        </span>
      )}
    </>
  );
}

function AssetCard({
  asset,
  folders,
  selecting,
  selected,
  onToggle,
  onChanged,
  linkScenes,
}: {
  asset: Asset;
  folders: Folder[];
  selecting: boolean;
  selected: boolean;
  onToggle: () => void;
  onChanged: () => void;
  linkScenes: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(asset.name);
  const [kind, setKind] = useState<AssetKind>(asset.kind);
  const [folderId, setFolderId] = useState(asset.folderId ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleteError, setDeleteError] = useState('Could not delete. Try again.');
  const menuRef = useRef<HTMLButtonElement>(null);
  const folderName = folders.find((f) => f.id === asset.folderId)?.name;

  async function save(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      // Only send the folder when it changed, so a folder deleted since the
      // page loaded cannot fail an unrelated rename.
      await updateAsset(
        asset.id,
        kind,
        name,
        folderId === (asset.folderId ?? '') ? undefined : folderId === '' ? null : folderId,
      );
      setEditing(false);
      onChanged();
    } catch (err) {
      setError(
        err instanceof ApiError && err.code === 'invalid_name'
          ? `Enter a name of 1–${String(maxAssetNameChars)} characters.`
          : err instanceof ApiError && err.code === 'invalid_folder'
            ? 'That folder no longer exists. Reload the page and try again.'
            : 'Could not save. Try again.',
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <li className="asset-card" aria-label={asset.name} data-selected={selected || undefined}>
      {selecting && (
        <label className="checkbox-label">
          <input type="checkbox" checked={selected} onChange={onToggle} />
          <span className="visually-hidden">Select {asset.name}</span>
          <span aria-hidden="true">Select</span>
        </label>
      )}
      <div className="asset-thumb" data-kind={asset.kind}>
        <img src={assetFileURL(asset.id)} alt="" loading="lazy" decoding="async" />
      </div>
      {editing ? (
        <form className="stack-tight" onSubmit={(e) => void save(e)} noValidate>
          <label>
            Name
            <input
              autoFocus
              maxLength={maxAssetNameChars}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          </label>
          <label>
            Kind
            <select
              value={kind}
              onChange={(e) => {
                setKind(e.target.value as AssetKind);
              }}
            >
              {assetKinds.map((k) => (
                <option key={k} value={k}>
                  {kindLabel[k]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Folder
            <select
              value={folderId}
              onChange={(e) => {
                setFolderId(e.target.value);
              }}
            >
              <option value="">No folder</option>
              {folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </label>
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <div className="button-row start">
            <button type="submit" disabled={saving || name.trim() === ''}>
              {saving ? 'Saving…' : 'Save'}
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setEditing(false);
                setName(asset.name);
                setKind(asset.kind);
                setFolderId(asset.folderId ?? '');
                setError(null);
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <div className="asset-meta">
          <div className="stack-tight">
            <span className="asset-name">{asset.name}</span>
            <span className="hint">
              {kindLabel[asset.kind]} · {asset.width}×{asset.height} · {formatBytes(asset.bytes)}
            </span>
            {folderName && <span className="hint">In folder “{folderName}”</span>}
            {asset.uses.length === 0 ? (
              <span className="hint">Not in any scene</span>
            ) : (
              <details className="asset-uses">
                <summary>Used in {scenesLabel(asset.uses.length)}</summary>
                <UseList uses={asset.uses} linkScenes={linkScenes} />
              </details>
            )}
          </div>
          <Popover
            label={`Options for ${asset.name}`}
            buttonClassName="ghost icon-button"
            buttonRef={menuRef}
            buttonContent={<MoreIcon />}
          >
            {(close) => (
              <ul className="menu">
                <li>
                  <button
                    type="button"
                    className="menu-item"
                    onClick={() => {
                      close();
                      setEditing(true);
                    }}
                  >
                    Edit
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    className="menu-item danger-text"
                    onClick={() => {
                      close();
                      setConfirmingDelete(true);
                    }}
                  >
                    Delete
                  </button>
                </li>
              </ul>
            )}
          </Popover>
        </div>
      )}
      {confirmingDelete && asset.uses.length > 0 && (
        <ConfirmDialog
          title={`“${asset.name}” is in use`}
          cancelLabel="Close"
          returnFocusTo={menuRef}
          onClose={() => {
            setConfirmingDelete(false);
          }}
        >
          <p>{inUseAdvice(asset.uses)}</p>
          <UseList uses={asset.uses} linkScenes={linkScenes} />
        </ConfirmDialog>
      )}
      {confirmingDelete && asset.uses.length === 0 && (
        <ConfirmDialog
          title={`Delete “${asset.name}”?`}
          confirmLabel="Delete image"
          busyLabel="Deleting…"
          errorMessage={deleteError}
          danger
          returnFocusTo={menuRef}
          onClose={() => {
            setConfirmingDelete(false);
          }}
          onConfirm={async () => {
            try {
              await deleteAsset(asset.id);
            } catch (err) {
              if (err instanceof ApiError && err.code === 'asset_in_use') {
                // A scene started using it meanwhile: reloading lists it.
                setDeleteError('A scene now uses this image.');
                onChanged();
                throw err;
              }
              setDeleteError('Could not delete. Try again.');
              if (!(err instanceof ApiError && err.status === 404)) throw err;
            }
            setConfirmingDelete(false);
            onChanged();
          }}
        >
          <p>This permanently deletes the image. It can’t be undone.</p>
        </ConfirmDialog>
      )}
    </li>
  );
}
