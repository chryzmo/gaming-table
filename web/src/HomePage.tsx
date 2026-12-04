import { useState } from 'react';
import { useSession } from './session.tsx';

/** Signed-in DM landing page. Campaign management arrives in the next slice. */
export function HomePage() {
  const { state, signOut } = useSession();
  const [error, setError] = useState(false);
  if (state.status !== 'signed-in') return null;

  return (
    <main className="shell">
      <header className="topbar">
        <h1>Gaming Table</h1>
        <div className="account">
          <span>
            Signed in as <strong>{state.dm.username}</strong>
          </span>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setError(false);
              signOut().catch(() => {
                setError(true);
              });
            }}
          >
            Sign out
          </button>
        </div>
      </header>
      {error && (
        <p role="alert" className="error">
          Sign-out failed. Try again.
        </p>
      )}
      <p>Your campaigns will appear here.</p>
    </main>
  );
}
