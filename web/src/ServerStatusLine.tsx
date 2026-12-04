import { useEffect, useState } from 'react';
import { fetchServerStatus, type ServerStatus } from './api.ts';

const statusText: Record<ServerStatus, string> = {
  checking: 'Checking server…',
  ok: 'Server is running',
  unavailable: 'Server is running, but its database is unavailable',
  unreachable: 'Server is unreachable',
};

/** Shows whether the server and its database are healthy. */
export function ServerStatusLine() {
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
    <p role="status" className="status" data-status={status}>
      {statusText[status]}
    </p>
  );
}
