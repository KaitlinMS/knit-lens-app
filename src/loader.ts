import * as pdfjsLib from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { createWorker, type Worker as TessWorker } from 'tesseract.js';
import { buildLines, type PageText } from './textmodel';
import { pdfRuns, ocrRuns, tesseractWords, type Measure } from './extract';
import { ocrCache } from './store';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

export type PdfDoc = pdfjsLib.PDFDocumentProxy;
export const OCR_SCALE = 2.5;
const MIN_TEXT_CHARS = 30;

export async function openPdf(buf: ArrayBuffer): Promise<PdfDoc> {
  // pdf.js transfers the buffer to its worker, so hand it a copy.
  return pdfjsLib.getDocument({ data: new Uint8Array(buf.slice(0)) }).promise;
}

// pdf.js registers each embedded PDF font with the browser (under the same name
// text items report) once a page using it has rendered. Measuring with those
// fonts gives exact character positions inside a text run.
const mctx = document.createElement('canvas').getContext('2d')!;
const fontReady = new Map<string, boolean>();
export const measureGlyphs: Measure = (fontName, text) => {
  let ok = fontReady.get(fontName);
  if (!ok) {
    ok = [...document.fonts].some(f => f.family.replace(/"/g, '') === fontName && f.status === 'loaded');
    if (ok) fontReady.set(fontName, true);
  }
  if (!ok) return null;
  mctx.font = `100px "${fontName}"`;
  return [...text].map(c => mctx.measureText(c).width);
};

/** Re-read one page's text layer with exact glyph widths (call after it has rendered). */
export async function refinePage(doc: PdfDoc, n: number): Promise<PageText> {
  const page = await doc.getPage(n);
  const { runs, width, height } = await pdfRuns(page, measureGlyphs);
  return { page: n, width, height, source: 'pdf', lines: buildLines(n, runs) };
}

/** Text-layer pass. Pages without real text are returned as null for OCR. */
export async function readTextLayer(doc: PdfDoc): Promise<(PageText | null)[]> {
  const out: (PageText | null)[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const { runs, width, height } = await pdfRuns(page);
    const chars = runs.reduce((s, r) => s + r.text.trim().length, 0);
    out.push(chars >= MIN_TEXT_CHARS ? { page: n, width, height, source: 'pdf', lines: buildLines(n, runs) } : null);
  }
  return out;
}

let tess: Promise<TessWorker> | null = null;

/** OCR one page (cached per pattern). */
export async function ocrPage(doc: PdfDoc, patternId: string, n: number): Promise<PageText> {
  const page = await doc.getPage(n);
  const vp1 = page.getViewport({ scale: 1 });
  let words = await ocrCache.get(patternId, n);
  if (!words) {
    const vp = page.getViewport({ scale: OCR_SCALE });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(vp.width);
    canvas.height = Math.ceil(vp.height);
    await page.render({ canvas, viewport: vp }).promise;
    tess ??= createWorker('eng');
    const worker = await tess;
    const { data } = await worker.recognize(canvas, {}, { blocks: true });
    words = tesseractWords(data);
    await ocrCache.set(patternId, n, words);
  }
  return { page: n, width: vp1.width, height: vp1.height, source: 'ocr', lines: buildLines(n, ocrRuns(words, OCR_SCALE)) };
}
