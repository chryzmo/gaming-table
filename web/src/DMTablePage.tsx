import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ApiError, getCampaign, type Campaign } from './api.ts';
import { DMMapPanel } from './BattleMap.tsx';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { DeviceCheck } from './DeviceCheck.tsx';
import { useDiceTray } from './Dice.tsx';
import { BackIcon, ImageIcon, MapIcon, PeopleIcon } from './icons.tsx';
import { LazyCallPanel as CallPanel } from './LazyCallPanel.tsx';
import { LibraryPage } from './LibraryPage.tsx';
import { sessionStatusText, useDMLiveSession } from './LiveSessionPanel.tsx';
import { RemoveGuestDialog } from './PlayersPanel.tsx';
import { Popover } from './Popover.tsx';
import { PresentationPanel, PresentDialog } from './Presentation.tsx';
import { LiveStatus, TableLayout } from './TableLayout.tsx';

type PageState =
  | { status: 'loading' }
  | { status: 'not-found' }
  | { status: 'error' }
  | { status: 'ready'; campaign: Campaign };

/** The DM's live table: start and end the session, the call, who is here. */
export function DMTablePage() {
  const { id = '' } = useParams();
  const [page, setPage] = useState<PageState>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    getCampaign(id).then(
      (campaign) => {
        if (!cancelled) setPage({ status: 'ready', campaign });
      },
      (err: unknown) => {
        if (cancelled) return;
        setPage(
          err instanceof ApiError && err.status === 404
            ? { status: 'not-found' }
            : { status: 'error' },
        );
      },
    );
    return () => {
      cancelled = true;
    };
  }, [id]);

  if (page.status === 'ready') return <DMTable campaign={page.campaign} />;
  return (
    <main className="shell">
      {page.status === 'loading' && <p aria-busy="true">Loading…</p>}
      {page.status === 'not-found' && (
        <>
          <h1>Campaign not found</h1>
          <Link to="/">Back to your campaigns</Link>
        </>
      )}
      {page.status === 'error' && (
        <p role="alert" className="error">
          Can’t reach the server. Check your connection and reload the page.
        </p>
      )}
    </main>
  );
}

