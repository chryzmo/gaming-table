import { useEffect, useRef, useState } from 'react';
import { maxFolderNameChars } from './api.ts';
import { FormDialog } from './FormDialog.tsx';
import type { PdfMap } from './pdfMap.ts';

/** Most pages one PDF can contribute at a time. */
export const maxPickedPages = 20;

/** The folder a multipage PDF's maps go into: its file name without ".pdf". */
export function pdfFolderName(filename: string): string {
  const base = filename.replace(/\.pdf$/i, '').trim();
  return Array.from(base).slice(0, maxFolderNameChars).join('').trim() || 'PDF maps';
}

function Thumbnail({ pdf, page }: { pdf: PdfMap; page: number }) {
  const holder = useRef<HTMLSpanElement>(null);
  const [src, setSrc] = useState<string | null>(null);

  // Pages are drawn only once scrolled into view, so a long PDF stays quick.
  useEffect(() => {
    const el = holder.current;
    if (!el) return;
    let url: string | null = null;
    let cancelled = false;
    const draw = () => {
      pdf.thumbnail(page).then(
        (blob) => {
          if (cancelled) return;
          url = URL.createObjectURL(blob);
          setSrc(url);
        },
        () => undefined,
      );
    };
    if (typeof IntersectionObserver === 'undefined') {
      draw();
      return () => {
        cancelled = true;
        if (url) URL.revokeObjectURL(url);
      };
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        observer.disconnect();
        draw();
      }
    });
    observer.observe(el);
    return () => {
      cancelled = true;
      observer.disconnect();
      if (url) URL.revokeObjectURL(url);
    };
  }, [pdf, page]);

  return (
    <span ref={holder} className="pdf-thumb">
      {src && <img src={src} alt="" draggable={false} />}
    </span>
  );
}

/**
 * Asks which pages of a multipage PDF to import. Each chosen page becomes its
 * own map.
 */
export function PdfPagePicker({
  name,
  pdf,
  onChoose,
  onCancel,
  returnFocusTo,
}: {
  name: string;
  pdf: PdfMap;
  /** `intoFolder`: put the maps in a folder named after the file. */
  onChoose: (pages: number[], intoFolder: boolean) => void;
  onCancel: () => void;
  returnFocusTo: React.RefObject<HTMLElement | null>;
}) {
  const [picked, setPicked] = useState<number[]>([]);
  const [intoFolder, setIntoFolder] = useState(true);
  const pages = Array.from({ length: pdf.pageCount }, (_, i) => i + 1);
  const full = picked.length >= maxPickedPages;

  const toggle = (page: number) => {
    setPicked((p) => {
      if (p.includes(page)) return p.filter((x) => x !== page);
      return p.length >= maxPickedPages ? p : [...p, page];
    });
  };

  return (
    <FormDialog
      title={`Choose pages from ${name}`}
      submitLabel={picked.length > 1 ? `Import ${String(picked.length)} maps` : 'Import map'}
      busyLabel="Importing…"
      busy={false}
      canSubmit={picked.length > 0}
      error={null}
      onSubmit={() => {
        onChoose(
          [...picked].sort((a, b) => a - b),
          intoFolder && picked.length > 1,
        );
      }}
      onCancel={onCancel}
      returnFocusTo={returnFocusTo}
    >
      <p className="hint">
        This PDF has {pdf.pageCount} pages. Each page you choose is imported as its own map (up to{' '}
        {maxPickedPages} at a time).
      </p>
      <ul className="pdf-pages" aria-label="Pages">
        {pages.map((page) => {
          const checked = picked.includes(page);
          return (
            <li key={page}>
              <label data-checked={checked || undefined}>
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={!checked && full}
                  onChange={() => {
                    toggle(page);
                  }}
                />
                <Thumbnail pdf={pdf} page={page} />
                <span>Page {page}</span>
              </label>
            </li>
          );
        })}
      </ul>
      {picked.length > 1 && (
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={intoFolder}
            onChange={(e) => {
              setIntoFolder(e.target.checked);
            }}
          />
          Put the maps in a folder named “{pdfFolderName(name)}”
        </label>
      )}
    </FormDialog>
  );
}
