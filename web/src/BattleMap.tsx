import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { Link } from 'react-router';
import {
  ApiError,
  campaignAssetFileURL,
  createScene,
  deleteScene,
  listAssets,
  listScenes,
  maxSceneNameChars,
  renameScene,
  type Asset,
  type Folder,
  type Scene,
} from './api.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { FormDialog } from './FormDialog.tsx';
import { CloseIcon, MoreIcon } from './icons.tsx';
import type { LiveCommand, LiveCommandParams, SharedScene } from './live.ts';
import { MapView } from './MapView.tsx';
import { Popover } from './Popover.tsx';
import { TokenLayer } from './Tokens.tsx';
import { DMSceneMap } from './TokenTools.tsx';

/**
 * The battle map panel: a large card over the call (D38). It is not modal:
 * the call controls stay usable and audio is unaffected. Escape closes it.
 * Presented images use it too.
 */
export function MapPanel({
  title,
  hideTitle = false,
  closeLabel = 'Close map',
  controls,
  onClose,
  children,
}: {
  title: string;
  /** Names the close button, e.g. "Close image". */
  closeLabel?: string;
  /** Keeps the title for screen readers only, e.g. when a scene picker shows it. */
  hideTitle?: boolean;
  controls?: ReactNode;
  onClose: () => void;
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <section
      className="map-panel"
      aria-labelledby={titleId}
      onKeyDown={(e: KeyboardEvent) => {
        // Dialogs inside the panel handle their own Escape.
        if (
          e.key === 'Escape' &&
          !(e.target as HTMLElement).closest('[role="dialog"], [role="alertdialog"]')
        ) {
          onClose();
        }
      }}
    >
      <header className="map-panel-bar">
        <h2 id={titleId} className={hideTitle ? 'visually-hidden' : 'map-panel-title'}>
          {title}
        </h2>
        {controls && <div className="map-panel-controls">{controls}</div>}
        <button
          type="button"
          className="ghost icon-button"
          aria-label={closeLabel}
          title={`${closeLabel} (Esc)`}
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </header>
      <div className="map-panel-body">{children}</div>
    </section>
  );
}

/** What a player sees: the scene the DM shares, whose tokens anyone may move. */
export function SharedMapPanel({
  campaignId,
  scene,
  onMove,
  onClose,
}: {
  campaignId: string;
  scene: SharedScene;
  onMove: (id: string, x: number, y: number) => Promise<void>;
  onClose: () => void;
}) {
  return (
    <MapPanel title={scene.name} onClose={onClose}>
      <MapView
        src={campaignAssetFileURL(campaignId, scene.map.assetId)}
        width={scene.map.width}
        height={scene.map.height}
        label={`Battle map: ${scene.name}`}
        visibleArea={scene.visibility}
      >
        {(scale) => (
          <TokenLayer
            campaignId={campaignId}
            tokens={scene.tokens}
            mapWidth={scene.map.width}
            mapHeight={scene.map.height}
            bounds={scene.visibility}
            scale={scale}
            onMove={onMove}
          />
        )}
      </MapView>
    </MapPanel>
  );
}

type ScenesState =
  { status: 'loading' } | { status: 'error' } | { status: 'ready'; scenes: Scene[] };

/**
 * The DM's battle map: choose or create a scene, look at it privately, and
 * show it to the players. Used at the table and on the scene preparation page.
 */
