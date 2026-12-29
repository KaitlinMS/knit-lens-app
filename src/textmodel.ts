// One text model for every source (pdf.js text layer or OCR). All coordinates
// are in PDF units at scale 1, top-left origin, so overlays scale with zoom.

export interface Box { x: number; y: number; w: number; h: number }

/** A run of text with a bounding box — a pdf.js text item or an OCR word. */
export interface Run { text: string; x: number; y: number; w: number; h: number; /** Relative glyph advances, if known. */ widths?: number[]; /** OCR confidence 0–100 (text layer = 100). */ conf?: number }

/** A horizontal segment of text: runs on one baseline with no big gap between them. */
export interface Line {
  id: string;
  page: number;
  text: string;
  /** One box per character in `text`. */
  boxes: Box[];
  bbox: Box;
  /** Index of the baseline row on the page — segments in the same row share it. */
  row: number;
  /** Average OCR confidence (100 for real PDF text). */
  conf: number;
}

export interface PageText {
  page: number;
  width: number;
  height: number;
  source: 'pdf' | 'ocr';
  lines: Line[];
}

// Helvetica advance widths (per 1000 em) for printable ASCII, starting at space.
const HELV = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
/** Estimated glyph advances in the same units as a 100px canvas measurement. */
export function estimateWidths(text: string): number[] {
  return [...text].map(c => charWidth(c) / 10);
}

function charWidth(c: string): number {
  const code = c.charCodeAt(0);
  if (code >= 32 && code < 32 + HELV.length) return HELV[code - 32];
  if (/[’‘”“″]/.test(c)) return 278;
  return 556;
}

export function unionBox(boxes: Box[]): Box {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const b of boxes) {
    if (b.w <= 0 && b.h <= 0) continue;
    x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h);
  }
  if (x0 === Infinity) return { x: 0, y: 0, w: 0, h: 0 };
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * Group runs into baseline rows, then split each row into segments wherever
 * there's a large horizontal gap (columns, table cells, glossary grids).
 */
export function buildLines(page: number, runs: Run[]): Line[] {
  const rs = runs
    .filter(r => r.text.trim().length > 0 && r.w > 0 && r.h > 0)
    .map(r => ({ ...r, cy: r.y + r.h / 2 }));
  rs.sort((a, b) => a.cy - b.cy || a.x - b.x);

  // Cluster by vertical centre. OCR boxes vary a lot in height (bold, ascenders,
  // punctuation), so compare against the row's running centre and median height.
  type R = typeof rs[number];
  const rows: { items: R[]; cy: number; hs: number[] }[] = [];
  const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  for (const r of rs) {
    const row = rows[rows.length - 1];
    if (row) {
      const h = Math.min(median(row.hs), r.h);
      if (Math.abs(r.cy - row.cy) <= 0.5 * h + 1) {
        row.items.push(r); row.hs.push(r.h);
        row.cy = row.items.reduce((s, x) => s + x.cy, 0) / row.items.length;
        continue;
      }
    }
    rows.push({ items: [r], cy: r.cy, hs: [r.h] });
  }

  const lines: Line[] = [];
  rows.forEach(({ items: row }, rowIdx) => {
    row.sort((a, b) => a.x - b.x);
    let seg: R[] = [];
    const flush = () => {
      if (!seg.length) return;
      lines.push(makeLine(page, rowIdx, lines.length, seg));
      seg = [];
    };
    for (const r of row) {
      const prev = seg[seg.length - 1];
      if (prev) {
        const gap = r.x - (prev.x + prev.w);
        const h = Math.max(prev.h, r.h);
        if (gap > 1.1 * h) flush();
      }
      seg.push(r);
    }
    flush();
  });
  return lines;
}

