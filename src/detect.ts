import { buildFlows, flowRangeBoxes, unionBox, type Box, type Line, type PageText } from './textmodel';

export interface SizeInfo { count: number; labels: string[]; source: string }

export interface SizeValue { text: string; boxes: Box[] }

/** An inline multi-size group like `57 (63, 72, 81)` or `79[83:87:91:95:99]`. */
export interface Group { id: string; page: number; values: SizeValue[]; context: string; /** Text right after the group, e.g. "] rows." */ after: string }

/** A line that only applies to one size, like `M: k1, m1, k around to end.` */
export interface PrefixLine { id: string; page: number; sizeIndex: number; box: Box; text: string }

/** One cell of a size table, assigned to a size column. */
export interface TableCell { sizeIndex: number; box: Box; text: string }
export interface Table { id: string; page: number; header: { label: string; sizeIndex: number; box: Box }[]; cells: TableCell[]; bbox: Box }

export interface Detection {
  sizes: SizeInfo;
  groups: Group[];
  prefixLines: PrefixLine[];
  tables: Table[];
  /** Raw group candidates of all lengths, for diagnostics. */
  candidateCounts: Record<number, number>;
}

// ---------------------------------------------------------------- inline groups

const NUM = String.raw`\d+(?:\.\d+)?(?:\/\d+)?[½¼¾⅛]?`;
const UNIT = String.raw`(?:\s?(?:cm|mm|in|"|”|″|''|%))?`;
// A lone dash stands for a size the step doesn't apply to: `- (1, 3, 2, 1, -)`.
const DASH = String.raw`[-–](?![\w.])`;
const VAL = `(?:${NUM}${UNIT}|${DASH})`;
const SEP = String.raw`\s*[,:;\/]\s*`;
// The bracket can be split into several back to back: `30 (34, 38)(42, 46)"`.
// A stray comma before the closing bracket (`48,)`) is a typo, not a value.
const CLOSE = String.raw`\s*,?\s*[\)\]\}]`;
const BRACKETS = String.raw`[\(\[\{]\s*${VAL}(?:${SEP}${VAL})+${CLOSE}(?:\s*[\(\[\{]\s*${VAL}(?:${SEP}${VAL})*${CLOSE})*`;
// The first value can be stuck to its stitch: `p12 (12, 14, 16)`.
const GROUP_RE = new RegExp(String.raw`(?<![\d.]|[A-Za-z]{3})(${VAL})\s*,?\s*(${BRACKETS})`, 'g');
const VAL_RE = new RegExp(`${NUM}|${DASH}`, 'g');

interface RawGroup { page: number; flowText: string; values: { start: number; end: number; text: string }[]; flow: ReturnType<typeof buildFlows>[number] }