export function DMMapPanel({
  campaignId,
  shared,
  live,
  run,
  move,
  onClose,
  initialSceneId = null,
  closeLabel,
}: {
  campaignId: string;
  /** The scene shown to players, from the live state. */
  shared: SharedScene | null;
  live: boolean;
  run: (cmd: LiveCommand, params?: LiveCommandParams) => Promise<void>;
  /** Moves a token of the shared scene over the live connection. */
  move: (id: string, x: number, y: number) => Promise<void>;
  onClose: () => void;
  /** The scene to open first; otherwise the shared one. */
  initialSceneId?: string | null;
  closeLabel?: string;
}) {
  const [state, setState] = useState<ScenesState>({ status: 'loading' });
  const [viewingId, setViewingId] = useState<string | null>(initialSceneId ?? shared?.id ?? null);
  const [dialog, setDialog] = useState<'create' | 'rename' | 'delete' | null>(null);
  const [busy, setBusy] = useState(false);
  const menuRef = useRef<HTMLButtonElement>(null);
  const newRef = useRef<HTMLButtonElement>(null);
  const selectId = useId();

  const reload = () =>
    listScenes(campaignId).then(
      (scenes) => {
        setState({ status: 'ready', scenes });
      },
      () => {
        setState({ status: 'error' });
      },
    );

  useEffect(() => {
    void reload();
    // reload only depends on campaignId.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campaignId]);

  const scenes = state.status === 'ready' ? state.scenes : [];
  // The live state carries the latest name of the shared scene.
  const withShared = scenes.map((s) => (s.id === shared?.id ? shared : s));
  const viewing =
    withShared.find((s) => s.id === viewingId) ??
    withShared.find((s) => s.id === shared?.id) ??
    withShared[0] ??
    null;
  const isShared = viewing !== null && shared?.id === viewing.id;

  async function command(cmd: LiveCommand, params?: LiveCommandParams) {
    setBusy(true);
    try {
      await run(cmd, params);
    } catch {
      // useDMLiveSession shows the error.
    } finally {
      setBusy(false);
    }
  }

  const controls = viewing && (
    <>
      <label htmlFor={selectId} className="visually-hidden">
        Scene
      </label>
      <select
        id={selectId}
        className="scene-select"
        value={viewing.id}
        onChange={(e) => {
          setViewingId(e.target.value);
        }}
      >
        {withShared.map((s) => (
          <option key={s.id} value={s.id}>
            {s.id === shared?.id ? `${s.name} (shown)` : s.name}
          </option>
        ))}
      </select>
      <button
        ref={newRef}
        type="button"
        className="secondary"
        onClick={() => {
          setDialog('create');
        }}
      >
        New scene
      </button>
      {isShared ? (
        <>
          <span className="shared-badge" role="status">
            {live ? 'Shown to players' : 'Shown when the session starts'}
          </span>
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => void command('stopSharing')}
          >
            Stop showing
          </button>
        </>
      ) : (
        <button
          type="button"
          className="primary"
          disabled={busy}
          onClick={() => void command('shareScene', { sceneId: viewing.id })}
        >
          Show to players
        </button>
      )}
      <Popover
        label={`Options for ${viewing.name}`}
        buttonClassName="ghost icon-button"
        buttonRef={menuRef}
        buttonContent={<MoreIcon />}
        align="end"
      >
        {(close) => (
          <ul className="menu">
            <li>
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  close();
                  setDialog('rename');
                }}
              >
                Rename scene
              </button>
            </li>
            <li>
              <button
                type="button"
                className="menu-item danger-text"
                onClick={() => {
                  close();
                  setDialog('delete');
                }}
              >
                Delete scene
              </button>
            </li>
          </ul>
        )}
      </Popover>
    </>
  );

  let body: ReactNode;
  if (state.status === 'loading') {
    body = (
      <p className="map-empty" aria-busy="true">
        Loading scenes…
      </p>
    );
  } else if (state.status === 'error') {
    body = (
      <p role="alert" className="error map-empty">
        Couldn’t load your scenes. Close the map and try again.
      </p>
    );
  } else if (!viewing) {
    body = (
      <div className="map-empty stack">
        <h3>No scenes yet</h3>
        <p className="hint">A scene is a battle map made from an image in your library.</p>
        <div>
          <button
            ref={newRef}
            type="button"
            className="primary"
            onClick={() => {
              setDialog('create');
            }}
          >
            New scene
          </button>
        </div>
      </div>
    );
  } else {
    body = (
      <DMSceneMap
        key={viewing.id}
        campaignId={campaignId}
        scene={viewing}
        liveTokens={isShared ? shared.tokens : null}
        move={move}
        onSceneChange={(changed) => {
          setState((st) =>
            st.status === 'ready'
              ? { ...st, scenes: st.scenes.map((s) => (s.id === changed.id ? changed : s)) }
              : st,
          );
        }}
      />
    );
  }

  return (
    <MapPanel
      title={viewing ? viewing.name : 'Battle map'}
      hideTitle={viewing !== null}
      controls={controls}
      onClose={onClose}
      {...(closeLabel ? { closeLabel } : {})}
    >
      {body}
      {dialog === 'create' && (
        <NewSceneDialog
          campaignId={campaignId}
          returnFocusTo={newRef}
          onClose={() => {
            setDialog(null);
          }}
          onCreated={(scene) => {
            setDialog(null);
            setViewingId(scene.id);
            void reload();
          }}
        />
      )}
      {dialog === 'rename' && viewing && (
        <RenameSceneDialog
          campaignId={campaignId}
          scene={viewing}
          returnFocusTo={menuRef}
          onClose={() => {
            setDialog(null);
          }}
          onRenamed={() => {
            setDialog(null);
            void reload();
          }}
        />
      )}
      {dialog === 'delete' && viewing && (
        <ConfirmDialog
          title={`Delete “${viewing.name}”?`}
          confirmLabel="Delete scene"
          busyLabel="Deleting…"
          errorMessage="Could not delete. Try again."
          danger
          returnFocusTo={menuRef}
          onClose={() => {
            setDialog(null);
          }}
          onConfirm={async () => {
            try {
              await deleteScene(campaignId, viewing.id);
            } catch (err) {
              if (!(err instanceof ApiError && err.status === 404)) throw err;
            }
            setDialog(null);
            setViewingId(null);
            await reload();
          }}
        >
          <p>{isShared ? 'Players stop seeing it. ' : ''}The map image stays in your library.</p>
        </ConfirmDialog>
      )}
    </MapPanel>
  );
}

