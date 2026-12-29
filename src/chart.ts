// Chart detection: a knitting chart is found by its numbered row axis — a
// column of small integers beside the grid, evenly spaced, row 1 at the bottom.
// Pure function over the text model, like detect.ts.
import type { Box, PageText } from './textmodel';

export interface ChartRow { n: number; y: number; h: number }

export interface Chart {
  id: string;
  page: number;
  /** One per row number, lowest number first. y/h span the whole row. */
  rows: ChartRow[];
  /** Which side of the grid the row numbers are on. */
  side: 'left' | 'right';
  /** Inner edge of the row numbers: the grid ends before this x (right side) or starts after it (left side). */
  axisX: number;
  /** The grid's horizontal extent, when a numbered stitch axis (or numbers on both sides) gives it. */
  cols: { x0: number; x1: number } | null;
  /** The rows and their numbers. Without `cols`, the grid's far edge isn't known from text alone. */
  box: Box;
}

interface Num { n: number; x0: number; x1: number; cy: number; h: number }

const MIN_ROWS = 8;

/** Standalone integers in a line: not part of a word, a decimal, or a "1." / "1)" step number. */
function numbers(page: PageText, edge: 'first' | 'last' | 'all'): Num[] {
  const out: Num[] = [];
  for (const l of page.lines) {
    const found: (Num & { start: number; end: number })[] = [];
    for (const m of l.text.matchAll(/(?<![\w.,/])\d{1,3}(?![\w.,)/:%"”'])/g)) {
      const bs = l.boxes.slice(m.index, m.index + m[0].length);
      if (!bs.length) continue;
      const y0 = Math.min(...bs.map(b => b.y)), y1 = Math.max(...bs.map(b => b.y + b.h));
      const x1 = bs[bs.length - 1].x + bs[bs.length - 1].w;
      found.push({ n: Number(m[0]), x0: bs[0].x, x1, cy: (y0 + y1) / 2, h: y1 - y0, start: m.index, end: m.index + m[0].length });
    }
    if (!found.length) continue;
    if (edge === 'all') { out.push(...found); continue; }
    // A row number sits at the end of its line (or the start, for numbers on the left).
    // OCR'd grid squares often fuse onto it ("• • • 21"), so only words beside it disqualify it.
    const f = edge === 'last' ? found[found.length - 1] : found[0];
    const outside = edge === 'last' ? l.text.slice(f.end) : l.text.slice(0, f.start);
    const inside = edge === 'last' ? l.text.slice(0, f.start) : l.text.slice(f.end);
    if (outside.trim() || /[A-Za-z]{2,}/.test(inside)) continue;
    out.push(f);
  }
  return out;
}

/** Largest subset of numbers lying on pos = a + b·n (pos = a centre y or x), refitted by least squares. */
function fitAxis(ns: Num[], pos: (k: Num) => number, minPitch: number, maxPitch: number) {
  let best: Num[] = [], bestB = 0;
  for (let i = 0; i < ns.length; i++) for (let j = i + 1; j < ns.length; j++) {
    const dn = ns[j].n - ns[i].n;
    if (!dn) continue;
    const b = (pos(ns[j]) - pos(ns[i])) / dn;
    if (Math.abs(b) < minPitch || Math.abs(b) > maxPitch) continue;
    const a = pos(ns[i]) - b * ns[i].n;
    const err = (k: Num) => Math.abs(a + b * k.n - pos(k));
    const byN = new Map<number, Num>();
    for (const k of ns) {
      if (err(k) > 0.3 * Math.abs(b)) continue;
      const prev = byN.get(k.n);
      if (!prev || err(k) < err(prev)) byN.set(k.n, k);
    }
    if (byN.size > best.length) { best = [...byN.values()]; bestB = b; }
  }
  if (best.length < 2) return null;
  const xs = best.map(k => k.n), ys = best.map(pos);
  const mx = xs.reduce((s, v) => s + v, 0) / xs.length, my = ys.reduce((s, v) => s + v, 0) / ys.length;
  const sxx = xs.reduce((s, v) => s + (v - mx) ** 2, 0);
  const b = sxx ? xs.reduce((s, v, i) => s + (v - mx) * (ys[i] - my), 0) / sxx : bestB;
  return { a: my - b * mx, b, inliers: best, lo: Math.min(...xs), hi: Math.max(...xs) };
}

/** Group numbers whose centres line up vertically (a column of row numbers). */
function columns(ns: Num[]): Num[][] {
  const groups: { cx: number; items: Num[] }[] = [];
  for (const k of ns) {
    const cx = (k.x0 + k.x1) / 2;
    const g = groups.find(g => Math.abs(g.cx - cx) < 0.8 * k.h);
    if (g) { g.items.push(k); g.cx += (cx - g.cx) / g.items.length; } else groups.push({ cx, items: [k] });
  }
  return groups.map(g => g.items).filter(g => g.length >= MIN_ROWS);
}

interface Axis { side: 'left' | 'right'; rows: ChartRow[]; inner: number; outer: number }

/** Row-number columns on a page: evenly spaced, counting up the page. */
function rowAxes(page: PageText): Axis[] {
  const axes: Axis[] = [];
  for (const side of ['right', 'left'] as const) {
    for (const col of columns(numbers(page, side === 'right' ? 'last' : 'first'))) {
      const medH = col.map(k => k.h).sort((a, b) => a - b)[Math.floor(col.length / 2)];
      const fit = fitAxis(col, k => k.cy, 0.9 * medH, 4 * medH);
      // Row 1 is at the bottom, so the numbers go up the page.
      if (!fit || fit.b >= 0 || fit.inliers.length < MIN_ROWS) continue;
      // One side may only number every other row (RS rows right, WS rows left).
      if (fit.inliers.length < 0.45 * (fit.hi - fit.lo + 1)) continue;
      const pitch = -fit.b;
      const rows: ChartRow[] = [];
      for (let n = fit.lo; n <= fit.hi; n++) rows.push({ n, y: fit.a + fit.b * n - pitch / 2, h: pitch });
      const xs0 = fit.inliers.map(k => k.x0), xs1 = fit.inliers.map(k => k.x1);
      // Lines that are only a number count for both sides; keep that column once, as a right-hand axis.
      const x0 = Math.min(...xs0), x1 = Math.max(...xs1);
      if (axes.some(a => Math.min(a.inner, a.outer) < x1 && Math.max(a.inner, a.outer) > x0)) continue;
      axes.push(side === 'right'
        ? { side, rows, inner: Math.min(...xs0), outer: Math.max(...xs1) }
        : { side, rows, inner: Math.max(...xs1), outer: Math.min(...xs0) });
    }
  }
  return axes;
}

const span = (rows: ChartRow[]) => ({ top: rows[rows.length - 1].y, bottom: rows[0].y + rows[0].h });

export function detectCharts(pages: PageText[]): Chart[] {
  const charts: Chart[] = [];
  for (const page of pages) {
    const axes = rowAxes(page);
    const used = new Set<Axis>();
    let i = 0;
    for (const a of axes) {
      if (used.has(a)) continue;
      used.add(a);
      // Numbers on both sides of one chart: the grid lies between them.
      const sa = span(a.rows);
      const b = axes.find(o => !used.has(o) && o.side !== a.side && span(o.rows).top < sa.bottom && span(o.rows).bottom > sa.top);
      let rows = a.rows, cols: Chart['cols'] = null;
      if (b) {
        used.add(b);
        const byN = new Map([...b.rows, ...a.rows].map(r => [r.n, r]));
        const lo = Math.min(...byN.keys()), hi = Math.max(...byN.keys()), base = a.rows[0];
        rows = [];
        for (let n = lo; n <= hi; n++) rows.push(byN.get(n) ?? { n, y: base.y - (n - base.n) * base.h, h: base.h });
        const [l, r] = a.side === 'left' ? [a, b] : [b, a];
        cols = { x0: l.inner, x1: r.inner };
      }
      const chart: Chart = { id: `p${page.page}c${i++}`, page: page.page, rows, side: a.side, axisX: a.inner, cols, box: { x: 0, y: 0, w: 0, h: 0 } };
      chart.cols ??= stitchAxis(page, chart);
      const { top, bottom } = span(rows);
      const xs = [a.inner, a.outer, ...(b ? [b.inner, b.outer] : []), ...(chart.cols ? [chart.cols.x0, chart.cols.x1] : [])];
      const x0 = Math.min(...xs), x1 = Math.max(...xs);
      // Leave room below for the stitch numbers.
      chart.box = { x: x0, y: top, w: x1 - x0, h: bottom - top + (chart.cols ? 1.5 * rows[0].h : 0) };
      charts.push(chart);
    }
  }
  return charts;
}

/** Stitch numbers along the bottom (or top) of the grid, which give its width. */
function stitchAxis(page: PageText, c: Chart): Chart['cols'] {
  const pitch = c.rows[0].h;
  const { top, bottom } = span(c.rows);
  const gridSide = (k: Num) => (c.side === 'right' ? k.x1 < c.axisX : k.x0 > c.axisX);
  const all = numbers(page, 'all');
  for (const [y0, y1] of [[bottom - 0.3 * pitch, bottom + 2.5 * pitch], [top - 2.5 * pitch, top + 0.3 * pitch]]) {
    const ns = all.filter(k => k.cy > y0 && k.cy < y1 && gridSide(k));
    if (ns.length < 4) continue;
    const fit = fitAxis(ns, k => (k.x0 + k.x1) / 2, 0.5 * pitch, 6 * pitch);
    if (!fit || fit.inliers.length < 4) continue;
    const xa = fit.a + fit.b * fit.lo, xb = fit.a + fit.b * fit.hi, w = Math.abs(fit.b);
    return { x0: Math.min(xa, xb) - w / 2, x1: Math.max(xa, xb) + w / 2 };
  }
  return null;
}

/** The chart (if any) whose rows a point on the page falls in. `gridX` widens a chart to its drawn grid. */
export function chartAt(charts: Chart[], page: number, x: number, y: number, gridX?: (c: Chart) => { x0: number; x1: number } | null): Chart | null {
  return charts.find(c => {
    if (c.page !== page || y < c.box.y || y > c.box.y + c.box.h) return false;
    const g = gridX?.(c);
    const x0 = Math.min(c.box.x, g?.x0 ?? Infinity), x1 = Math.max(c.box.x + c.box.w, g?.x1 ?? -Infinity);
    return x >= x0 && x <= x1;
  }) ?? null;
}