function findRawGroups(pages: PageText[]): RawGroup[] {
  const out: RawGroup[] = [];
  for (const p of pages) {
    for (const flow of buildFlows(p.lines)) {
      GROUP_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = GROUP_RE.exec(flow.text))) {
        const values: RawGroup['values'] = [];
        const first = m[1].match(new RegExp(`${NUM}|${DASH}`))!;
        const s0 = m.index + (first.index ?? 0);
        values.push({ start: s0, end: s0 + first[0].length, text: first[0] });
        const innerStart = m.index + m[0].length - m[2].length;
        VAL_RE.lastIndex = 0;
        let v: RegExpExecArray | null;
        while ((v = VAL_RE.exec(m[2]))) {
          values.push({ start: innerStart + v.index, end: innerStart + v.index + v[0].length, text: v[0] });
        }
        out.push({ page: p.page, flowText: flow.text, values, flow });
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------- size labels

/** `S (7"/17.75cm) M (8"/20.25cm) L (9"...) XL (10"...)` */
function labelsFromMeasurementLine(pages: PageText[]): string[][] {
  const res: string[][] = [];
  const re = /(?:^|[\s)])([A-Z][A-Za-z0-9]{0,3})\s*\(\s*\d/g;
  for (const p of pages) for (const f of buildFlows(p.lines)) {
    const labels = [...f.text.matchAll(re)].map(m => m[1]);
    if (labels.length >= 3 && new Set(labels).size === labels.length) res.push(labels);
  }
  return res;
}

/** `Sizes: newborn, (3 months, 6-9 months, 12-18 months, 2-3 years, 4 years)` */
function labelsFromSizesLine(pages: PageText[]): string[][] {
  const res: string[][] = [];
  for (const p of pages) for (const f of buildFlows(p.lines)) {
    const m = f.text.match(/\bsizes?\s*[:\-–]\s*([^()]+?)\s*,?\s*\(([^)]+)\)/i);
    if (!m) continue;
    const labels = [m[1], ...m[2].split(/\s*,\s*/)].map(s => s.trim()).filter(Boolean);
    if (labels.length >= 3) res.push(labels);
  }
  return res;
}

/** A run of lines like `S: …`, `M: …`, `L: …`, `XL: …` (or `Size 1: …`) names the sizes too. */
function labelsFromPrefixRuns(pages: PageText[]): string[][] {
  const res: string[][] = [];
  const re = /^\s*((?:size\s*)?[A-Z0-9][A-Za-z0-9]{0,3})\s*:/i;
  for (const p of pages) {
    const ls = [...p.lines].sort((a, b) => a.bbox.y - b.bbox.y);
    let run: { label: string; x: number }[] = [];
    const flush = () => {
      const labels = run.map(r => r.label);
      if (labels.length >= 3 && new Set(labels.map(l => l.toLowerCase())).size === labels.length) res.push(labels);
      run = [];
    };
    for (const l of ls) {
      const m = l.text.match(re);
      if (m && !/^(row|rnd|round|step|note|r)\s*\d*$/i.test(m[1]) && (!run.length || Math.abs(run[0].x - l.bbox.x) < 8)) run.push({ label: m[1], x: l.bbox.x });
      else if (run.length) flush();
    }
    flush();
  }
  return res;
}

/**
 * Patterns sized only by finished bust (`Bust: 30 (34, 38)(42, 46)"`) name the
 * sizes by that measurement, with the metric line underneath if there is one:
 * `30" / 76cm`.
 */
function labelsFromBust(raw: RawGroup[], count: number): string[] | null {
  const lineOf = (g: RawGroup, i: number) => g.flow.map[g.values[i].start]?.line;
  const unit = (g: RawGroup) => g.flowText.slice(g.values[count - 1].end).match(/^[\s)\]}]*("|”|″|in\b|cm\b)/)?.[1];
  const bust = raw.find(g => g.values.length === count
    && /\b(?:finished\s+)?(?:bust|chest)(?:\s+circumference)?\s*[:\-–]?\s*$/i.test(g.flowText.slice(Math.max(0, g.values[0].start - 40), g.values[0].start))
    && g.values.every(v => /^\d/.test(v.text)));
  if (!bust) return null;
  const u = unit(bust) ?? '';
  const imperial = u !== 'cm' ? u.replace(/[”″]|in/, '"') : 'cm';
  const top = lineOf(bust, 0), last = lineOf(bust, count - 1);
  // The same measurement in the other unit, starting on the line directly below.
  const other = last && raw.find(g => g !== bust && g.page === bust.page && g.values.length === count && (() => {
    const l = lineOf(g, 0);
    return l && l.bbox.y > last.bbox.y && l.bbox.y - (last.bbox.y + last.bbox.h) < last.bbox.h
      && l.bbox.x < last.bbox.x + last.bbox.w && l.bbox.x + l.bbox.w > (top ?? last).bbox.x;
  })());
  const otherUnit = other ? unit(other) : undefined;
  return bust.values.map((v, i) => {
    const a = `${v.text}${imperial}`;
    return other && otherUnit && otherUnit !== u ? `${a} / ${other.values[i].text}${otherUnit === 'cm' ? 'cm' : '"'}` : a;
  });
}

// ---------------------------------------------------------------- tables

