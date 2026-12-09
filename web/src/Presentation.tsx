import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Link } from 'react-router';
import { campaignAssetFileURL, listAssets, type Asset } from './api.ts';
import { MapPanel } from './BattleMap.tsx';
import { FormDialog } from './FormDialog.tsx';
import type { Presentation } from './live.ts';

/**
 * A presented image (D46), shown over the battle map. Like the map it is a
 * card over the call: audio and video carry on, and each person may close it
 * on their own screen.
 */
export function PresentationPanel({
  campaignId,
  presentation,
  controls,
  onClose,
}: {
  campaignId: string;
  presentation: Presentation;
  /** The DM's controls. */
  controls?: ReactNode;
  onClose: () => void;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <MapPanel
      title="Presented image"
      hideTitle={controls !== undefined}
      closeLabel="Close image"
      controls={controls}
      onClose={onClose}
    >
      <div className="presentation">
        <img
          key={presentation.assetId}
          src={campaignAssetFileURL(campaignId, presentation.assetId)}
          alt="Image shown by the game master"
          width={presentation.width}
          height={presentation.height}
          onError={() => {
            setFailed(presentation.assetId);
          }}
        />
        {failed === presentation.assetId && (
          <p className="map-status" role="alert">
            The image couldn’t be loaded.
          </p>
        )}
      </div>
    </MapPanel>
  );
}

/** The DM picks an image from their library to show everyone. */
export function PresentDialog({
  campaignId,
  returnFocusTo,
  onClose,
  onPresent,
}: {
  campaignId: string;
  returnFocusTo: RefObject<HTMLElement | null>;
  onClose: () => void;
  onPresent: (assetId: string) => Promise<void>;
}) {
  const [images, setImages] = useState<Asset[] | null | 'error'>(null);
  const [showAll, setShowAll] = useState(false);
  const [picked, setPicked] = useState<Asset | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const firstRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    listAssets().then(
      (lib) => {
        setImages(lib.assets);
      },
      () => {
        setImages('error');
      },
    );
  }, []);

  useEffect(() => {
    if (Array.isArray(images)) firstRef.current?.focus();
  }, [images]);

  // Images uploaded for presenting come first; any image may be shown.
  const presentable = Array.isArray(images) ? images.filter((a) => a.kind === 'image') : [];
  const choices = Array.isArray(images)
    ? showAll || presentable.length === 0
      ? images
      : presentable
    : [];

  async function submit() {
    if (!picked) return;
    setBusy(true);
    setError(null);
    try {
      await onPresent(picked.id);
    } catch {
      setError('That didn’t work. Try again.');
      setBusy(false);
    }
  }

  return (
    <FormDialog
      title="Present an image"
      submitLabel="Present to players"
      busyLabel="Presenting…"
      busy={busy}
      canSubmit={picked !== null}
      error={error}
      onSubmit={() => void submit()}
      onCancel={onClose}
      returnFocusTo={returnFocusTo}
    >
      <p className="hint">Everyone sees it over the battle map until you stop presenting.</p>
      {images === null && <p aria-busy="true">Loading your library…</p>}
      {images === 'error' && (
        <p role="alert" className="error">
          Couldn’t load your library.
        </p>
      )}
      {Array.isArray(images) && images.length === 0 && (
        <p>
          Your library is empty. <Link to="/library">Upload an image</Link> first.
        </p>
      )}
      {Array.isArray(images) && images.length > 0 && (
        <div className="stack-tight">
          <div className="choose-row">
            <span id="choose-image-label">Choose an image</span>
            {presentable.length > 0 && presentable.length < images.length && (
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={showAll}
                  onChange={(e) => {
                    setShowAll(e.target.checked);
                  }}
                />
                Show all images
              </label>
            )}
          </div>
          <ul className="pick-grid" aria-labelledby="choose-image-label">
            {choices.map((a, i) => (
              <li key={a.id}>
                <button
                  ref={i === 0 ? firstRef : undefined}
                  type="button"
                  className="pick"
                  aria-pressed={picked?.id === a.id}
                  onClick={() => {
                    setPicked(a);
                  }}
                >
                  <img src={campaignAssetFileURL(campaignId, a.id)} alt="" loading="lazy" />
                  <span>{a.name}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </FormDialog>
  );
}
