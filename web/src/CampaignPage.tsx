import { useEffect, useId, useRef, useState, type SubmitEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import {
  ApiError,
  deleteCampaign,
  getCampaign,
  maxCampaignNameChars,
  renameCampaign,
  type Campaign,
} from './api.ts';
import { createErrorMessage } from './CampaignsPage.tsx';

type PageState =
  | { status: 'loading' }
  | { status: 'not-found' }
  | { status: 'error' }
  | { status: 'ready'; campaign: Campaign };

/** One campaign: rename and delete. Invitations and players arrive in later slices. */
export function CampaignPage() {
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

  if (page.status === 'loading') return <p aria-busy="true">Loading campaign…</p>;
  if (page.status === 'not-found') {
    return (
      <section className="stack">
        <h1>Campaign not found</h1>
        <p>It may have been deleted, or the link is wrong.</p>
        <p>
          <Link to="/">Back to your campaigns</Link>
        </p>
      </section>
    );
  }
  if (page.status === 'error') {
    return (
      <p role="alert" className="error">
        Could not load this campaign. Reload the page to try again.
      </p>
    );
  }
  return (
    <CampaignDetails
      campaign={page.campaign}
      onRenamed={(campaign) => {
        setPage({ status: 'ready', campaign });
      }}
    />
  );
}

function CampaignDetails({
  campaign,
  onRenamed,
}: {
  campaign: Campaign;
  onRenamed: (c: Campaign) => void;
}) {
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(campaign.name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const deleteButtonRef = useRef<HTMLButtonElement>(null);

  async function handleRename(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      onRenamed(await renameCampaign(campaign.id, name));
      setEditing(false);
    } catch (err) {
      setError(createErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="stack">
      <p>
        <Link to="/">← All campaigns</Link>
      </p>
      {editing ? (
        <form className="inline-form" onSubmit={(e) => void handleRename(e)} noValidate>
          <label>
            Campaign name
            <input
              name="name"
              autoFocus
              maxLength={maxCampaignNameChars}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          </label>
          <button type="submit" disabled={saving || name.trim() === ''}>
            {saving ? 'Saving…' : 'Save'}
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setEditing(false);
              setName(campaign.name);
              setError(null);
            }}
          >
            Cancel
          </button>
        </form>
      ) : (
        <div className="title-row">
          <h1>{campaign.name}</h1>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setEditing(true);
            }}
          >
            Rename
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <p className="hint">Invitations and players will appear here.</p>
      <div className="danger-zone">
        <button
          ref={deleteButtonRef}
          type="button"
          className="danger"
          onClick={() => {
            setConfirmingDelete(true);
          }}
        >
          Delete campaign
        </button>
      </div>
      {confirmingDelete && (
        <ConfirmDeleteDialog
          campaign={campaign}
          onCancel={() => {
            setConfirmingDelete(false);
            // Return focus to the control that opened the dialog.
            requestAnimationFrame(() => deleteButtonRef.current?.focus());
          }}
          onDeleted={() => void navigate('/', { replace: true })}
        />
      )}
    </section>
  );
}

function ConfirmDeleteDialog({
  campaign,
  onCancel,
  onDeleted,
}: {
  campaign: Campaign;
  onCancel: () => void;
  onDeleted: () => void;
}) {
  const titleId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    // Focus the safe choice first.
    cancelRef.current?.focus();
  }, []);

  async function handleDelete() {
    setDeleting(true);
    setError(false);
    try {
      await deleteCampaign(campaign.id);
      onDeleted();
    } catch (err) {
      // Already gone counts as done.
      if (err instanceof ApiError && err.status === 404) {
        onDeleted();
        return;
      }
      setError(true);
      setDeleting(false);
    }
  }

  return (
    <div className="backdrop">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="dialog stack"
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !deleting) {
            onCancel();
            return;
          }
          // Keep keyboard focus inside the dialog.
          if (e.key === 'Tab') {
            const buttons = Array.from(e.currentTarget.querySelectorAll('button:not(:disabled)'));
            const first = buttons.at(0);
            const last = buttons.at(-1);
            if (e.shiftKey && document.activeElement === first) {
              e.preventDefault();
              (last as HTMLElement | undefined)?.focus();
            } else if (!e.shiftKey && document.activeElement === last) {
              e.preventDefault();
              (first as HTMLElement | undefined)?.focus();
            }
          }
        }}
      >
        <h2 id={titleId}>Delete “{campaign.name}”?</h2>
        <p>This permanently deletes the campaign. It can’t be undone.</p>
        {error && (
          <p role="alert" className="error">
            Could not delete. Try again.
          </p>
        )}
        <div className="button-row">
          <button
            ref={cancelRef}
            type="button"
            className="secondary"
            disabled={deleting}
            onClick={onCancel}
          >
            Cancel
          </button>
          <button
            type="button"
            className="danger"
            disabled={deleting}
            onClick={() => void handleDelete()}
          >
            {deleting ? 'Deleting…' : 'Delete permanently'}
          </button>
        </div>
      </div>
    </div>
  );
}
