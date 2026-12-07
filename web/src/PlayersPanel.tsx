import { useEffect, useRef, useState } from 'react';
import { ApiError, listGuests, removeGuest, type Guest } from './api.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';

type PanelState =
  { status: 'loading' } | { status: 'error' } | { status: 'ready'; guests: Guest[] };

/** Players (guest identities) who joined the campaign, with removal. */
export function PlayersPanel({ campaignId }: { campaignId: string }) {
  const [state, setState] = useState<PanelState>({ status: 'loading' });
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
  }, [campaignId]);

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
        <ConfirmDialog
          title={`Remove ${removing.displayName}?`}
          confirmLabel="Remove player"
          busyLabel="Removing…"
          danger
          returnFocusTo={headingRef}
          onClose={() => {
            setRemoving(null);
          }}
          onConfirm={async () => {
            try {
              await removeGuest(campaignId, removing.id);
            } catch (err) {
              if (!(err instanceof ApiError && err.status === 404)) throw err;
            }
            setState((prev) =>
              prev.status === 'ready'
                ? { status: 'ready', guests: prev.guests.filter((g) => g.id !== removing.id) }
                : prev,
            );
            setRemoving(null);
            headingRef.current?.focus();
          }}
        >
          <p>
            Their access is revoked immediately. They can rejoin only with a currently active
            invitation link.
          </p>
        </ConfirmDialog>
      )}
    </section>
  );
}
