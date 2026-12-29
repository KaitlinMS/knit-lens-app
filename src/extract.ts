import { estimateWidths, type Run } from './textmodel';

// Minimal structural types so this works with both the browser and node builds of pdf.js.
interface PdfTextItem { str: string; transform: number[]; width: number; height: number; fontName?: string }

/** Glyph advances for a string in a given PDF font, or null if the font isn't available. */
export type Measure = (fontName: string, text: string) => number[] | null;
interface PdfPageLike {
  getViewport(o: { scale: number }): { width: number; height: number; transform: number[] };
  getTextContent(): Promise<{ items: unknown[] }>;
}

function mul(m1: number[], m2: number[]): number[] {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

/**
 * Some PDFs draw the space after a comma by nudging the next glyph instead of
 * putting a space in the text (`178,195,232` shows as "178, 195, 232"), and
 * pdf.js leaves those nudges out of the run's width. When the next text on the
 * line starts far enough away to fit them, widen the run by a space after each
 * such comma, so the characters past them line up.
 */
function addMissingSpaces(runs: (Run & { space: number })[]): void {
  for (const r of runs) {
    const slots = [...r.text].flatMap((c, i) => /[,;]/.test(c) && i + 1 < r.text.length && !/\s/.test(r.text[i + 1]) ? [i] : []);
    if (!slots.length) continue;
    const add = slots.length * r.space;
    const next = runs
      .filter(o => o !== r && Math.abs(o.y - r.y) < 0.3 * r.h && o.x > r.x)
      .sort((a, b) => a.x - b.x)[0];
    if (next && next.x - (r.x + r.w) < 0.9 * add) continue;
    const base = r.widths ?? estimateWidths(r.text);
    const total = base.reduce((a, b) => a + b, 0) || 1;
    r.widths = base.map((w, i) => w * r.w / total + (slots.includes(i) ? add / slots.length : 0));
    r.w += add;
  }
}

/** Text runs from the PDF's own text layer, in scale-1 top-left page coordinates. */
export async function pdfRuns(page: PdfPageLike, measure?: Measure): Promise<{ runs: Run[]; width: number; height: number }> {
  const vp = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const runs: (Run & { space: number })[] = [];
  for (const raw of content.items) {
    const it = raw as PdfTextItem;
    if (typeof it.str !== 'string' || !it.str.trim()) continue;
    const tx = mul(vp.transform, it.transform);
    const h = Math.hypot(tx[2], tx[3]);
    if (!h) continue;
    if (Math.abs(tx[1]) > 0.01 * h || Math.abs(tx[2]) > 0.01 * h) continue; // rotated text
    const widths = measure && it.fontName ? measure(it.fontName, it.str) ?? undefined : undefined;
    const space = (measure && it.fontName ? measure(it.fontName, ' ')?.[0] : undefined) ?? estimateWidths(' ')[0];
    runs.push({ text: it.str, x: tx[4], y: tx[5] - h * 0.85, w: it.width, h, widths, space: space * h / 100 });
  }
  addMissingSpaces(runs);
  return { runs, width: vp.width, height: vp.height };
}

export interface OcrWord { text: string; bbox: { x0: number; y0: number; x1: number; y1: number }; confidence: number }

/** Convert OCR words (in rendered-image pixels) to runs in page units. */
export function ocrRuns(words: OcrWord[], scale: number): Run[] {
  return words
    // Numbers matter most here, so keep low-confidence words that contain digits.
    .filter(w => w.text.trim() && (w.confidence > 15 || /\d/.test(w.text)))
    .map(w => ({
      text: w.text,
      x: w.bbox.x0 / scale,
      y: w.bbox.y0 / scale,
      w: (w.bbox.x1 - w.bbox.x0) / scale,
      h: (w.bbox.y1 - w.bbox.y0) / scale,
      conf: w.confidence,
    }));
}

/** Pull every word out of a tesseract.js result (blocks → paragraphs → lines → words). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function tesseractWords(data: any): OcrWord[] {
  const out: OcrWord[] = [];
  for (const b of data?.blocks ?? [])
    for (const p of b.paragraphs ?? [])
      for (const l of p.lines ?? [])
        for (const w of l.words ?? []) out.push({ text: w.text, bbox: w.bbox, confidence: w.confidence });
  return out;
}
