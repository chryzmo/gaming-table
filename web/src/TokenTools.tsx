import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  ApiError,
  campaignAssetFileURL,
  createToken,
  deleteToken,
  listAssets,
  listTokens,
  maxTokenLabelChars,
  minTokenSize,
  setSceneVisibility,
  tokenArts,
  tokenColors,
  updateToken,
  type Asset,
  type Rect,
  type Scene,
  type Token,
  type TokenArt,
  type TokenChange,
  type TokenColor,
} from './api.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { FormDialog } from './FormDialog.tsx';
import { MapView, type MapViewHandle } from './MapView.tsx';
import { TokenArtImage, TokenLayer } from './Tokens.tsx';
import { VisibilityFrame } from './VisibilityFrame.tsx';
import { initialRect } from './visibility.ts';

const colorNames: Record<TokenColor, string> = {
  red: 'Red',
  orange: 'Orange',
  yellow: 'Yellow',
  green: 'Green',
  teal: 'Teal',
  blue: 'Blue',
  purple: 'Purple',
  gray: 'Gray',
};

/** Token sizes as a share of the map's shorter side (there is no grid). */
const sizes = [
  { label: 'Small', share: 0.03 },
  { label: 'Medium', share: 0.05 },
  { label: 'Large', share: 0.08 },
  { label: 'Huge', share: 0.12 },
] as const;

export function sizeFor(share: number, width: number, height: number): number {
  return Math.min(Math.max(width, height), Math.max(minTokenSize, Math.min(width, height) * share));
}

function tokenError(err: unknown): string {
  if (err instanceof ApiError) {
    switch (err.code) {
      case 'invalid_label':
        return `Enter a name of 1–${String(maxTokenLabelChars)} characters.`;
      case 'invalid_asset':
        return 'That image is no longer in your library.';
      case 'limit_reached':
        return 'This scene has the most tokens allowed. Remove one first.';
      case 'invalid_visibility':
        return 'The visible area must be on the map.';
    }
  }
  return 'That didn’t work. Try again.';
}

/**
 * The DM's view of one scene with its tokens. For the shared scene the
 * tokens come from the live state and moves go over the live connection;
 * for other scenes they are read and written over REST. Edits always use
 * REST; the server updates everyone when the scene is shared. The DM also
 * sets the scene's visible area here (D45).
 */
