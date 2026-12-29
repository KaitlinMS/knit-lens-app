// "Repeat these two rounds until you have 56 (64, 72, 80) sts": work out how many
// rows that is for the selected size, from the stitch count you start with and the
// decreases (or increases) in the repeated rows.
import { buildFlows, type PageText } from './textmodel';
import type { Detection, Group } from './detect';

export interface RepeatPlan {
  /** Stitches before the first repeat. */
  from: number;
  /** Stitches to stop at. */
  to: number;
  /** Stitches decreased (or increased) by one repeat. */
  change: number;
  /** Rows in one repeat. */
  rows: number;
  /** Which row of the repeat does the shaping (1 = first). */
  at: number;
  unit: 'rows' | 'rnds';
}

/** Rows needed: every shaping row up to the one that reaches the target. */
export function planRows(p: RepeatPlan): number | null {
  const diff = Math.abs(p.from - p.to);
  if (!diff || p.change <= 0 || p.rows <= 0) return null;
  return (Math.ceil(diff / p.change) - 1) * p.rows + Math.min(p.at, p.rows);
}

/** Stitches on the needles after `done` rows of the plan. */
export function stitchesAfter(p: RepeatPlan, done: number): number {
  const shaped = done >= p.at ? Math.floor((done - p.at) / p.rows) + 1 : 0;
  const dir = p.to < p.from ? -1 : 1;
  const n = p.from + dir * shaped * p.change;
  return dir < 0 ? Math.max(p.to, n) : Math.min(p.to, n);
}

/** True when the last shaping row only needs part of a repeat's shaping. */
export function unevenLast(p: RepeatPlan): number {
  return Math.abs(p.from - p.to) % p.change;
}

// Stitches each abbreviation takes away (positive) or adds (negative).
const SHAPING: [RegExp, number][] = [
  [/\b(k3tog|p3tog|sk2p|s2kp2?|cdd|sssk|sssp|k3tog\s*tbl)\b/gi, 2],
  [/\b(k2tog(?:\s*tbl)?|p2tog(?:\s*tbl)?|ssk|ssp|skp|skpo|sl1[\s-]*k1[\s-]*psso|dec)\b/gi, 1],
  [/\b(m1[lrp]?|kfb|pfb|yo|inc)\b/gi, -1],
];

function shapingIn(text: string): number {
  let n = 0;
  for (const [re, v] of SHAPING) n += (text.match(re)?.length ?? 0) * v;
  return n;
}

const WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, eight: 8 };
const ROW_LABEL = /\b(?:rows?|rounds?|rnds?)\s*(\d+)\s*:/gi;

/** The value for size `sel` as a whole number. */
const val = (g: Group, sel: number) => {
  const n = parseFloat(g.values[sel]?.text ?? '');
  return Number.isInteger(n) ? n : null;
};
/** Text just before the group's first number. */
const before = (g: Group) => {
  const v0 = g.values[0].text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  const i = g.context.search(new RegExp(`${v0}\\s*,?\\s*[\\(\\[\\{]`));
  return i >= 0 ? g.context.slice(0, i) : '';
};
const groupY = (g: Group, sel: number) => {
  const b = g.values[sel]?.boxes[0] ?? g.values[0].boxes[0];
  return b ? b.y + b.h / 2 : -1;
};

/**
 * Look for an "until … N sts" instruction near (page, y) and fill in what we can.
 * Pieces we can't find are left out, so the counter can ask for them.
 */
