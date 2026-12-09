import { AnnotationMode, getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = workerUrl;

/** Rasterize the first page locally. Only the resulting PNG leaves the browser. */
export async function rasterizePdfMap(file: File, maxDimension: number): Promise<File> {
  const limit = Math.min(maxDimension, 4096);
  const loading = getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    disableFontFace: true,
    enableXfa: false,
    useWasm: false,
    stopAtErrors: true,
    maxImageSize: 32 * 1024 * 1024,
  });
  const canvas = document.createElement('canvas');
  try {
    const doc = await loading.promise;
    const page = await doc.getPage(1);
    const size = page.getViewport({ scale: 1 });
    const longest = Math.max(size.width, size.height);
    if (!Number.isFinite(longest) || size.width <= 0 || size.height <= 0) {
      throw new Error('Invalid PDF page size');
    }
    const viewport = page.getViewport({ scale: Math.min(2, limit / longest) });
    canvas.width = Math.min(limit, Math.ceil(viewport.width));
    canvas.height = Math.min(limit, Math.ceil(viewport.height));
    await page.render({ canvas, viewport, annotationMode: AnnotationMode.DISABLE }).promise;
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((image) => {
        if (image) resolve(image);
        else reject(new Error('PNG encoding failed'));
      });
    });
    return new File([blob], `${file.name.replace(/\.pdf$/i, '')}.png`, { type: 'image/png' });
  } finally {
    canvas.width = canvas.height = 0;
    await loading.destroy();
  }
}