function sceneError(err: unknown): string {
  if (err instanceof ApiError) {
    switch (err.code) {
      case 'invalid_name':
        return `Enter a name of 1–${String(maxSceneNameChars)} characters.`;
      case 'invalid_asset':
        return 'That image is no longer in your library.';
      case 'limit_reached':
        return 'This campaign has the most scenes allowed. Delete one first.';
    }
  }
  return 'That didn’t work. Try again.';
}

export function NewSceneDialog({
  campaignId,
  returnFocusTo,
  onClose,
  onCreated,
}: {
  campaignId: string;
  returnFocusTo: RefObject<HTMLElement | null>;
  onClose: () => void;
  onCreated: (scene: Scene) => void;
}) {
  const [images, setImages] = useState<Asset[] | null | 'error'>(null);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [folder, setFolder] = useState('all');
  const [showAll, setShowAll] = useState(false);
  const [picked, setPicked] = useState<Asset | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const firstRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    listAssets().then(
      (lib) => {
        setFolders(lib.folders);
        setImages(lib.assets);
      },
      () => {
        setImages('error');
      },
    );
  }, []);

  const inFolder = (a: Asset) =>
    folder === 'all' || (folder === 'none' ? a.folderId === null : a.folderId === folder);
  const maps = Array.isArray(images) ? images.filter((a) => a.kind === 'map') : [];
  // With no maps at all, every image is offered.
  const choices = (
    Array.isArray(images) ? (showAll || maps.length === 0 ? images : maps) : []
  ).filter(inFolder);

  useEffect(() => {
    if (Array.isArray(images)) firstRef.current?.focus();
  }, [images]);

  async function submit() {
    if (!picked) return;
    setBusy(true);
    setError(null);
    try {
      onCreated(await createScene(campaignId, picked.id, name));
    } catch (err) {
      setError(sceneError(err));
      setBusy(false);
    }
  }

  return (
    <FormDialog
      title="New scene"
      submitLabel="Create scene"
      busyLabel="Creating…"
      busy={busy}
      canSubmit={picked !== null && name.trim() !== ''}
      error={error}
      onSubmit={() => void submit()}
      onCancel={onClose}
      returnFocusTo={returnFocusTo}
    >
      {images === null && <p aria-busy="true">Loading your library…</p>}
      {images === 'error' && (
        <p role="alert" className="error">
          Couldn’t load your library.
        </p>
      )}
      {Array.isArray(images) && images.length === 0 && (
        <p>
          Your library is empty. <Link to="/library">Upload a map</Link> first.
        </p>
      )}
      {Array.isArray(images) && images.length > 0 && (
        <>
          <div className="stack-tight">
            <div className="choose-row">
              <span id="choose-map-label">Choose a map</span>
              {maps.length < images.length && (
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={showAll || maps.length === 0}
                    disabled={maps.length === 0}
                    onChange={(e) => {
                      setShowAll(e.target.checked);
                    }}
                  />
                  Show all images
                </label>
              )}
            </div>
            {folders.length > 0 && (
              <label className="inline-select">
                Folder
                <select
                  value={folder}
                  onChange={(e) => {
                    setFolder(e.target.value);
                  }}
                >
                  <option value="all">All folders</option>
                  <option value="none">No folder</option>
                  {folders.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {choices.length === 0 && <p className="hint">Nothing here. Try another folder.</p>}
            <ul className="pick-grid" aria-labelledby="choose-map-label">
              {choices.map((a, i) => (
                <li key={a.id}>
                  <button
                    ref={i === 0 ? firstRef : undefined}
                    type="button"
                    className="pick"
                    aria-pressed={picked?.id === a.id}
                    onClick={() => {
                      setPicked(a);
                      if (name.trim() === '' || name === picked?.name) setName(a.name);
                    }}
                  >
                    <img src={campaignAssetFileURL(campaignId, a.id)} alt="" loading="lazy" />
                    <span>{a.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
          <label>
            Scene name
            <input
              maxLength={maxSceneNameChars}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          </label>
        </>
      )}
    </FormDialog>
  );
}

function RenameSceneDialog({
  campaignId,
  scene,
  returnFocusTo,
  onClose,
  onRenamed,
}: {
  campaignId: string;
  scene: Scene;
  returnFocusTo: RefObject<HTMLElement | null>;
  onClose: () => void;
  onRenamed: () => void;
}) {
  const [name, setName] = useState(scene.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await renameScene(campaignId, scene.id, name);
      onRenamed();
    } catch (err) {
      setError(sceneError(err));
      setBusy(false);
    }
  }

  return (
    <FormDialog
      title="Rename scene"
      submitLabel="Save"
      busyLabel="Saving…"
      busy={busy}
      canSubmit={name.trim() !== ''}
      error={error}
      onSubmit={() => void submit()}
      onCancel={onClose}
      returnFocusTo={returnFocusTo}
    >
      <label>
        Scene name
        <input
          autoFocus
          maxLength={maxSceneNameChars}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
          }}
        />
      </label>
    </FormDialog>
  );
}