export function DMSceneMap({
  campaignId,
  scene,
  liveTokens,
  move,
  onSceneChange,
}: {
  campaignId: string;
  scene: Scene;
  /** The shared scene's tokens, or null when this scene is not shared. */
  liveTokens: Token[] | null;
  move: (id: string, x: number, y: number) => Promise<void>;
  /** Called with the scene as the server returns it after a change. */
  onSceneChange: (s: Scene) => void;
}) {
  const [stored, setStored] = useState<{ sceneId: string; tokens: Token[] } | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'add' | 'edit' | 'remove' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const viewRef = useRef<MapViewHandle>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const editRef = useRef<HTMLButtonElement>(null);
  const areaMoveRef = useRef<HTMLButtonElement>(null);
  const areaButtonRef = useRef<HTMLButtonElement>(null);
  const [editingArea, setEditingArea] = useState(false);
  const shared = liveTokens !== null;
  const area = scene.visibility;
  if (editingArea && !area) setEditingArea(false);

  useEffect(() => {
    if (editingArea) areaMoveRef.current?.focus();
  }, [editingArea]);

  const reload = () =>
    listTokens(campaignId, scene.id).then(
      (tokens) => {
        setStored({ sceneId: scene.id, tokens });
      },
      () => {
        setError('Couldn’t load the tokens.');
      },
    );

  useEffect(() => {
    if (!shared) void reload();
    // reload depends only on the scene.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campaignId, scene.id, shared]);

  const tokens = liveTokens ?? (stored?.sceneId === scene.id ? stored.tokens : []);
  const selected = tokens.find((t) => t.id === selectedId) ?? null;
  const { width, height } = scene.map;

  /** Applies an edit; refreshes unshared scenes (shared ones update live). */
  async function change(id: string, c: TokenChange) {
    setError(null);
    try {
      await updateToken(campaignId, scene.id, id, c);
      if (!shared) await reload();
    } catch (err) {
      setError(tokenError(err));
      throw err;
    }
  }

  const onMove = shared
    ? move
    : (id: string, x: number, y: number) => change(id, { x, y }).catch(() => undefined);

  /** Sets or clears the visible area; the server updates players. */
  async function setArea(r: Rect | null) {
    setError(null);
    try {
      onSceneChange(await setSceneVisibility(campaignId, scene.id, r));
    } catch (err) {
      setError(tokenError(err));
      throw err;
    }
  }

  const stopEditingArea = () => {
    setEditingArea(false);
    areaButtonRef.current?.focus();
  };

  const resize = (factor: number) => {
    if (!selected) return;
    const size = Math.min(Math.max(width, height), Math.max(minTokenSize, selected.size * factor));
    void change(selected.id, { size }).catch(() => undefined);
  };

  return (
    <div className="map-with-tools">
      <MapView
        src={campaignAssetFileURL(campaignId, scene.map.assetId)}
        width={width}
        height={height}
        label={`Battle map: ${scene.name}`}
        viewRef={viewRef}
        onBackgroundClick={() => {
          setSelectedId(null);
        }}
      >
        {(scale) => (
          <>
            <TokenLayer
              campaignId={campaignId}
              tokens={tokens}
              mapWidth={width}
              mapHeight={height}
              scale={scale}
              onMove={onMove}
              selectedId={selectedId}
              onSelect={setSelectedId}
            />
            {area && (
              <VisibilityFrame
                area={area}
                mapWidth={width}
                mapHeight={height}
                scale={scale}
                editing={editingArea}
                onChange={setArea}
                onDone={stopEditingArea}
                onActivate={() => {
                  setSelectedId(null);
                  setEditingArea(true);
                }}
                moveRef={areaMoveRef}
              />
            )}
          </>
        )}
      </MapView>
      <div className="map-tools" role="toolbar" aria-label="Map tools">
        {selected ? (
          <>
            <span className="map-tools-name">{selected.label}</span>
            <button
              ref={editRef}
              type="button"
              className="secondary"
              onClick={() => {
                setDialog('edit');
              }}
            >
              Edit
            </button>
            <button
              type="button"
              className="secondary"
              aria-label={`Make ${selected.label} smaller`}
              onClick={() => {
                resize(0.8);
              }}
            >
              Smaller
            </button>
            <button
              type="button"
              className="secondary"
              aria-label={`Make ${selected.label} larger`}
              onClick={() => {
                resize(1.25);
              }}
            >
              Larger
            </button>
            <button
              type="button"
              className="secondary"
              aria-pressed={selected.hidden}
              onClick={() => {
                void change(selected.id, { hidden: !selected.hidden }).catch(() => undefined);
              }}
            >
              {selected.hidden ? 'Reveal to players' : 'Hide from players'}
            </button>
            <button
              type="button"
              className="danger-outline"
              onClick={() => {
                setDialog('remove');
              }}
            >
              Remove
            </button>
            <button
              type="button"
              className="ghost"
              onClick={() => {
                setSelectedId(null);
              }}
            >
              Done
            </button>
          </>
        ) : (
          <>
            <button
              ref={addRef}
              type="button"
              className="secondary"
              onClick={() => {
                setDialog('add');
              }}
            >
              Add token
            </button>
            {area ? (
              <>
                <button
                  ref={areaButtonRef}
                  type="button"
                  className="secondary"
                  aria-pressed={editingArea}
                  onClick={() => {
                    if (editingArea) stopEditingArea();
                    else setEditingArea(true);
                  }}
                >
                  Adjust visible area
                </button>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    void setArea(null).catch(() => undefined);
                  }}
                >
                  Reveal whole map
                </button>
              </>
            ) : (
              <button
                ref={areaButtonRef}
                type="button"
                className="secondary"
                onClick={() => {
                  const region = viewRef.current?.onScreen() ?? { x: 0, y: 0, width, height };
                  setArea(initialRect(region, scene.map)).then(
                    () => {
                      setEditingArea(true);
                    },
                    () => undefined,
                  );
                }}
              >
                Limit what players see
              </button>
            )}
            <span className="hint">
              {editingArea
                ? 'Drag the area or its corners, or use the arrow keys. Players see only the bright part.'
                : area
                  ? 'Players see only the bright part of the map.'
                  : tokens.length > 0
                    ? 'Select a token to edit, hide or remove it.'
                    : null}
            </span>
          </>
        )}
        {error && (
          <span role="alert" className="error">
            {error}
          </span>
        )}
      </div>
      {dialog === 'add' && (
        <AddTokenDialog
          returnFocusTo={addRef}
          onClose={() => {
            setDialog(null);
          }}
          onAdd={async ({ share, ...t }) => {
            const at = viewRef.current?.centre() ?? { x: width / 2, y: height / 2 };
            const created = await createToken(campaignId, scene.id, {
              ...t,
              size: sizeFor(share, width, height),
              x: at.x,
              y: at.y,
            });
            if (!shared) await reload();
            setDialog(null);
            setSelectedId(created.id);
          }}
        />
      )}
      {dialog === 'edit' && selected && (
        <EditTokenDialog
          token={selected}
          returnFocusTo={editRef}
          onClose={() => {
            setDialog(null);
          }}
          onSave={async (c) => {
            await change(selected.id, c);
            setDialog(null);
          }}
        />
      )}
      {dialog === 'remove' && selected && (
        <ConfirmDialog
          title={`Remove “${selected.label}”?`}
          confirmLabel="Remove token"
          busyLabel="Removing…"
          danger
          returnFocusTo={editRef}
          onClose={() => {
            setDialog(null);
          }}
          onConfirm={async () => {
            try {
              await deleteToken(campaignId, scene.id, selected.id);
            } catch (err) {
              if (!(err instanceof ApiError && err.status === 404)) throw err;
            }
            if (!shared) await reload();
            setDialog(null);
            setSelectedId(null);
          }}
        >
          <p>It’s removed from the scene. Its image stays in your library.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}

function ColorChoice({
  value,
  onChange,
}: {
  value: TokenColor;
  onChange: (c: TokenColor) => void;
}) {
  return (
    <fieldset className="color-choice">
      <legend>Colour</legend>
      {tokenColors.map((c) => (
        <label key={c} className="swatch" data-color={c} title={colorNames[c]}>
          <input
            type="radio"
            name="token-color"
            value={c}
            checked={value === c}
            onChange={() => {
              onChange(c);
            }}
          />
          <span className="visually-hidden">{colorNames[c]}</span>
        </label>
      ))}
    </fieldset>
  );
}

interface NewTokenChoice {
  label: string;
  color: TokenColor;
  assetId?: string;
  art?: TokenArt;
  hidden: boolean;
  share: number;
}

function AddTokenDialog({
  returnFocusTo,
  onClose,
  onAdd,
}: {
  returnFocusTo: RefObject<HTMLElement | null>;
  onClose: () => void;
  onAdd: (t: NewTokenChoice) => Promise<void>;
}) {
  const [label, setLabel] = useState('');
  const [color, setColor] = useState<TokenColor>('red');
  const [share, setShare] = useState<number>(sizes[1].share);
  const [hidden, setHidden] = useState(false);
  const [images, setImages] = useState<Asset[] | null>(null);
  // The picture: starter art or a library image, or neither (initials).
  const [picture, setPicture] = useState<
    { art: TokenArt; name: string } | { asset: Asset; name: string } | null
  >(null);

  function pick(next: NonNullable<typeof picture>, same: boolean) {
    setPicture(same ? null : next);
    // Name the token after the picture unless the DM typed a name.
    if (label.trim() === '' || label === picture?.name) setLabel(same ? '' : next.name);
  }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listAssets().then(
      (lib) => {
        // Token images first.
        setImages([
          ...lib.assets.filter((a) => a.kind === 'token'),
          ...lib.assets.filter((a) => a.kind !== 'token'),
        ]);
      },
      () => {
        setImages([]);
      },
    );
  }, []);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await onAdd({
        label,
        color,
        hidden,
        share,
        ...(picture && 'asset' in picture ? { assetId: picture.asset.id } : {}),
        ...(picture && 'art' in picture ? { art: picture.art } : {}),
      });
    } catch (err) {
      setError(tokenError(err));
      setBusy(false);
    }
  }

  return (
    <FormDialog
      title="Add token"
      submitLabel="Add token"
      busyLabel="Adding…"
      busy={busy}
      canSubmit={label.trim() !== ''}
      error={error}
      onSubmit={() => void submit()}
      onCancel={onClose}
      returnFocusTo={returnFocusTo}
    >
      <label>
        Name
        <input
          autoFocus
          maxLength={maxTokenLabelChars}
          value={label}
          onChange={(e) => {
            setLabel(e.target.value);
          }}
        />
      </label>
      <ColorChoice value={color} onChange={setColor} />
      <fieldset className="size-choice">
        <legend>Size</legend>
        {sizes.map((s) => (
          <label key={s.label} className="radio-label">
            <input
              type="radio"
              name="token-size"
              checked={share === s.share}
              onChange={() => {
                setShare(s.share);
              }}
            />
            {s.label}
          </label>
        ))}
      </fieldset>
      <div className="stack-tight">
        <span id="token-art-label">Starter art (optional)</span>
        <ul className="pick-grid art" aria-labelledby="token-art-label">
          {tokenArts.map((a) => {
            const pressed = picture !== null && 'art' in picture && picture.art === a.name;
            return (
              <li key={a.name}>
                <button
                  type="button"
                  className="pick"
                  aria-pressed={pressed}
                  onClick={() => {
                    pick({ art: a.name, name: a.title }, pressed);
                  }}
                >
                  <span className="art-preview" data-color={color}>
                    <TokenArtImage art={a.name} />
                  </span>
                  <span>{a.title}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
      {images && images.length > 0 && (
        <div className="stack-tight">
          <span id="token-image-label">Picture from your library (optional)</span>
          <ul className="pick-grid small" aria-labelledby="token-image-label">
            {images.map((a) => {
              const pressed = picture !== null && 'asset' in picture && picture.asset.id === a.id;
              return (
                <li key={a.id}>
                  <button
                    type="button"
                    className="pick"
                    aria-pressed={pressed}
                    onClick={() => {
                      pick({ asset: a, name: a.name }, pressed);
                    }}
                  >
                    <img
                      src={`/api/assets/${encodeURIComponent(a.id)}/file`}
                      alt=""
                      loading="lazy"
                    />
                    <span>{a.name}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <label className="checkbox-label">
        <input
          type="checkbox"
          checked={hidden}
          onChange={(e) => {
            setHidden(e.target.checked);
          }}
        />
        Hidden from players
      </label>
    </FormDialog>
  );
}

function EditTokenDialog({
  token,
  returnFocusTo,
  onClose,
  onSave,
}: {
  token: Token;
  returnFocusTo: RefObject<HTMLElement | null>;
  onClose: () => void;
  onSave: (c: TokenChange) => Promise<void>;
}) {
  const [label, setLabel] = useState(token.label);
  const [color, setColor] = useState<TokenColor>(token.color);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await onSave({ label, color });
    } catch (err) {
      setError(tokenError(err));
      setBusy(false);
    }
  }

  return (
    <FormDialog
      title="Edit token"
      submitLabel="Save"
      busyLabel="Saving…"
      busy={busy}
      canSubmit={label.trim() !== ''}
      error={error}
      onSubmit={() => void submit()}
      onCancel={onClose}
      returnFocusTo={returnFocusTo}
    >
      <label>
        Name
        <input
          autoFocus
          maxLength={maxTokenLabelChars}
          value={label}
          onChange={(e) => {
            setLabel(e.target.value);
          }}
        />
      </label>
      <ColorChoice value={color} onChange={setColor} />
    </FormDialog>
  );
}
