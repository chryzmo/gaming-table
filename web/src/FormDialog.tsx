import { useId, type ReactNode, type RefObject } from 'react';

/** A small modal form; focus starts in it, stays inside and returns on cancel. */
export function FormDialog({
  title,
  submitLabel,
  busyLabel,
  busy,
  canSubmit,
  error,
  onSubmit,
  onCancel,
  returnFocusTo,
  children,
}: {
  title: string;
  submitLabel: string;
  busyLabel: string;
  busy: boolean;
  canSubmit: boolean;
  error: string | null;
  onSubmit: () => void;
  onCancel: () => void;
  returnFocusTo: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  const titleId = useId();
  const cancel = () => {
    onCancel();
    requestAnimationFrame(() => returnFocusTo.current?.focus());
  };
  return (
    <div className="backdrop">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="dialog wide stack"
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !busy) {
            e.stopPropagation();
            cancel();
            return;
          }
          if (e.key === 'Tab') {
            const items = Array.from(
              e.currentTarget.querySelectorAll<HTMLElement>(
                'button:not(:disabled), input:not(:disabled), select, [tabindex="0"]',
              ),
            );
            const first = items.at(0);
            const last = items.at(-1);
            if (e.shiftKey && document.activeElement === first) {
              e.preventDefault();
              last?.focus();
            } else if (!e.shiftKey && document.activeElement === last) {
              e.preventDefault();
              first?.focus();
            }
          }
        }}
      >
        <h2 id={titleId}>{title}</h2>
        <form
          className="stack"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (canSubmit && !busy) onSubmit();
          }}
        >
          {children}
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <div className="button-row">
            <button type="button" className="secondary" disabled={busy} onClick={cancel}>
              Cancel
            </button>
            <button type="submit" disabled={busy || !canSubmit}>
              {busy ? busyLabel : submitLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
