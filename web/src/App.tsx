import type { ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router';
import { CampaignPage } from './CampaignPage.tsx';
import { CampaignsPage } from './CampaignsPage.tsx';
import { DMLayout } from './DMLayout.tsx';
import { DMTablePage } from './DMTablePage.tsx';
import { JoinPage } from './JoinPage.tsx';
import { LibraryPage } from './LibraryPage.tsx';
import { LoginPage } from './LoginPage.tsx';
import { PlayPage } from './PlayPage.tsx';
import { ScenesPage } from './ScenesPage.tsx';
import { SessionProvider, useSession } from './session.tsx';

/** Renders children only for a signed-in DM; otherwise redirects to sign-in. */
export function RequireDM({ children }: { children: ReactNode }) {
  const { state } = useSession();
  const location = useLocation();
  if (state.status === 'loading') {
    return (
      <main className="shell" aria-busy="true">
        <p>Loading…</p>
      </main>
    );
  }
  if (state.status === 'error') {
    return (
      <main className="shell">
        <p role="alert" className="error">
          Can’t reach the server. Check your connection and reload the page.
        </p>
      </main>
    );
  }
  if (state.status === 'signed-out') {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }
  return children;
}

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/join" element={<JoinPage />} />
      <Route path="/play/:campaignId" element={<PlayPage />} />
      <Route
        path="/campaigns/:id/table"
        element={
          <RequireDM>
            <DMTablePage />
          </RequireDM>
        }
      />
      <Route
        path="/campaigns/:id/scenes"
        element={
          <RequireDM>
            <ScenesPage />
          </RequireDM>
        }
      />
      <Route
        element={
          <RequireDM>
            <DMLayout />
          </RequireDM>
        }
      >
        <Route index element={<CampaignsPage />} />
        <Route path="campaigns/:id" element={<CampaignPage />} />
        <Route path="library" element={<LibraryPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <SessionProvider>
        <AppRoutes />
      </SessionProvider>
    </BrowserRouter>
  );
}
