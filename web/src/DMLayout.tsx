import { useState } from 'react';
import { Link, NavLink, Outlet } from 'react-router';
import { useSession } from './session.tsx';

/** Page frame for signed-in DM pages: title, account and sign-out. */
export function DMLayout() {
  const { state, signOut } = useSession();
  const [error, setError] = useState(false);
  if (state.status !== 'signed-in') return null;

  return (
    <div className="page">
      <header className="topbar">
        <div className="topbar-start">
          <Link to="/" className="brand">
            Gaming Table
          </Link>
          <nav aria-label="Main" className="main-nav">
            <NavLink to="/" end>
              Campaigns
            </NavLink>
            <NavLink to="/library">Library</NavLink>
          </nav>
        </div>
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
      <main>
        <Outlet />
      </main>
    </div>
  );
}
