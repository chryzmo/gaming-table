import {
  AnnotationMode,
  getDocument,
  GlobalWorkerOptions,
  type PDFDocumentProxy,
} from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = workerUrl;

/** An open PDF whose pages are rasterized locally. Only chosen PNGs leave the browser. */
export interface PdfMap {
  pageCount: number;
  /** A small preview of one page (1-based), as a PNG blob. */
  thumbnail: (page: number) => Promise<Blob>;
  /** One page as a PNG file named after the PDF (and the page, if `suffix`). */
  rasterize: (page: number, suffix: boolean) => Promise<File>;
  close: () => Promise<void>;
}

const thumbnailSize = 160;

async function renderPage(
  doc: PDFDocumentProxy,
  pageNumber: number,
  limit: number,
  maxScale: number,
): Promise<Blob> {
  const canvas = document.createElement('canvas');
  try {
    const page = await doc.getPage(pageNumber);
    const size = page.getViewport({ scale: 1 });
    const longest = Math.max(size.width, size.height);
    if (!Number.isFinite(longest) || size.width <= 0 || size.height <= 0) {
      throw new Error('Invalid PDF page size');
    }
    const viewport = page.getViewport({ scale: Math.min(maxScale, limit / longest) });
    canvas.width = Math.min(limit, Math.ceil(viewport.width));
    canvas.height = Math.min(limit, Math.ceil(viewport.height));
    await page.render({ canvas, viewport, annotationMode: AnnotationMode.DISABLE }).promise;
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((image) => {
        if (image) resolve(image);
        else reject(new Error('PNG encoding failed'));
      });
    });
  } finally {
    canvas.width = canvas.height = 0;
  }
}

/** Open a PDF in the browser; throws if it can't be read. */
export async function openPdfMap(file: File, maxDimension: number): Promise<PdfMap> {
  const limit = Math.min(maxDimension, 4096);
  const loading = getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    disableFontFace: true,
    enableXfa: false,
    useWasm: false,
    stopAtErrors: true,
    maxImageSize: 32 * 1024 * 1024,
  });
  try {
    const doc = await loading.promise;
    const base = file.name.replace(/\.pdf$/i, '');
    return {
      pageCount: doc.numPages,
      thumbnail: (page) => renderPage(doc, page, thumbnailSize, 1),
      rasterize: async (page, suffix) => {
        const blob = await renderPage(doc, page, limit, 2);
        const name = suffix ? `${base} page ${String(page)}` : base;
        return new File([blob], `${name}.png`, { type: 'image/png' });
      },
      close: () => loading.destroy(),
    };
  } catch (err) {
    await loading.destroy();
    throw err;
  }
}
