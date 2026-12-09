import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { ApiError, getCampaign, type Campaign } from './api.ts';
import { DMMapPanel } from './BattleMap.tsx';
import { BackIcon } from './icons.tsx';
import { useDMLiveSession } from './LiveSessionPanel.tsx';
import { LiveStatus, TableLayout } from './TableLayout.tsx';

type PageState =
  | { status: 'loading' }
  | { status: 'not-found' }
  | { status: 'error' }
  | { status: 'ready'; campaign: Campaign };

/**
 * Scene preparation away from the table: the same map editor, full screen,
 * with or without a session. Editing a scene never changes what players see
 * unless the DM shows it, or it is the scene already shown.
 */
export function ScenesPage() {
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

  if (page.status === 'ready') return <Scenes campaign={page.campaign} />;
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

function Scenes({ campaign }: { campaign: Campaign }) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const campaignPath = `/campaigns/${encodeURIComponent(campaign.id)}`;
  // The live connection tells which scene players see, and lets the DM show
  // one; edits go over REST and work without a session.
  const { status, state, run, send, error } = useDMLiveSession(campaign.id);
  const live = state?.session.live ?? false;

  if (status === 'deleted') {
    return (
      <main className="shell">
        <h1>This campaign was deleted</h1>
        <Link to="/">Back to your campaigns</Link>
      </main>
    );
  }

  return (
    <TableLayout
      title={`Scenes · ${campaign.name}`}
      start={
        <Link to={campaignPath} className="icon-link" aria-label="Back to campaign page">
          <BackIcon />
        </Link>
      }
      status={
        <LiveStatus
          live={live}
          text={state ? (live ? 'Session live' : 'Session not started') : 'Connecting…'}
        />
      }
      actions={
        <Link to={`${campaignPath}/table`} className="button secondary">
          Go to the table
        </Link>
      }
      notices={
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
      }
    >
      {state ? (
        <DMMapPanel
          campaignId={campaign.id}
          shared={state.scene}
          live={live}
          run={run}
          move={(tokenId, x, y) => send('moveToken', { tokenId, x, y })}
          onClose={() => void navigate(campaignPath)}
          initialSceneId={params.get('scene')}
          closeLabel="Close scenes"
        />
      ) : (
        <p className="map-empty" aria-busy="true">
          Connecting…
        </p>
      )}
    </TableLayout>
  );
}
