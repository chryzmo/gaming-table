import { useEffect, useState, type SubmitEvent } from 'react';
import { Link } from 'react-router';
import {
  ApiError,
  createCampaign,
  listCampaigns,
  maxCampaignNameChars,
  type Campaign,
} from './api.ts';

type ListState =
  { status: 'loading' } | { status: 'error' } | { status: 'ready'; campaigns: Campaign[] };

function byName(a: Campaign, b: Campaign) {
  return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
}

export function createErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'invalid_name')
      return `Enter a name of 1–${String(maxCampaignNameChars)} characters.`;
    if (error.code === 'limit_reached') return 'You have reached the maximum number of campaigns.';
  }
  return 'Could not save. Check your connection and try again.';
}

/** The DM's campaign list with a form to create a new campaign. */
export function CampaignsPage() {
  const [list, setList] = useState<ListState>({ status: 'loading' });
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    listCampaigns().then(
      (campaigns) => {
        if (!cancelled) setList({ status: 'ready', campaigns });
      },
      () => {
        if (!cancelled) setList({ status: 'error' });
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleCreate(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const created = await createCampaign(name);
      setList((prev) =>
        prev.status === 'ready'
          ? { status: 'ready', campaigns: [...prev.campaigns, created].sort(byName) }
          : prev,
      );
      setName('');
    } catch (err) {
      setError(createErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-labelledby="campaigns-heading" className="stack">
      <h1 id="campaigns-heading">Your campaigns</h1>
      <form className="inline-form" onSubmit={(e) => void handleCreate(e)} noValidate>
        <label>
          New campaign name
          <input
            name="name"
            maxLength={maxCampaignNameChars}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
            }}
          />
        </label>
        <button type="submit" disabled={saving || name.trim() === ''}>
          {saving ? 'Creating…' : 'Create campaign'}
        </button>
      </form>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {list.status === 'loading' && <p aria-busy="true">Loading campaigns…</p>}
      {list.status === 'error' && (
        <p role="alert" className="error">
          Could not load your campaigns. Reload the page to try again.
        </p>
      )}
      {list.status === 'ready' &&
        (list.campaigns.length === 0 ? (
          <p className="hint">No campaigns yet. Create your first one above.</p>
        ) : (
          <ul className="campaign-list" aria-label="Campaigns">
            {list.campaigns.map((c) => (
              <li key={c.id}>
                <Link to={`/campaigns/${encodeURIComponent(c.id)}`}>{c.name}</Link>
              </li>
            ))}
          </ul>
        ))}
    </section>
  );
}
