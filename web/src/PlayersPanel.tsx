import { useEffect, useRef, useState, type RefObject } from 'react';
import { ApiError, listGuests, removeGuest, type Guest } from './api.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';

type PanelState =
  { status: 'loading' } | { status: 'error' } | { status: 'ready'; guests: Guest[] };

/**
 * Players (guest identities) who joined the campaign, with removal. The list
 * reloads when a connected player (from the live session) isn't in it yet.
 */
export function PlayersPanel({
  campaignId,
  connectedGuestIds = [],
}: {
  campaignId: string;
  connectedGuestIds?: string[];
}) {
  const [state, setState] = useState<PanelState>({ status: 'loading' });
  // Newcomers are detected during render; each new set triggers one reload.
  const unknown =
    state.status === 'ready'
      ? connectedGuestIds
          .filter((id) => !state.guests.some((g) => g.id === id))
          .sort()
          .join(',')
      : '';
  const [reloadedFor, setReloadedFor] = useState('');
  const [generation, setGeneration] = useState(0);
  if (unknown !== '' && unknown !== reloadedFor) {
    setReloadedFor(unknown);
    setGeneration((g) => g + 1);
  }
  const [removing, setRemoving] = useState<Guest | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let cancelled = false;
    listGuests(campaignId).then(
      (guests) => {
        if (!cancelled) setState({ status: 'ready', guests });
      },
      () => {
        if (!cancelled) setState({ status: 'error' });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [campaignId, generation]);

  return (
    <section aria-labelledby="players-heading" className="panel stack">
      <h2 id="players-heading" ref={headingRef} tabIndex={-1}>
        Players
      </h2>
      {state.status === 'loading' && <p aria-busy="true">Loading players…</p>}
      {state.status === 'error' && (
        <p role="alert" className="error">
          Could not load players. Reload the page to try again.
        </p>
      )}
      {state.status === 'ready' &&
        (state.guests.length === 0 ? (
          <p className="hint">Nobody has joined yet.</p>
        ) : (
          <ul className="player-list" aria-label="Players">
            {state.guests.map((g) => (
              <li key={g.id}>
                <span className="player-name">{g.displayName}</span>
                <span className="hint">joined {new Date(g.createdAt).toLocaleDateString()}</span>
                <button
                  type="button"
                  className="secondary"
                  aria-label={`Remove ${g.displayName}`}
                  onClick={() => {
                    setRemoving(g);
                  }}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        ))}
      {removing && (
        <RemoveGuestDialog
          campaignId={campaignId}
          guest={removing}
          returnFocusTo={headingRef}
          onClose={() => {
            setRemoving(null);
          }}
          onRemoved={() => {
            setState((prev) =>
              prev.status === 'ready'
                ? { status: 'ready', guests: prev.guests.filter((g) => g.id !== removing.id) }
                : prev,
            );
            setRemoving(null);
            headingRef.current?.focus();
          }}
        />
      )}
    </section>
  );
}

/** Confirms and performs removing a player from the campaign. */
export function RemoveGuestDialog({
  campaignId,
  guest,
  returnFocusTo,
  onClose,
  onRemoved,
}: {
  campaignId: string;
  guest: { id: string; displayName: string };
  returnFocusTo: RefObject<HTMLElement | null>;
  onClose: () => void;
  onRemoved: () => void;
}) {
  return (
    <ConfirmDialog
      title={`Remove ${guest.displayName}?`}
      confirmLabel="Remove player"
      busyLabel="Removing…"
      danger
      returnFocusTo={returnFocusTo}
      onClose={onClose}
      onConfirm={async () => {
        try {
          await removeGuest(campaignId, guest.id);
        } catch (err) {
          // Already gone counts as done.
          if (!(err instanceof ApiError && err.status === 404)) throw err;
        }
        onRemoved();
      }}
    >
      <p>
        Their access is revoked immediately. They can rejoin only with a currently active invitation
        link.
      </p>
    </ConfirmDialog>
  );
}
