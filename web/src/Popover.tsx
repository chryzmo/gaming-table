import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';

/**
 * A button that shows and hides a small panel below it. Escape or a click
 * outside closes it; focus returns to the button on Escape.
 */
export function Popover({
  label,
  buttonContent,
  buttonClassName = 'secondary',
  align = 'end',
  buttonRef: givenButtonRef,
  children,
}: {
  /** Accessible name of the toggle button. */
  label: string;
  buttonContent: ReactNode;
  buttonClassName?: string;
  align?: 'start' | 'end';
  /** Lets the caller return focus to the toggle button later. */
  buttonRef?: RefObject<HTMLButtonElement | null>;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const ownButtonRef = useRef<HTMLButtonElement>(null);
  const buttonRef = givenButtonRef ?? ownButtonRef;

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [open]);

  const close = () => {
    setOpen(false);
  };

  return (
    <div
      ref={rootRef}
      className="popover-root"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation();
          setOpen(false);
          buttonRef.current?.focus();
        }
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        className={buttonClassName}
        aria-label={label}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          setOpen((o) => !o);
        }}
      >
        {buttonContent}
      </button>
      <div id={id} className="popover" data-align={align} hidden={!open}>
        {open && children(close)}
      </div>
    </div>
  );
}