function DMTable({ campaign }: { campaign: Campaign }) {
  const navigate = useNavigate();
  const campaignPath = `/campaigns/${encodeURIComponent(campaign.id)}`;
  const { status, state, run, send, busy, error } = useDMLiveSession(campaign.id);
  const [confirmingEnd, setConfirmingEnd] = useState(false);
  const [removing, setRemoving] = useState<{ id: string; displayName: string } | null>(null);
  const peopleRef = useRef<HTMLButtonElement>(null);
  const endRef = useRef<HTMLButtonElement>(null);
  const mapButtonRef = useRef<HTMLButtonElement>(null);
  const [mapOpen, setMapOpen] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  // A presented image covers the map for everyone, the DM included (D46);
  // each person may close it locally.
  const presentation = state?.presentation ?? null;
  const [prevPresented, setPrevPresented] = useState<string | null>(null);
  const [imageOpen, setImageOpen] = useState(false);
  if ((presentation?.assetId ?? null) !== prevPresented) {
    setPrevPresented(presentation?.assetId ?? null);
    setImageOpen(presentation !== null);
  }
  const [picking, setPicking] = useState(false);
  const [stopping, setStopping] = useState(false);
  const imageButtonRef = useRef<HTMLButtonElement>(null);
  const live = state?.session.live ?? false;
  const connected = status === 'open';
  const dice = useDiceTray(state, send);

  if (status === 'deleted') {
    return (
      <main className="shell">
        <h1>This campaign was deleted</h1>
        <Link to="/">Back to your campaigns</Link>
      </main>
    );
  }

  const participants = state?.participants ?? [];
  const closeMap = () => {
    setMapOpen(false);
    requestAnimationFrame(() => mapButtonRef.current?.focus());
  };
  const closeImage = () => {
    setImageOpen(false);
    requestAnimationFrame(() => imageButtonRef.current?.focus());
  };
  const presentPanel =
    presentation && imageOpen ? (
      <PresentationPanel
        campaignId={campaign.id}
        presentation={presentation}
        onClose={closeImage}
        controls={
          <>
            <span className="shared-badge" role="status">
              {live ? 'Shown to players' : 'Shown when the session starts'}
            </span>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setPicking(true);
              }}
            >
              Show another
            </button>
            <button
              type="button"
              className="secondary"
              disabled={stopping}
              onClick={() => {
                setStopping(true);
                run('stopPresenting')
                  .catch(() => undefined)
                  .finally(() => {
                    setStopping(false);
                  });
              }}
            >
              Stop presenting
            </button>
          </>
        }
      />
    ) : null;
  const mapPanel =
    mapOpen && state ? (
      <DMMapPanel
        campaignId={campaign.id}
        shared={state.scene}
        live={live}
        run={run}
        move={(tokenId, x, y) => send('moveToken', { tokenId, x, y })}
        onClose={closeMap}
      />
    ) : null;

  const stage = libraryOpen ? (
    <div className="table-library">
      <LibraryPage atTable />
    </div>
  ) : (
    (presentPanel ?? mapPanel)
  );

  const actions = state && (
    <>
      {presentation ? (
        <button
          ref={imageButtonRef}
          type="button"
          className="secondary map-button"
          aria-pressed={imageOpen && !libraryOpen}
          onClick={() => {
            setLibraryOpen(false);
            if (imageOpen && !libraryOpen) closeImage();
            else setImageOpen(true);
          }}
        >
          <ImageIcon />
          Image
        </button>
      ) : (
        <button
          ref={imageButtonRef}
          type="button"
          className="secondary map-button"
          disabled={!connected}
          onClick={() => {
            setLibraryOpen(false);
            setPicking(true);
          }}
        >
          <ImageIcon />
          Present image
        </button>
      )}
      <button
        ref={mapButtonRef}
        type="button"
        className="secondary map-button"
        aria-pressed={mapOpen && !libraryOpen}
        onClick={() => {
          setLibraryOpen(false);
          if (mapOpen && !libraryOpen) closeMap();
          else setMapOpen(true);
        }}
      >
        <MapIcon />
        Map
      </button>
      <button
        type="button"
        className="secondary map-button"
        aria-pressed={libraryOpen}
        onClick={() => {
          setLibraryOpen((open) => !open);
        }}
      >
        Library
      </button>
      {dice.button}
      <Popover
        label={`People (${String(participants.length)})`}
        buttonRef={peopleRef}
        buttonContent={
          <>
            <PeopleIcon />
            <span aria-hidden="true">{participants.length}</span>
          </>
        }
      >
        {(close) => (
          <div className="stack">
            <h2 className="popover-title">{live ? 'In the session' : 'Waiting room'}</h2>
            {participants.length === 0 ? (
              <p className="hint">Nobody is connected.</p>
            ) : (
              <ul className="player-list" aria-label="Connected players">
                {participants.map((p) => (
                  <li key={p.guestId}>
                    <span className="player-name">{p.displayName}</span>
                    <button
                      type="button"
                      className="ghost"
                      aria-label={`Remove ${p.displayName}`}
                      onClick={() => {
                        close();
                        setRemoving({ id: p.guestId, displayName: p.displayName });
                      }}
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </Popover>
      {live ? (
        <button
          ref={endRef}
          type="button"
          className="danger-outline"
          disabled={busy || !connected}
          onClick={() => {
            setConfirmingEnd(true);
          }}
        >
          End session
        </button>
      ) : (
        <button
          type="button"
          className="primary"
          disabled={busy || !connected}
          onClick={() => void run('startSession').catch(() => undefined)}
        >
          {busy ? 'Starting…' : 'Start session'}
        </button>
      )}
    </>
  );

  const notices = (
    <>
      {status === 'reconnecting' && (
        <p role="status" className="notice table-notice">
          Connection lost. Reconnecting…
        </p>
      )}
      {status === 'not-allowed' && (
        <p role="alert" className="error table-notice">
          You’re no longer signed in. Reload the page to sign in again.
        </p>
      )}
      {error && (
        <p role="alert" className="error table-notice">
          {error}
        </p>
      )}
    </>
  );

  return (
    <TableLayout
      title={campaign.name}
      start={
        <Link to={campaignPath} className="icon-link" aria-label="Back to campaign page">
          <BackIcon />
        </Link>
      }
      status={
        state ? (
          <LiveStatus live={live} text={sessionStatusText(state)} />
        ) : (
          <LiveStatus live={false} text="Connecting…" />
        )
      }
      actions={actions}
      notices={notices}
      dock={dice.dock}
      overlay={dice.notice}
    >
      {live ? (
        <CallPanel
          campaignId={campaign.id}
          active
          onLeave={() => void navigate(campaignPath)}
          stage={stage ?? undefined}
        />
      ) : (
        (stage ?? (
          <div className="lobby">
            <div className="lobby-intro stack">
              <h2>Get ready</h2>
              <p>
                Check your camera and microphone, then start the session. Players who open the
                invitation wait until you do.
              </p>
              {participants.length > 0 && (
                <p>
                  Waiting: <strong>{participants.map((p) => p.displayName).join(', ')}</strong>
                </p>
              )}
            </div>
            <DeviceCheck />
          </div>
        ))
      )}
      {picking && (
        <PresentDialog
          campaignId={campaign.id}
          returnFocusTo={imageButtonRef}
          onClose={() => {
            setPicking(false);
          }}
          onPresent={async (assetId) => {
            await run('present', { assetId });
            setPicking(false);
            // Re-presenting the same image reopens it for the DM.
            setImageOpen(true);
          }}
        />
      )}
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
      {removing && (
        <RemoveGuestDialog
          campaignId={campaign.id}
          guest={removing}
          returnFocusTo={peopleRef}
          onClose={() => {
            setRemoving(null);
          }}
          onRemoved={() => {
            setRemoving(null);
          }}
        />
      )}
    </TableLayout>
  );
}
