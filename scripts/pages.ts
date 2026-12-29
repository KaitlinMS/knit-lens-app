// Load every page of a fixture as text: the PDF text layer, or OCR (cached in .ocr-cache) for image-only pages.
import { readFileSync, existsSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, basename } from 'node:path';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createWorker } from 'tesseract.js';
import { buildLines, type PageText } from '../src/textmodel';
import { pdfRuns, ocrRuns, tesseractWords, type OcrWord } from '../src/extract';

const OCR_SCALE = 2.5;
export const root = new URL('..', import.meta.url).pathname;
const cacheDir = join(root, '.ocr-cache');
mkdirSync(cacheDir, { recursive: true });

let worker: Awaited<ReturnType<typeof createWorker>> | null = null;

async function ocrPage(file: string, pageNo: number): Promise<OcrWord[]> {
  const key = join(cacheDir, `${basename(file)}-${pageNo}.json`);
  if (existsSync(key)) return JSON.parse(readFileSync(key, 'utf8'));
  const tmp = join(cacheDir, `tmp-${pageNo}`);
  execFileSync('pdftoppm', ['-f', String(pageNo), '-l', String(pageNo), '-r', String(72 * OCR_SCALE), '-png', '-singlefile', file, tmp]);
  worker ??= await createWorker('eng');
  const { data } = await worker.recognize(`${tmp}.png`, {}, { blocks: true });
  rmSync(`${tmp}.png`);
  const words = tesseractWords(data);
  writeFileSync(key, JSON.stringify(words));
  return words;
}

export async function loadPages(file: string): Promise<PageText[]> {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(file)), verbosity: 0 }).promise;
  const pages: PageText[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const { runs, width, height } = await pdfRuns(page);
    const chars = runs.reduce((s, r) => s + r.text.trim().length, 0);
    if (chars >= 30) {
      pages.push({ page: n, width, height, source: 'pdf', lines: buildLines(n, runs) });
    } else {
      const words = await ocrPage(file, n);
      pages.push({ page: n, width, height, source: 'ocr', lines: buildLines(n, ocrRuns(words, OCR_SCALE)) });
    }
  }
  return pages;
}

export async function closeOcr() {
  await (worker as { terminate(): Promise<unknown> } | null)?.terminate();
}
