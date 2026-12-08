import { useEffect, useState, type SubmitEvent } from 'react';
import { useNavigate } from 'react-router';
import { DeviceCheck } from './DeviceCheck.tsx';
import {
  ApiError,
  joinCampaign,
  lookupInvitation,
  maxDisplayNameChars,
  type InvitationLookup,
} from './api.ts';

type PageState =
  | { status: 'no-secret' }
  | { status: 'loading' }
  | { status: 'invalid' }
  | { status: 'rate-limited' }
  | { status: 'error' }
  | { status: 'ready'; lookup: InvitationLookup };

/** Reads the invitation secret from the URL fragment (pure; safe to call twice). */
function secretFromHash(): string {
  return window.location.hash.replace(/^#/, '');
}

function joinError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'invalid_name')
      return `Enter a name of 1–${String(maxDisplayNameChars)} characters.`;
    if (err.code === 'campaign_full')
      return 'This campaign has no room for more players. Ask your game master.';
    if (err.code === 'invalid_invitation')
      return 'This invitation link is no longer valid. Ask your game master for a new one.';
    if (err.code === 'rate_limited') return 'Too many attempts from your network. Try again later.';
  }
  return 'Could not join. Check your connection and try again.';
}

/** Guest entry point: /join#<secret>. No account needed. */
export function JoinPage() {
  const navigate = useNavigate();
  const [secret] = useState(secretFromHash);
  const [page, setPage] = useState<PageState>(
    secret ? { status: 'loading' } : { status: 'no-secret' },
  );
  const [name, setName] = useState('');
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Remove the secret from the address bar and history right away.
  useEffect(() => {
    if (window.location.hash) {
      window.history.replaceState(
        window.history.state,
        '',
        window.location.pathname + window.location.search,
      );
    }
  }, []);

  useEffect(() => {
    if (!secret) return;
    let cancelled = false;
    lookupInvitation(secret).then(
      (lookup) => {
        if (cancelled) return;
        setPage({ status: 'ready', lookup });
        if (lookup.guest) setName(lookup.guest.displayName);
      },
      (err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.code === 'invalid_invitation')
          setPage({ status: 'invalid' });
        else if (err instanceof ApiError && err.code === 'rate_limited')
          setPage({ status: 'rate-limited' });
        else setPage({ status: 'error' });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [secret]);

  async function handleJoin(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setJoining(true);
    setError(null);
    try {
      const session = await joinCampaign(secret, name);
      await navigate(`/play/${encodeURIComponent(session.campaign.id)}`, { replace: true });
    } catch (err) {
      setError(joinError(err));
      setJoining(false);
    }
  }

  let content;
  switch (page.status) {
    case 'no-secret':
      content = (
        <p role="alert" className="error">
          This invitation link is incomplete. Open the full link your game master sent you.
        </p>
      );
      break;
    case 'loading':
      content = <p aria-busy="true">Checking your invitation…</p>;
      break;
    case 'invalid':
      content = (
        <p role="alert" className="error">
          This invitation link is invalid or has been revoked. Ask your game master for a new one.
        </p>
      );
      break;
    case 'rate-limited':
      content = (
        <p role="alert" className="error">
          Too many attempts from your network. Try again later.
        </p>
      );
      break;
    case 'error':
      content = (
        <p role="alert" className="error">
          Could not check your invitation. Check your connection and reload the page.
        </p>
      );
      break;
    case 'ready': {
      const { lookup } = page;
      content = (
        <>
          <div className="stack-tight">
            <p className="eyebrow">{lookup.guest ? 'Welcome back to' : 'You’re invited to'}</p>
            <h1>{lookup.campaign.name}</h1>
          </div>
          <form className="stack" onSubmit={(e) => void handleJoin(e)} noValidate>
            <label>
              Your display name
              <input
                name="displayName"
                autoComplete="nickname"
                maxLength={maxDisplayNameChars}
                required
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                }}
              />
            </label>
            {error && (
              <p role="alert" className="error">
                {error}
              </p>
            )}
            <button
              type="submit"
              className="primary large"
              disabled={joining || name.trim() === ''}
            >
              {joining ? 'Joining…' : 'Join the table'}
            </button>
          </form>
          <p className="hint">
            No account needed. This browser remembers you for this campaign, so next time you go
            straight in.
          </p>
        </>
      );
      return (
        <main className="split-page">
          <div className="split-page-body">
            <div className="split-primary">
              <DeviceCheck />
            </div>
            <div className="split-secondary stack">{content}</div>
          </div>
        </main>
      );
    }
  }

  return (
    <main className="shell narrow">
      <h1>Join a game</h1>
      {content}
    </main>
  );
}
