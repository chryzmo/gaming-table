import type { ReactNode } from 'react';

/**
 * Full-screen frame for the live table: a slim top bar and a main area that
 * the call (with its control bar) or a pre-session view fills.
 */
export function TableLayout({
  title,
  status,
  start,
  actions,
  notices,
  dock,
  overlay,
  children,
}: {
  title: string;
  /** Short live status, e.g. "Live · 4 at the table". */
  status: ReactNode;
  /** Before the title, e.g. a back link. */
  start?: ReactNode;
  /** Right-hand top-bar controls. */
  actions?: ReactNode;
  /** Connection or other notices shown under the top bar. */
  notices?: ReactNode;
  /** A panel docked beside the main area, e.g. the dice tray. */
  dock?: ReactNode;
  /** Shown over the main area's corner, e.g. a notice of someone's roll. */
  overlay?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="table-screen">
      <header className="table-bar">
        <div className="table-bar-title">
          {start}
          <h1>{title}</h1>
          {status}
        </div>
        {actions && <div className="table-bar-actions">{actions}</div>}
      </header>
      {notices}
      <div className="table-content">
        <div className="table-main">{children}</div>
        {dock}
        {overlay}
      </div>
    </div>
  );
}

/** Live-status chip for the top bar. */
export function LiveStatus({ live, text }: { live: boolean; text: string }) {
  return (
    <span role="status" className="live-status" data-live={live}>
      {text}
    </span>
  );
}