export function detectRepeat(text: PageText | undefined, d: Detection, sel: number, page: number, y: number): Partial<RepeatPlan> | null {
  // The target: the nearest "until … 56 (64, 72, 80) sts" group to where the counter went.
  const isTarget = (g: Group) => /until\b[^.]*$/i.test(before(g)) && /^[\s)\]}"”]*(sts|stitches)\b/i.test(g.after);
  let target: Group | null = null, best = Infinity;
  for (const g of d.groups) if (g.page === page && isTarget(g)) {
    const dist = Math.abs(groupY(g, sel) - y);
    if (dist < 110 && dist < best) { best = dist; target = g; }
  }
  if (!target) return null;
  const to = val(target, sel);
  if (to == null) return null;
  const ty = groupY(target, sel);
  const plan: Partial<RepeatPlan> = { to };

  // The start: the last stitch count you were told you'd "have" before this, skipping
  // reminders of the target itself ("a total of 56 (64, 72, 80) sts").
  const order = (g: Group) => g.page * 1e5 + groupY(g, sel);
  const isCount = (g: Group) => /(have|total of|remain|cast on|\bco)\W*$/i.test(before(g))
    || /^[\s)\]}"”]*(sts|stitches)\s+(remain|on (your|the) needles?)/i.test(g.after);
  const earlier = d.groups.filter(g => g !== target && order(g) < order(target!) && isCount(g) && val(g, sel) != null && val(g, sel) !== to);
  const start = earlier.sort((a, b) => order(b) - order(a))[0];
  if (start) plan.from = val(start, sel)!;

  // The repeated rows: lines in the target's column above it, back to "Row 1:".
  const tLine = text?.lines.find(l => Math.abs(l.bbox.y + l.bbox.h / 2 - ty) < 6 && l.text.includes(target!.values[sel].text));
  const colX = tLine?.bbox.x ?? target.values[sel]?.boxes[0]?.x ?? 0;
  const above = (text?.lines ?? [])
    .filter(l => l.bbox.y + l.bbox.h / 2 < ty - 4 && l.bbox.y > ty - 160 && l.conf >= 50 && Math.abs(l.bbox.x - colX) < 40)
    .sort((a, b) => a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x)
    .map(l => l.text).join(' ');
  const tFlow = text && tLine ? buildFlows(text.lines).find(f => f.map.some(m => m.line === tLine)) : null;
  const sentence = tFlow?.text ?? target.context;
  plan.unit = /\b(rounds?|rnds?)\b/i.test(sentence) ? 'rnds' : 'rows';

  // Rows per repeat from the sentence itself, else from the row labels.
  const m = sentence.match(/(?:these|the(?: last)?|above)\s+(\w+)\s+(?:rows|rounds|rnds)/i)
    ?? sentence.match(/(?:rows|rounds|rnds)\s+(\d+)\s*(?:-|–|to|through|and)\s*(\d+)/i);
  if (m) {
    const n = m[2] ? Number(m[2]) - Number(m[1]) + 1 : (WORDS[m[1].toLowerCase()] ?? Number(m[1]));
    if (n > 0 && n < 20) plan.rows = n;
  }

  // Split the text above into "Row 1: …", "Row 2: …" and count the shaping in each.
  const labels = [...above.matchAll(ROW_LABEL)];
  let firstIdx = -1;
  labels.forEach((l, i) => { if (l[1] === '1') firstIdx = i; });
  const segs = (firstIdx >= 0 ? labels.slice(firstIdx) : labels).map((l, i, arr) =>
    above.slice(l.index, arr[i + 1]?.index ?? above.length));
  if (segs.length) {
    plan.rows ??= segs.length;
    const counts = segs.map(shapingIn);
    const at = counts.findIndex(c => c !== 0);
    if (at >= 0) {
      plan.at = at + 1;
      const total = counts.reduce((s, c) => s + c, 0);
      const goingDown = plan.from == null || plan.from > to;
      if ((total > 0) === goingDown && total !== 0) plan.change = Math.abs(total);
    }
  }
  plan.at ??= 1;
  return plan;
}

/** "Work rows 1-2 below 5 (6, 7)(10, 11) times": a run of rows worked over and over. */
export interface RowRepeat {
  /** Rows in one repeat, and the pattern's number for the first of them. */
  rows: number;
  first: number;
  unit: 'rows' | 'rnds';
}

/**
 * The nearest "work rows 1-2 … N times" at or above (page, x, y), and how many times
 * for the selected size (null when that size skips it, printed as "-").
 */
export function detectRowRepeat(text: PageText | undefined, d: Detection, sel: number, page: number, x: number, y: number): (RowRepeat & { times: number | null; y: number }) | null {
  const RANGE = /\b(rows?|rounds?|rnds?)\s+(\d+)\s*(?:-|–|to|through|and)\s*(\d+)\b[^.]*$/i;
  const found = d.groups.filter(g => g.page === page && /^[\s)\]}"”]*times\b/i.test(g.after) && RANGE.test(before(g)))
    .map(g => {
      const gy = groupY(g, sel);
      const line = text?.lines.find(l => Math.abs(l.bbox.y + l.bbox.h / 2 - gy) < 6 && l.text.includes(g.values[sel].text));
      // Instructions sit at or above the rows they repeat; allow a little below for a drop right on the line.
      const dy = gy - y;
      const near = dy < 20 && dy > -130;
      const inColumn = !line || (x > line.bbox.x - 80 && x < line.bbox.x + line.bbox.w + 80);
      return { g, gy, near, inColumn, score: dy <= 0 ? -dy : dy * 3 };
    })
    .filter(c => c.near);
  // Stacked sections: prefer the one in this column, closest from above.
  const pool = found.some(c => c.inColumn) ? found.filter(c => c.inColumn) : found;
  const best = pool.sort((a, b) => a.score - b.score)[0];
  if (!best) return null;
  const m = before(best.g).match(RANGE)!;
  const first = Number(m[2]), rows = Number(m[3]) - first + 1;
  if (rows < 1 || rows > 20) return null;
  return { rows, first, unit: /^r(ou)?nd/i.test(m[1]) ? 'rnds' : 'rows', times: val(best.g, sel), y: best.gy };
}
