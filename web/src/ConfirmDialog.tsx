import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';

interface ConfirmDialogProps {
  title: string;
  children: ReactNode;
  /** Without `onConfirm` the dialog only informs, with a single close button. */
  confirmLabel?: string;
  busyLabel?: string;
  /** Performs the action; a rejection shows `errorMessage` and keeps the dialog open. */
  onConfirm?: () => Promise<void>;
  cancelLabel?: string;
  onClose: () => void;
  errorMessage?: string;
  /** Receives focus when the dialog is cancelled. */
  returnFocusTo?: RefObject<HTMLElement | null>;
  danger?: boolean;
}

/** Modal confirmation for consequential actions. Focus starts on Cancel and stays inside. */
export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  busyLabel,
  onConfirm,
  onClose,
  errorMessage = 'That didn’t work. Try again.',
  returnFocusTo,
  danger = false,
  cancelLabel = 'Cancel',
}: ConfirmDialogProps) {
  const titleId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    cancelRef.current?.focus();
  }, []);

  function cancel() {
    onClose();
    requestAnimationFrame(() => returnFocusTo?.current?.focus());
  }

  async function confirm() {
    if (!onConfirm) return;
    setBusy(true);
    setFailed(false);
    try {
      await onConfirm();
    } catch {
      setFailed(true);
      setBusy(false);
    }
  }

  return (
    <div className="backdrop">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="dialog stack"
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !busy) {
            cancel();
            return;
          }
          if (e.key === 'Tab') {
            const buttons = Array.from(
              e.currentTarget.querySelectorAll<HTMLElement>('a[href], button:not(:disabled)'),
            );
            const first = buttons.at(0);
            const last = buttons.at(-1);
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
        {children}
        {failed && (
          <p role="alert" className="error">
            {errorMessage}
          </p>
        )}
        <div className="button-row">
          <button
            ref={cancelRef}
            type="button"
            className="secondary"
            disabled={busy}
            onClick={cancel}
          >
            {cancelLabel}
          </button>
          {onConfirm && (
            <button
              type="button"
              className={danger ? 'danger' : undefined}
              disabled={busy}
              onClick={() => void confirm()}
            >
              {busy ? busyLabel : confirmLabel}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
