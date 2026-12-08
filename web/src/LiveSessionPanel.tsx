import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { ApiError, getCampaign } from './api.ts';
import {
  LiveCommandError,
  useLiveSession,
  type LiveCommand,
  type LiveCommandParams,
  type LiveState,
} from './live.ts';

export function formatTime(iso: string | null): string {
  return iso ? new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
}

function count(n: number, one: string, many: string): string {
  return `${String(n)} ${n === 1 ? one : many}`;
}

/** One-line session status, e.g. "Live since 7:02 PM · 3 players here". */
export function sessionStatusText(state: LiveState): string {
  const n = state.participants.length;
  return state.session.live
    ? `Live since ${formatTime(state.session.startedAt)} · ${count(n, 'player', 'players')} here`
    : `Not started · ${String(n)} waiting`;
}

/** The DM's connection to a campaign's live session, with start/end commands. */
export function useDMLiveSession(campaignId: string) {
  const checkAccess = useCallback(
    () =>
      getCampaign(campaignId).then(
        () => true,
        (err: unknown) => {
          if (err instanceof ApiError && (err.status === 401 || err.status === 404)) return false;
          throw err;
        },
      ),
    [campaignId],
  );
  const { status, state, send } = useLiveSession(campaignId, checkAccess);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(
    async (cmd: LiveCommand, params?: LiveCommandParams) => {
      setBusy(true);
      setError(null);
      try {
        await send(cmd, params);
      } catch (err) {
        setError(
          err instanceof LiveCommandError && err.code === 'disconnected'
            ? 'Not connected. Wait for the connection to come back and try again.'
            : 'That didn’t work. Try again.',
        );
        throw err;
      } finally {
        setBusy(false);
      }
    },
    [send],
  );

  return { status, state, run, send, busy, error };
}

/**
 * The live session on the DM's preparation page: status, who is connected and
 * the way to the table. onConnectedGuests receives connected players' IDs.
 */
export function LiveSessionPanel({
  campaignId,
  onConnectedGuests,
}: {
  campaignId: string;
  onConnectedGuests?: (guestIds: string[]) => void;
}) {
  const { status, state } = useDMLiveSession(campaignId);
  const connectedKey = (state?.participants ?? []).map((p) => p.guestId).join(',');
  useEffect(() => {
    onConnectedGuests?.(connectedKey === '' ? [] : connectedKey.split(','));
  }, [connectedKey, onConnectedGuests]);

  let body;
  if (status === 'deleted') {
    body = <p role="alert">This campaign was deleted.</p>;
  } else if (status === 'not-allowed') {
    body = (
      <p role="alert" className="error">
        You’re no longer signed in. Reload the page to sign in again.
      </p>
    );
  } else if (!state) {
    body = <p aria-busy="true">Connecting…</p>;
  } else {
    const { live } = state.session;
    body = (
      <>
        <p role="status">{sessionStatusText(state)}</p>
        {state.participants.length > 0 && (
          <ul className="chip-list" aria-label="Connected players">
            {state.participants.map((p) => (
              <li key={p.guestId}>{p.displayName}</li>
            ))}
          </ul>
        )}
        <p className="hint">
          {live
            ? 'Your players are at the table.'
            : 'Players who open the invitation wait until you start the session at the table.'}
        </p>
      </>
    );
  }

  return (
    <section aria-labelledby="live-heading" className="panel stack">
      <h2 id="live-heading">Live session</h2>
      {status === 'reconnecting' && (
        <p role="status" className="notice">
          Connection lost. Reconnecting…
        </p>
      )}
      {body}
      <Link className="button primary" to={`/campaigns/${encodeURIComponent(campaignId)}/table`}>
        Go to the table
      </Link>
    </section>
  );
}
