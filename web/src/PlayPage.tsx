import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { fetchGuestSession, type GuestSession } from './api.ts';

type PageState =
  | { status: 'loading' }
  | { status: 'not-joined' }
  | { status: 'error' }
  | { status: 'ready'; session: GuestSession };

/** Guest view of a campaign. For now, the waiting room; live sessions arrive next. */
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
      {page.status === 'not-joined' && (
        <>
          <h2>You’re not in this game</h2>
          <p>Open the invitation link from your game master to join.</p>
        </>
      )}
      {page.status === 'error' && (
        <p role="alert" className="error">
          Can’t reach the server. Check your connection and reload the page.
        </p>
      )}
      {page.status === 'ready' && (
        <>
          <h2>Waiting room</h2>
          <p>
            Hi <strong>{page.session.guest.displayName}</strong>, you’re in the waiting room for{' '}
            <strong>{page.session.campaign.name}</strong>.
          </p>
          <p className="hint">The game will start when your game master begins the session.</p>
        </>
      )}
    </main>
  );
}
