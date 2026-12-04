import { useEffect, useState } from 'react';
import { fetchServerStatus, type ServerStatus } from './api.ts';

const statusText: Record<ServerStatus, string> = {
  checking: 'Checking server…',
  ok: 'Server is running',
  unavailable: 'Server is running, but its database is unavailable',
  unreachable: 'Server is unreachable',
};

export function App() {
  const [status, setStatus] = useState<ServerStatus>('checking');

  useEffect(() => {
    const controller = new AbortController();
    fetchServerStatus(controller.signal).then(setStatus, () => {
      // Aborted on unmount; nothing to update.
    });
    return () => {
      controller.abort();
    };
  }, []);

  return (
    <main className="shell">
      <h1>Gaming Table</h1>
      <p>A video-first virtual tabletop for casual groups. Features arrive in upcoming releases.</p>
      <p role="status" className="status" data-status={status}>
        {statusText[status]}
      </p>
    </main>
  );
}
