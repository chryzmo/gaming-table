import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, getCampaign } from './api.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { LazyCallPanel as CallPanel } from './LazyCallPanel.tsx';
import { DeviceCheck } from './DeviceCheck.tsx';
import { LiveCommandError, useLiveSession, type LiveCommand } from './live.ts';

function formatTime(iso: string | null): string {
  return iso ? new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
}

/**
 * DM controls for the live session: start/end and who is connected.
 * onConnectedGuests receives the IDs of connected players whenever they change.
 */
export function LiveSessionPanel({
  campaignId,
  onConnectedGuests,
}: {
  campaignId: string;
  onConnectedGuests?: (guestIds: string[]) => void;
}) {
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
  const connectedKey = (state?.participants ?? []).map((p) => p.guestId).join(',');
  useEffect(() => {
    onConnectedGuests?.(connectedKey === '' ? [] : connectedKey.split(','));
  }, [connectedKey, onConnectedGuests]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmingEnd, setConfirmingEnd] = useState(false);
  const endRef = useRef<HTMLButtonElement>(null);

  async function run(cmd: LiveCommand) {
    setBusy(true);
    setError(null);
    try {
      await send(cmd);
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
  }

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
    const { live, startedAt } = state.session;
    body = (
      <>
        <p role="status">
          {live
            ? `Session in progress since ${formatTime(startedAt)}.`
            : 'Not started. Players who open the invitation wait in the waiting room.'}
        </p>
        <div className="button-row start">
          {live ? (
            <button
              ref={endRef}
              type="button"
              className="secondary"
              disabled={busy || status !== 'open'}
              onClick={() => {
                setConfirmingEnd(true);
              }}
            >
              End session
            </button>
          ) : (
            <button
              type="button"
              disabled={busy || status !== 'open'}
              onClick={() => void run('startSession').catch(() => undefined)}
            >
              {busy ? 'Starting…' : 'Start session'}
            </button>
          )}
        </div>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {live ? <CallPanel campaignId={campaignId} active /> : <DeviceCheck />}
        <h3>
          {live ? 'In the session' : 'Waiting room'} ({state.participants.length})
        </h3>
        {state.participants.length === 0 ? (
          <p className="hint">Nobody is connected.</p>
        ) : (
          <ul className="player-list" aria-label="Connected players">
            {state.participants.map((p) => (
              <li key={p.guestId}>
                <span className="player-name">{p.displayName}</span>
                <span className="hint">{live ? 'in the session' : 'waiting'}</span>
              </li>
            ))}
          </ul>
        )}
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
      {confirmingEnd && (
        <ConfirmDialog
          title="End the session?"
          confirmLabel="End session"
          busyLabel="Ending…"
          returnFocusTo={endRef}
          onClose={() => {
            setConfirmingEnd(false);
          }}
          onConfirm={async () => {
            await run('endSession');
            setConfirmingEnd(false);
          }}
        >
          <p>Everyone returns to the waiting room. You can start again at any time.</p>
        </ConfirmDialog>
      )}
    </section>
  );
}
