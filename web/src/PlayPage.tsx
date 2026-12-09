import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router';
import { fetchGuestSession, type GuestSession } from './api.ts';
import { SharedMapPanel } from './BattleMap.tsx';
import { PresentationPanel } from './Presentation.tsx';
import { LazyCallPanel as CallPanel } from './LazyCallPanel.tsx';
import { DeviceCheck } from './DeviceCheck.tsx';
import { useDiceTray } from './Dice.tsx';
import { ImageIcon, MapIcon, PeopleIcon } from './icons.tsx';
import { useLiveSession } from './live.ts';
import { Popover } from './Popover.tsx';
import { LiveStatus, TableLayout } from './TableLayout.tsx';

type PageState =
  | { status: 'loading' }
  | { status: 'not-joined' }
  | { status: 'error' }
  | { status: 'ready'; session: GuestSession };

function NotJoined() {
  return (
    <>
      <h1>You’re not in this game</h1>
      <p>Open the invitation link from your game master to join.</p>
    </>
  );
}

/** Guest view of a campaign: the waiting room, then the live table. */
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

  if (page.status === 'ready') return <LiveGuestView session={page.session} />;
  return (
    <main className="shell narrow">
      {page.status === 'loading' && <p aria-busy="true">Loading…</p>}
      {page.status === 'not-joined' && <NotJoined />}
      {page.status === 'error' && (
        <p role="alert" className="error">
          Can’t reach the server. Check your connection and reload the page.
        </p>
      )}
    </main>
  );
}

function LiveGuestView({ session }: { session: GuestSession }) {
  const campaignId = session.campaign.id;
  const checkAccess = useCallback(
    () => fetchGuestSession(campaignId).then((s) => s !== null),
    [campaignId],
  );
  const { status, state, send } = useLiveSession(campaignId, checkAccess);
  const live = state?.session.live ?? false;
  // Remember a live -> not live transition to explain why the guest is back
  // in the waiting room (state adjusted during render, not in an effect).
  const [prevLive, setPrevLive] = useState(live);
  const [sessionEnded, setSessionEnded] = useState(false);
  // A player who leaves the call stays connected and can rejoin; a new
  // session starts them in the call again.
  const [left, setLeft] = useState(false);
  if (live !== prevLive) {
    setPrevLive(live);
    setSessionEnded(!live);
    setLeft(false);
  }
  // Sharing a map opens it for everyone (D38); each player can close it and
  // reopen it from the top bar. It closes when the DM stops sharing.
  const scene = state?.scene ?? null;
  const [prevSceneId, setPrevSceneId] = useState<string | null>(null);
  const [mapOpen, setMapOpen] = useState(false);
  if ((scene?.id ?? null) !== prevSceneId) {
    setPrevSceneId(scene?.id ?? null);
    setMapOpen(scene !== null);
  }
  const mapButtonRef = useRef<HTMLButtonElement>(null);
  // A presented image opens over the map the same way (D46).
  const presentation = state?.presentation ?? null;
  const [prevPresented, setPrevPresented] = useState<string | null>(null);
  const [imageOpen, setImageOpen] = useState(false);
  if ((presentation?.assetId ?? null) !== prevPresented) {
    setPrevPresented(presentation?.assetId ?? null);
    setImageOpen(presentation !== null);
  }
  const imageButtonRef = useRef<HTMLButtonElement>(null);
  const dice = useDiceTray(state, send);

  if (status === 'removed' || status === 'deleted' || status === 'not-allowed') {
    return (
      <main className="shell narrow">
        {status === 'removed' && (
          <>
            <h1>You’ve been removed from this game</h1>
            <p>Ask your game master if you think this was a mistake.</p>
          </>
        )}
        {status === 'deleted' && (
          <>
            <h1>This game no longer exists</h1>
            <p>Your game master deleted it.</p>
          </>
        )}
        {status === 'not-allowed' && <NotJoined />}
      </main>
    );
  }

  const name = state?.you.displayName ?? session.guest.displayName;
  const banner = status === 'reconnecting' && (
    <p role="status" className="notice table-notice">
      Connection lost. Reconnecting…
    </p>
  );

  if (state?.you.admitted) {
    const n = state.participants.length;
    return (
      <TableLayout
        title={session.campaign.name}
        status={
          <LiveStatus live text={`Live · ${String(n)} ${n === 1 ? 'player' : 'players'} here`} />
        }
        actions={
          <>
            {presentation && (
              <button
                ref={imageButtonRef}
                type="button"
                className="secondary map-button"
                aria-pressed={imageOpen}
                data-unseen={!imageOpen}
                aria-label={imageOpen ? 'Image' : 'Image (shown by your game master)'}
                onClick={() => {
                  setImageOpen(!imageOpen);
                }}
              >
                <ImageIcon />
                Image
              </button>
            )}
            {scene && (
              <button
                ref={mapButtonRef}
                type="button"
                className="secondary map-button"
                aria-pressed={mapOpen}
                data-unseen={!mapOpen}
                aria-label={mapOpen ? 'Map' : 'Map (shown by your game master)'}
                onClick={() => {
                  setMapOpen(!mapOpen);
                }}
              >
                <MapIcon />
                Map
              </button>
            )}
            {dice.button}
            <Popover
              label={`Players here (${String(n)})`}
              buttonContent={
                <>
                  <PeopleIcon />
                  <span aria-hidden="true">{n}</span>
                </>
              }
            >
              {() => (
                <ul className="player-list" aria-label="Players here">
                  {state.participants.map((p) => (
                    <li key={p.guestId}>
                      <span className="player-name">{p.displayName}</span>
                      {p.guestId === state.you.guestId && <span className="hint">(you)</span>}
                    </li>
                  ))}
                </ul>
              )}
            </Popover>
          </>
        }
        dock={dice.dock}
        overlay={dice.notice}
        notices={
          <>
            {banner}
            {!state.dmConnected && (
              <p role="status" className="notice table-notice">
                Your game master is temporarily disconnected.
              </p>
            )}
          </>
        }
      >
        <p role="status" className="visually-hidden">
          You’re in the session, {name}.
        </p>
        {left ? (
          <div className="left-table stack">
            <h2>You left the table</h2>
            <p>The session is still going. You can come back at any time.</p>
            <button
              type="button"
              className="primary"
              onClick={() => {
                setLeft(false);
              }}
            >
              Rejoin
            </button>
          </div>
        ) : (
          <CallPanel
            campaignId={campaignId}
            active={live}
            onLeave={() => {
              setLeft(true);
            }}
            stage={
              presentation && imageOpen ? (
                <PresentationPanel
                  campaignId={campaignId}
                  presentation={presentation}
                  onClose={() => {
                    setImageOpen(false);
                    requestAnimationFrame(() => imageButtonRef.current?.focus());
                  }}
                />
              ) : scene && mapOpen ? (
                <SharedMapPanel
                  campaignId={campaignId}
                  scene={scene}
                  onMove={(tokenId, x, y) => send('moveToken', { tokenId, x, y })}
                  onClose={() => {
                    setMapOpen(false);
                    requestAnimationFrame(() => mapButtonRef.current?.focus());
                  }}
                />
              ) : undefined
            }
          />
        )}
      </TableLayout>
    );
  }

  return (
    <main className="split-page">
      <div className="split-page-body">
        <div className="split-primary">
          <DeviceCheck />
        </div>
        <div className="split-secondary stack">
          <p className="eyebrow">{session.campaign.name}</p>
          <h1>Waiting room</h1>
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
        </div>
      </div>
    </main>
  );
}
