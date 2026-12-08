import { lazy, Suspense, type ReactNode } from 'react';

// The call client (livekit-client) is most of the bundle; load it only once
// someone is admitted, so the invitation and waiting room stay light.
const CallPanel = lazy(() =>
  import('./ConversationView.tsx').then((m) => ({ default: m.CallPanel })),
);

export function LazyCallPanel(props: {
  campaignId: string;
  active: boolean;
  onLeave?: () => void;
  stage?: ReactNode;
}) {
  return (
    <Suspense
      fallback={
        <div className="conversation">
          <p role="status" className="hint call-loading">
            Joining voice and video…
          </p>
        </div>
      }
    >
      <CallPanel {...props} />
    </Suspense>
  );
}