const NUMERICISH = /\d/;
const UNIT_ONLY = /^(in|cm|mm|"|in\.|yds?|yards|m|meters|metres|skeins?|balls?|g|oz)$/i;
const VALUE_LIKE = /^\d+(?:[.,]\d+)?\s*(?:cm|mm|in|"|rows?|rnds?|rounds?|sts?|stitches|times)?$|\d\s*(?:cm|mm|rows?|rnds?|rounds?|sts?)\b|,/i;
const isHeaderCell = (t: string) => /[A-Za-z]/.test(t) && t.length <= 18 && !/[:.]$/.test(t) && !VALUE_LIKE.test(t);

interface HeaderCandidate { page: PageText; cells: Line[]; labels: string[] }

function rowsOf(p: PageText): Line[][] {
  const rows = new Map<number, Line[]>();
  for (const l of p.lines) (rows.get(l.row) ?? rows.set(l.row, []).get(l.row)!).push(l);
  return [...rows.values()]
    .map(r => r.sort((a, b) => a.bbox.x - b.bbox.x))
    .sort((a, b) => a[0].bbox.y - b[0].bbox.y);
}

function findTables(pages: PageText[]): { candidates: HeaderCandidate[]; build: (labels: string[]) => Table[] } {
  type Cand = HeaderCandidate & { assign: (b: Box) => number; rowIdx: number; endRow: number; rows: Line[][]; wraps: Set<Line> };
  const candidates: Cand[] = [];
  const nearest = (centers: number[], cx: number, tol: number) => {
    let best = -1, bd = Infinity;
    centers.forEach((c, i) => { const d = Math.abs(c - cx); if (d < bd) { bd = d; best = i; } });
    return bd < tol ? best : -1;
  };
  // Columns either line up on centres (centred headers and values) or start at
  // each header's left edge (left headers over right-aligned numbers).
  const byCenter = (centers: number[], tol: number) => (b: Box) => nearest(centers, b.x + b.w / 2, tol);
  const byLeftEdge = (lefts: number[], sp: number) => (b: Box) => {
    const cx = b.x + b.w / 2;
    for (let i = lefts.length - 1; i >= 0; i--) if (cx >= lefts[i] - 4) return cx < (lefts[i + 1] ?? lefts[i] + sp) ? i : -1;
    return -1;
  };
  const score = (assign: (b: Box) => number, rows: Line[][], k: number) => rows.reduce((n, row) => {
    const counts = new Array(k).fill(0);
    for (const l of row) if (NUMERICISH.test(l.text)) { const i = assign(l.bbox); if (i >= 0) counts[i]++; }
    return n + (counts.filter(c => c === 1).length >= k - 1 && counts.every(c => c <= 1) ? 1 : 0);
  }, 0);
  for (const p of pages) {
    const rows = rowsOf(p);
    // Second line of a wrapped header label ("12-18" / "months").
    const wrapBelow = (c: Line) => p.lines.find(l => l !== c && l.row !== c.row && isHeaderCell(l.text)
      && l.bbox.y > c.bbox.y && l.bbox.y - (c.bbox.y + c.bbox.h) < 0.8 * c.bbox.h
      && l.bbox.x < c.bbox.x + c.bbox.w && l.bbox.x + l.bbox.w > c.bbox.x);
    let consumedUntil = -1;
    rows.forEach((row, ri) => {
      if (ri <= consumedUntil) return;
      const cells = row.filter(l => isHeaderCell(l.text)
        || (/^[\d\s\-–]+$/.test(l.text) && !!wrapBelow(l)));
      if (cells.length < 3 || cells.length < row.length - 1) return;
      const centers = cells.map(c => c.bbox.x + c.bbox.w / 2);
      const spacings = centers.slice(1).map((c, i) => c - centers[i]);
      const minSp = Math.min(...spacings), maxSp = Math.max(...spacings);
      if (minSp <= 0 || maxSp > 2.2 * minSp) return; // header columns should be evenly spaced
      const tol = 0.75 * minSp;
      const lefts = cells.map(c => c.bbox.x);
      const leftSp = Math.min(...lefts.slice(1).map((x, i) => x - lefts[i]));
      const a1 = byCenter(centers, tol), a2 = byLeftEdge(lefts, leftSp);
      // Need at least two rows below with values aligned under most header columns.
      let aligned = 0, lastAligned = ri;
      for (let rj = ri + 1; rj < rows.length && rj < ri + 250; rj++) {
        const h1 = new Set<number>(), h2 = new Set<number>();
        for (const l of rows[rj]) {
          if (!NUMERICISH.test(l.text)) continue;
          h1.add(a1(l.bbox)); h2.add(a2(l.bbox));
        }
        h1.delete(-1); h2.delete(-1);
        if (Math.max(h1.size, h2.size) >= Math.max(3, cells.length - 1)) { aligned++; lastAligned = rj; }
        else if (rows[rj][0].bbox.y - rows[lastAligned][0].bbox.y > 260
          || rows[rj].some(l => centers.filter(c => c > l.bbox.x && c < l.bbox.x + l.bbox.w).length >= 2)) break; // gap, or text running across the columns: table over
      }
      if (aligned < 2) return;
      consumedUntil = lastAligned;
      const wraps = new Set<Line>();
      const labels = cells.map(c => {
        const below = wrapBelow(c);
        if (below) wraps.add(below);
        return below ? `${c.text} ${below.text}` : c.text;
      });
      const body = rows.slice(ri + 1, lastAligned + 1);
      const assign = score(a2, body, cells.length) > score(a1, body, cells.length) ? a2 : a1;
      candidates.push({ page: p, cells, labels, assign, rowIdx: ri, endRow: lastAligned, rows, wraps });
    });
  }

  const build = (sizeLabels: string[]): Table[] => {
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
    const normSizes = sizeLabels.map(norm);
    return candidates.map((c, ti) => {
      const header = c.cells.map((cell, i) => {
        const n = norm(c.labels[i]);
        let idx = normSizes.indexOf(n);
        if (idx < 0) idx = normSizes.findIndex(s => s && (n.startsWith(s) || s.startsWith(n)));
        if (idx < 0) idx = i % sizeLabels.length;
        return { label: c.labels[i], sizeIndex: idx, box: cell.bbox };
      });
      const cells: TableCell[] = [];
      for (let rj = c.rowIdx + 1; rj <= c.endRow; rj++) {
        for (const l of c.rows[rj]) {
          if (c.wraps.has(l)) continue;
          const ci = c.assign(l.bbox);
          if (ci >= 0 && !UNIT_ONLY.test(l.text.trim())) cells.push({ sizeIndex: header[ci].sizeIndex, box: l.bbox, text: l.text });
        }
      }
      const bbox = unionBox([...header.map(h => h.box), ...cells.map(x => x.box)]);
      return { id: `t${c.page.page}-${ti}`, page: c.page.page, header, cells, bbox };
    }).filter(t => t.cells.length > 0);
  };

  return { candidates, build };
}

// ---------------------------------------------------------------- prefix lines

function findPrefixLines(pages: PageText[], labels: string[]): PrefixLine[] {
  const out: PrefixLine[] = [];
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*');
  const res = labels.map((label, i) => {
    const alts = [esc(label), `size\\s*${i + 1}`];
    return new RegExp(`^\\s*(?:size\\s*)?(?:${alts.join('|')})\\s*:`, 'i');
  });
  for (const p of pages) for (const l of p.lines) {
    const idx = res.findIndex(re => re.test(l.text));
    if (idx >= 0) out.push({ id: `${l.id}-pre`, page: p.page, sizeIndex: idx, box: l.bbox, text: l.text });
  }
  return out;
}

// ---------------------------------------------------------------- main

function mode(nums: number[]): number | null {
  const counts = new Map<number, number>();
  for (const n of nums) counts.set(n, (counts.get(n) ?? 0) + 1);
  let best: number | null = null, bestC = 0;
  for (const [n, c] of counts) if (c > bestC || (c === bestC && best !== null && n > best)) { best = n; bestC = c; }
  return best;
}

export function detect(pages: PageText[], override?: { count: number; labels: string[] }): Detection {
  const raw = findRawGroups(pages);
  const candidateCounts: Record<number, number> = {};
  for (const g of raw) candidateCounts[g.values.length] = (candidateCounts[g.values.length] ?? 0) + 1;

  const tables = findTables(pages);
  const lineLabels = [...labelsFromMeasurementLine(pages), ...labelsFromSizesLine(pages)];
  const tableLabels = tables.candidates.map(c => [...new Set(c.labels)]);

  let sizes: SizeInfo;
  if (override) {
    sizes = { ...override, source: 'you' };
  } else {
    const inlineN = mode(raw.map(g => g.values.length).filter(n => n >= 3));
    const all = [
      ...lineLabels.map(l => ({ l, src: 'size list' })),
      ...tableLabels.map(l => ({ l, src: 'size table' })),
      // Only trusted when the count matches the size groups (glossaries look similar).
      ...(inlineN ? labelsFromPrefixRuns(pages).map(l => ({ l, src: 'size list' })) : []),
    ];
    let pick = inlineN ? all.find(c => c.l.length === inlineN) : all[0];
    if (!pick && inlineN) {
      const bust = labelsFromBust(raw, inlineN);
      if (bust) pick = { l: bust, src: 'bust sizes' };
    }
    const count = inlineN ?? pick?.l.length ?? 0;
    sizes = pick
      ? { count, labels: pick.l, source: pick.src }
      : { count, labels: Array.from({ length: count }, (_, i) => `Size ${i + 1}`), source: 'counted' };
  }

  const groups: Group[] = raw
    .filter(g => g.values.length === sizes.count)
    .map((g, i) => ({
      id: `g${g.page}-${i}`,
      page: g.page,
      values: g.values.map(v => ({ text: v.text, boxes: flowRangeBoxes(g.flow, v.start, v.end) })),
      context: g.flowText.slice(Math.max(0, g.values[0].start - 25), g.values[g.values.length - 1].end + 15),
      after: g.flowText.slice(g.values[g.values.length - 1].end, g.values[g.values.length - 1].end + 24),
    }));

  return {
    sizes,
    groups,
    prefixLines: sizes.count ? findPrefixLines(pages, sizes.labels) : [],
    tables: sizes.count ? tables.build(sizes.labels) : [],
    candidateCounts,
  };
}
