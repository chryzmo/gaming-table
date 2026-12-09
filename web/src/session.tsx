import {
  createContext,
  use,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  fetchCurrentDM,
  signIn as apiSignIn,
  signOut as apiSignOut,
  type DMAccount,
} from './api.ts';
import { clearInvitations } from './invitationCache.ts';

type SessionState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'signed-out' }
  | { status: 'signed-in'; dm: DMAccount };

interface SessionContextValue {
  state: SessionState;
  signIn: (username: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
}

const SessionContext = createContext<SessionContextValue | null>(null);

/** Tracks whether a DM is signed in on this browser. */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    fetchCurrentDM().then(
      (dm) => {
        if (cancelled) return;
        if (!dm) clearInvitations();
        setState(dm ? { status: 'signed-in', dm } : { status: 'signed-out' });
      },
      () => {
        if (!cancelled) setState({ status: 'error' });
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const signIn = useCallback(async (username: string, password: string) => {
    const dm = await apiSignIn(username, password);
    setState({ status: 'signed-in', dm });
  }, []);

  const signOut = useCallback(async () => {
    await apiSignOut();
    clearInvitations();
    setState({ status: 'signed-out' });
  }, []);

  const value = useMemo(() => ({ state, signIn, signOut }), [state, signIn, signOut]);
  return <SessionContext value={value}>{children}</SessionContext>;
}

export function useSession(): SessionContextValue {
  const ctx = use(SessionContext);
  if (!ctx) throw new Error('useSession must be used inside SessionProvider');
  return ctx;
}
