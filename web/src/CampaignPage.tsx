import { useEffect, useRef, useState, type SubmitEvent } from 'react';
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
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { InvitationPanel } from './InvitationPanel.tsx';
import { LiveSessionPanel } from './LiveSessionPanel.tsx';
import { MoreIcon } from './icons.tsx';
import { PlayersPanel } from './PlayersPanel.tsx';
import { ScenesPanel } from './ScenesPanel.tsx';
import { Popover } from './Popover.tsx';

type PageState =
  | { status: 'loading' }
  | { status: 'not-found' }
  | { status: 'error' }
  | { status: 'ready'; campaign: Campaign };

/** One campaign: live session, scenes, rename, invitation link, players and delete. */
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
  // Players connected right now (from the live session), so the Players
  // panel can pick up newcomers without a reload.
  const [connectedGuests, setConnectedGuests] = useState<string[]>([]);
  const menuButtonRef = useRef<HTMLButtonElement>(null);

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
      <p className="crumb">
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
          <button type="submit" className="primary" disabled={saving || name.trim() === ''}>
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
          <Popover
            label="Campaign settings"
            buttonClassName="ghost icon-button"
            buttonRef={menuButtonRef}
            align="start"
            buttonContent={<MoreIcon />}
          >
            {(close) => (
              <ul className="menu">
                <li>
                  <button
                    type="button"
                    className="menu-item"
                    onClick={() => {
                      close();
                      setEditing(true);
                    }}
                  >
                    Rename
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    className="menu-item danger-text"
                    onClick={() => {
                      close();
                      setConfirmingDelete(true);
                    }}
                  >
                    Delete campaign
                  </button>
                </li>
              </ul>
            )}
          </Popover>
        </div>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <div className="prep-grid">
        <LiveSessionPanel campaignId={campaign.id} onConnectedGuests={setConnectedGuests} />
        <ScenesPanel campaignId={campaign.id} />
        <InvitationPanel campaignId={campaign.id} />
        <PlayersPanel campaignId={campaign.id} connectedGuestIds={connectedGuests} />
      </div>
      {confirmingDelete && (
        <ConfirmDialog
          title={`Delete “${campaign.name}”?`}
          confirmLabel="Delete permanently"
          busyLabel="Deleting…"
          errorMessage="Could not delete. Try again."
          danger
          returnFocusTo={menuButtonRef}
          onClose={() => {
            setConfirmingDelete(false);
          }}
          onConfirm={async () => {
            try {
              await deleteCampaign(campaign.id);
            } catch (err) {
              // Already gone counts as done.
              if (!(err instanceof ApiError && err.status === 404)) throw err;
            }
            await navigate('/', { replace: true });
          }}
        >
          <p>
            This permanently deletes the campaign, its invitation link and its players. It can’t be
            undone.
          </p>
        </ConfirmDialog>
      )}
    </section>
  );
}
