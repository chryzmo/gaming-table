import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { fetchGuestSession, type GuestSession } from './api.ts';
import { LazyCallPanel as CallPanel } from './LazyCallPanel.tsx';
import { DeviceCheck } from './DeviceCheck.tsx';
import { useLiveSession } from './live.ts';

type PageState =
  | { status: 'loading' }
  | { status: 'not-joined' }
  | { status: 'error' }
  | { status: 'ready'; session: GuestSession };

function NotJoined() {
  return (
    <>
      <h2>You’re not in this game</h2>
      <p>Open the invitation link from your game master to join.</p>
    </>
  );
}

/** Guest view of a campaign: the waiting room, then the live session. */
export function PlayPage() {
  const { campaignId = '' } = useParams();
  const [page, setPage] = useState<PageState>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    fetchGuestSession(campaignId).then(
      (session) => {
        if (!cancelled) setPage(session ? { status: 'ready', session } : { status: 'not-joined' });
      },
      () => {
        if (!cancelled) setPage({ status: 'error' });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [campaignId]);

  return (
    <main className="shell narrow">
      <h1>Gaming Table</h1>
      {page.status === 'loading' && <p aria-busy="true">Loading…</p>}
      {page.status === 'not-joined' && <NotJoined />}
      {page.status === 'error' && (
        <p role="alert" className="error">
          Can’t reach the server. Check your connection and reload the page.
        </p>
      )}
      {page.status === 'ready' && <LiveGuestView session={page.session} />}
    </main>
  );
}

function LiveGuestView({ session }: { session: GuestSession }) {
  const campaignId = session.campaign.id;
  const checkAccess = useCallback(
    () => fetchGuestSession(campaignId).then((s) => s !== null),
    [campaignId],
  );
  const { status, state } = useLiveSession(campaignId, checkAccess);
  const live = state?.session.live ?? false;
  // Remember a live -> not live transition to explain why the guest is back
  // in the waiting room (state adjusted during render, not in an effect).
  const [prevLive, setPrevLive] = useState(live);
  const [sessionEnded, setSessionEnded] = useState(false);
  if (live !== prevLive) {
    setPrevLive(live);
    setSessionEnded(!live);
  }

  if (status === 'removed') {
    return (
      <>
        <h2>You’ve been removed from this game</h2>
        <p>Ask your game master if you think this was a mistake.</p>
      </>
    );
  }
  if (status === 'deleted') {
    return (
      <>
        <h2>This game no longer exists</h2>
        <p>Your game master deleted it.</p>
      </>
    );
  }
  if (status === 'not-allowed') return <NotJoined />;

  const name = state?.you.displayName ?? session.guest.displayName;
  const banner = status === 'reconnecting' && (
    <p role="status" className="notice">
      Connection lost. Reconnecting…
    </p>
  );

  if (state?.you.admitted) {
    return (
      <>
        <h2>{session.campaign.name}</h2>
        {banner}
        <p role="status">You’re in the session, {name}.</p>
        {!state.dmConnected && (
          <p className="hint">Your game master is temporarily disconnected.</p>
        )}
        <CallPanel campaignId={campaignId} active={live} />
        <h3>Players here ({state.participants.length})</h3>
        <ul className="player-list" aria-label="Players here">
          {state.participants.map((p) => (
            <li key={p.guestId}>
              <span className="player-name">{p.displayName}</span>
              {p.guestId === state.you.guestId && <span className="hint">(you)</span>}
            </li>
          ))}
        </ul>
      </>
    );
  }

  return (
    <>
      <h2>Waiting room</h2>
      {banner}
      <p>
        Hi <strong>{name}</strong>, you’re in the waiting room for{' '}
        <strong>{session.campaign.name}</strong>.
      </p>
      <p role="status" className="hint">
        {!state
          ? 'Connecting…'
          : sessionEnded
            ? 'The session has ended. You’ll be let in when your game master starts the next one.'
            : 'You’ll be let in automatically when your game master starts the session.'}
      </p>
      <DeviceCheck />
    </>
  );
}
