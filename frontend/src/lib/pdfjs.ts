// Use PDF.js's "legacy" build: it ships polyfills for newer JS built-ins (for
// example Uint8Array.prototype.toHex) that the modern build assumes, so the
// viewer keeps working in browsers a little behind the bleeding edge.
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export { pdfjsLib };

export type PdfJsDocument = Awaited<ReturnType<typeof pdfjsLib.getDocument>['promise']>;
export type PdfJsPage = Awaited<ReturnType<PdfJsDocument['getPage']>>;

/** Load a PDF.js document from a copy of the bytes (PDF.js may transfer the buffer). */
export function loadPdfJsDocument(bytes: ArrayBuffer | Uint8Array): Promise<PdfJsDocument> {
  const copy = bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes.slice(0));
  return pdfjsLib.getDocument({ data: copy }).promise;
}

/** Render a PDF.js page to an offscreen canvas at the requested scale (rotation in degrees CW). */
export async function renderPageToCanvas(page: PdfJsPage, scale: number, rotation?: number): Promise<HTMLCanvasElement> {
  const viewport = page.getViewport({ scale, ...(rotation !== undefined ? { rotation } : {}) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(viewport.width));
  canvas.height = Math.max(1, Math.ceil(viewport.height));
  await page.render({ canvas, viewport }).promise;
  return canvas;
}

export function normalizeRotation(deg: number): number {
  return ((Math.round(deg / 90) * 90) % 360 + 360) % 360;
}