function makeLine(page: number, row: number, idx: number, runs: Run[]): Line {
  let text = '';
  const boxes: Box[] = [];
  let prev: Run | null = null;
  for (const r of runs) {
    if (prev) {
      const gap = r.x - (prev.x + prev.w);
      const needSpace = gap > 0.18 * Math.max(prev.h, r.h) && !/\s$/.test(text) && !/^\s/.test(r.text);
      if (needSpace) {
        text += ' ';
        boxes.push({ x: prev.x + prev.w, y: Math.min(prev.y, r.y), w: Math.max(0, gap), h: Math.max(prev.h, r.h) });
      }
    }
    // Split the run's width by typical proportional glyph widths, so narrow
    // characters like ":" and "[" don't throw off the digits around them.
    const ws = r.widths && r.widths.length === r.text.length ? r.widths : [...r.text].map(charWidth);
    const total = ws.reduce((a, b) => a + b, 0) || 1;
    let cx = r.x;
    for (const w of ws) {
      const cw = (w / total) * r.w;
      boxes.push({ x: cx, y: r.y, w: cw, h: r.h });
      cx += cw;
    }
    text += r.text;
    prev = r;
  }
  // Trim but keep boxes aligned.
  const lead = text.length - text.trimStart().length;
  const trail = text.length - text.trimEnd().length;
  text = text.slice(lead, text.length - trail);
  const b = boxes.slice(lead, boxes.length - trail);
  const n = runs.reduce((a, r) => a + r.text.length, 0) || 1;
  const conf = runs.reduce((a, r) => a + (r.conf ?? 100) * r.text.length, 0) / n;
  return { id: `p${page}l${idx}`, page, row, text, boxes: b, bbox: unionBox(b), conf };
}

/**
 * Chain lines into "flows" so a phrase that wraps (e.g. "56 (64, 72,\n80)")
 * can be matched. A line continues into the next line directly below it in
 * the same column, or into the next segment on its row when it leaves a
 * bracket open (wide justified spacing splits "180 (200, 240,      352)").
 */
export interface Flow { text: string; map: { line: Line; ch: number }[] }

export function buildFlows(lines: Line[]): Flow[] {
  const used = new Set<Line>();
  const sorted = [...lines].sort((a, b) => a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x);
  // The rest of an open bracket on the same row: starts with a number and closes before it opens.
  const rightOf = new Map<Line, Line>();
  for (const l of sorted) {
    if (l.text.search(/[(\[{][^)\]}]*$/) < 0) continue;
    const h = l.bbox.h;
    const r = sorted
      .filter(o => o.row === l.row && o.bbox.x > l.bbox.x + l.bbox.w
        && o.bbox.x - (l.bbox.x + l.bbox.w) < 8 * h && Math.abs(o.bbox.h - h) < 0.35 * h)
      .sort((a, b) => a.bbox.x - b.bbox.x)[0];
    if (r && /^[\d\-–][^(\[{]*[)\]}]/.test(r.text)) rightOf.set(l, r);
  }
  const reserved = new Set(rightOf.values());
  const flows: Flow[] = [];
  for (const start of sorted) {
    if (used.has(start)) continue;
    const chain: Line[] = [start];
    used.add(start);
    let cur = start, rowStart = start;
    for (;;) {
      const h = cur.bbox.h;
      const next = sorted.find(l => !used.has(l) && !reserved.has(l)
        && l.bbox.y > cur.bbox.y + 0.5 * h
        && l.bbox.y - (cur.bbox.y + cur.bbox.h) < 0.9 * h
        && Math.abs(l.bbox.h - h) < 0.35 * h
        && Math.abs(l.bbox.x - rowStart.bbox.x) < 2.5 * h);
      const right = rightOf.get(cur);
      if (!next && right && !used.has(right)) { chain.push(right); used.add(right); cur = right; continue; }
      if (!next) break;
      chain.push(next); used.add(next); cur = rowStart = next;
    }
    let text = '';
    const map: Flow['map'] = [];
    chain.forEach((l, i) => {
      if (i > 0) { text += ' '; map.push({ line: l, ch: -1 }); }
      for (let c = 0; c < l.text.length; c++) map.push({ line: l, ch: c });
      text += l.text;
    });
    flows.push({ text, map });
  }
  return flows;
}

/** Boxes for a [start, end) range of a flow, merged per line. */
export function flowRangeBoxes(flow: Flow, start: number, end: number): Box[] {
  const byLine = new Map<Line, Box[]>();
  for (let i = start; i < end; i++) {
    const m = flow.map[i];
    if (!m || m.ch < 0) continue;
    const arr = byLine.get(m.line) ?? [];
    arr.push(m.line.boxes[m.ch]);
    byLine.set(m.line, arr);
  }
  return [...byLine.values()].map(unionBox);
}

export function lineRangeBox(line: Line, start: number, end: number): Box {
  return unionBox(line.boxes.slice(start, end));
}
