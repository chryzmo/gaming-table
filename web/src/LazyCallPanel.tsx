import { lazy, Suspense } from 'react';

// The call client (livekit-client) is most of the bundle; load it only once
// someone is admitted, so the invitation and waiting room stay light.
const CallPanel = lazy(() =>
  import('./ConversationView.tsx').then((m) => ({ default: m.CallPanel })),
);

export function LazyCallPanel(props: { campaignId: string; active: boolean }) {
  return (
    <Suspense
      fallback={
        <p role="status" className="hint">
          Joining voice and video…
        </p>
      }
    >
      <CallPanel {...props} />
    </Suspense>
  );
}
