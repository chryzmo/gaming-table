import { useEffect, useRef, useState } from 'react';
import {
  createInvitation,
  getInvitation,
  invitationLink,
  revokeInvitation,
  type InvitationState,
} from './api.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { recallInvitation, rememberInvitation } from './invitationCache.ts';

type PanelState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; invitation: InvitationState; secret: string | null };

function formatDate(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString() : '';
}

/**
 * The campaign's shared invitation link. The server stores only a hash, so a
 * new link is remembered only in the tab that creates it. Replacing it
 * never affects players who already joined.
 */
export function InvitationPanel({ campaignId }: { campaignId: string }) {
  const [state, setState] = useState<PanelState>({ status: 'loading' });
  const link = state.status === 'ready' && state.secret ? invitationLink(state.secret) : null;
  const [copied, setCopied] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<'replace' | 'revoke' | null>(null);
  const linkRef = useRef<HTMLInputElement>(null);
  const replaceRef = useRef<HTMLButtonElement>(null);
  const revokeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let cancelled = false;
    getInvitation(campaignId).then(
      (invitation) => {
        if (!cancelled) {
          const secret = recallInvitation(campaignId, invitation);
          setState({ status: 'ready', invitation, secret });
        }
      },
      () => {
        if (!cancelled) setState({ status: 'error' });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [campaignId]);

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const { secret, invitation } = await createInvitation(campaignId);
      rememberInvitation(campaignId, invitation.id, secret);
      setState({ status: 'ready', invitation, secret });
      setCopied('idle');
      setConfirming(null);
    } catch (err) {
      setError('Could not create a link. Try again.');
      throw err;
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied('copied');
    } catch {
      // Clipboard access can be unavailable (e.g. plain HTTP); select for manual copy.
      linkRef.current?.select();
      setCopied('failed');
    }
  }

  if (state.status === 'loading') return <p aria-busy="true">Loading invitation…</p>;
  if (state.status === 'error') {
    return (
      <p role="alert" className="error">
        Could not load the invitation. Reload the page to try again.
      </p>
    );
  }
  const { invitation } = state;

  return (
    <section aria-labelledby="invitation-heading" className="panel stack">
      <h2 id="invitation-heading">Invitation link</h2>
      {link ? (
        <div className="stack">
          <label>
            Share this link with your players
            <input
              ref={linkRef}
              readOnly
              value={link}
              onFocus={(e) => {
                e.currentTarget.select();
              }}
            />
          </label>
          <div className="button-row start">
            <button type="button" onClick={() => void copy()}>
              Copy link
            </button>
            <span role="status" className="hint">
              {copied === 'copied' && 'Copied.'}
              {copied === 'failed' && 'Copy the selected link manually.'}
            </span>
          </div>
          <p className="notice">
            Reloading this tab keeps the link if browser storage is available. Copy it before
            closing the tab if you’ll need it again.
          </p>
        </div>
      ) : invitation.active ? (
        <p>
          A link is active (created {formatDate(invitation.createdAt)}), but it isn’t saved in this
          tab. Create a new link if you no longer have it.
        </p>
      ) : (
        <p>No active link. Create one to invite players. They don’t need accounts.</p>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <div className="button-row start">
        {invitation.active ? (
          <>
            <button
              ref={replaceRef}
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => {
                setConfirming('replace');
              }}
            >
              Create new link
            </button>
            <button
              ref={revokeRef}
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => {
                setConfirming('revoke');
              }}
            >
              Revoke link
            </button>
          </>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => void create().catch(() => undefined)}
          >
            {busy ? 'Creating…' : 'Create invitation link'}
          </button>
        )}
      </div>
      {confirming === 'replace' && (
        <ConfirmDialog
          title="Create a new invitation link?"
          confirmLabel="Create new link"
          busyLabel="Creating…"
          returnFocusTo={replaceRef}
          onClose={() => {
            setConfirming(null);
          }}
          onConfirm={create}
        >
          <p>
            The current link will stop working for new players. Players who already joined keep
            their access.
          </p>
        </ConfirmDialog>
      )}
      {confirming === 'revoke' && (
        <ConfirmDialog
          title="Revoke the invitation link?"
          confirmLabel="Revoke link"
          busyLabel="Revoking…"
          danger
          returnFocusTo={revokeRef}
          onClose={() => {
            setConfirming(null);
          }}
          onConfirm={async () => {
            await revokeInvitation(campaignId);
            rememberInvitation(campaignId, null);
            setState({
              status: 'ready',
              invitation: { id: null, active: false, createdAt: null },
              secret: null,
            });
            setConfirming(null);
          }}
        >
          <p>
            Nobody new can join with it. Players who already joined keep their access; remove them
            individually below if needed.
          </p>
        </ConfirmDialog>
      )}
    </section>
  );
}
