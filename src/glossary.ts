import type { Line, PageText } from './textmodel';

export interface GlossaryEntry { term: string; meaning: string; detail?: string; source: 'pattern' | 'builtin' }

// Common knitting abbreviations with a plain-English explanation.
const BUILTIN: [string, string, string][] = [
  ['k', 'knit', 'Insert the right needle front-to-back through the stitch, wrap the yarn, and pull a loop through.'],
  ['p', 'purl', 'With yarn in front, insert the right needle back-to-front through the stitch, wrap, and push the loop out the back.'],
  ['st', 'stitch', ''],
  ['sts', 'stitches', ''],
  ['k2tog', 'knit 2 together', 'Knit two stitches as if they were one. A right-leaning decrease (1 stitch fewer).'],
  ['k3tog', 'knit 3 together', 'Knit three stitches as one. A right-leaning double decrease (2 fewer).'],
  ['p2tog', 'purl 2 together', 'Purl two stitches as if they were one. Decreases 1 stitch.'],
  ['p3tog', 'purl 3 together', 'Purl three stitches as one. Decreases 2 stitches.'],
  ['ssk', 'slip, slip, knit', 'Slip two stitches knitwise one at a time, then knit them together through the back loops. A left-leaning decrease — the mirror of k2tog.'],
  ['ssp', 'slip, slip, purl', 'Slip two stitches knitwise one at a time, return them to the left needle, and purl them together through the back loops. Left-leaning on the right side.'],
  ['sssk', 'slip, slip, slip, knit', 'Like ssk with three stitches. A left-leaning double decrease.'],
  ['sl', 'slip', 'Move a stitch to the right needle without working it. Purlwise unless the pattern says knitwise.'],
  ['sl1', 'slip 1 stitch', 'Move one stitch to the right needle without working it.'],
  ['skp', 'slip, knit, pass over', 'Slip 1 knitwise, knit 1, then lift the slipped stitch over the knit one. Left-leaning decrease.'],
  ['psso', 'pass slipped stitch over', 'Lift the slipped stitch over the stitch(es) just worked and off the needle.'],
  ['s2kp', 'slip 2, knit 1, pass over', 'Slip 2 together knitwise, knit 1, pass both slipped stitches over. A centred double decrease.'],
  ['cdd', 'centred double decrease', 'Slip 2 together knitwise, knit 1, pass the slipped stitches over. Decreases 2 with the centre stitch on top.'],
  ['m1', 'make 1', 'Lift the bar between stitches onto the left needle and knit it through the back loop. Adds 1 stitch.'],
  ['m1l', 'make 1 left', 'Lift the bar front-to-back and knit it through the back loop. Left-leaning increase.'],
  ['m1r', 'make 1 right', 'Lift the bar back-to-front and knit it through the front loop. Right-leaning increase.'],
  ['m1p', 'make 1 purlwise', 'Lift the bar between stitches and purl it through the back loop.'],
  ['kfb', 'knit front and back', 'Knit into the front of the stitch, then the back of the same stitch before dropping it. Adds 1 stitch.'],
  ['pfb', 'purl front and back', 'Purl into the front then the back of the same stitch. Adds 1 stitch.'],
  ['yo', 'yarn over', 'Wrap the yarn over the right needle to make a new loop (and a small hole). Adds 1 stitch.'],
  ['tbl', 'through the back loop', 'Work the stitch through its back leg, which twists it.'],
  ['k1tbl', 'knit 1 through the back loop', 'Knit into the back leg of the stitch, twisting it.'],
  ['p1tbl', 'purl 1 through the back loop', 'Purl into the back leg of the stitch, twisting it.'],
  ['wyib', 'with yarn in back', 'Hold the working yarn at the back of the work.'],
  ['wyif', 'with yarn in front', 'Hold the working yarn at the front of the work.'],
  ['w&t', 'wrap and turn', 'For short rows: slip the next stitch, move the yarn to the other side, slip the stitch back, and turn.'],
  ['gs', 'German short row', 'Turn, slip the first stitch with yarn in front, then pull the yarn over the needle to make a "double stitch".'],
  ['co', 'cast on', 'Make the first row of stitches on the needle.'],
  ['bo', 'bind off', 'Work 2 stitches, lift the first over the second; repeat. Finishes the edge.'],
  ['pm', 'place marker', 'Put a stitch marker on the right needle.'],
  ['sm', 'slip marker', 'Move the marker from the left needle to the right needle.'],
  ['rm', 'remove marker', ''],
  ['bor', 'beginning of round', ''],
  ['mc', 'main color', ''],
  ['cc', 'contrasting color', ''],
  ['rs', 'right side', 'The side of the work that will face out.'],
  ['ws', 'wrong side', 'The side of the work that will face in.'],
  ['rnd', 'round', 'One full circuit when knitting in the round.'],
  ['rnds', 'rounds', ''],
  ['rep', 'repeat', ''],
  ['rem', 'remaining', ''],
  ['inc', 'increase', ''],
  ['dec', 'decrease', ''],
  ['beg', 'beginning', ''],
  ['patt', 'pattern', ''],
  ['dpn', 'double-pointed needle', ''],
  ['dpns', 'double-pointed needles', ''],
  ['cn', 'cable needle', 'A short needle that holds stitches to the front or back while you work a cable.'],
  ['c4f', 'cable 4 front', 'Slip 2 to the cable needle and hold in front, knit 2, then knit 2 from the cable needle. Left-leaning cable.'],
  ['c4b', 'cable 4 back', 'Slip 2 to the cable needle and hold in back, knit 2, then knit 2 from the cable needle. Right-leaning cable.'],
  ['c6f', 'cable 6 front', 'Slip 3 to the cable needle and hold in front, knit 3, then knit 3 from the cable needle.'],
  ['c6b', 'cable 6 back', 'Slip 3 to the cable needle and hold in back, knit 3, then knit 3 from the cable needle.'],
  ['k1b', 'knit 1 below', 'Knit into the stitch in the row below the next stitch, letting the stitch above drop.'],
  ['p1b', 'purl 1 below', 'Purl into the stitch in the row below the next stitch, letting the stitch above drop.'],
  ['pu', 'pick up', 'Insert the needle into the edge of the fabric and pull a loop through to make a new stitch.'],
  ['pm', 'place marker', ''],
  ['st st', 'stockinette stitch', 'Knit every round (or knit RS rows, purl WS rows).'],
  ['g st', 'garter stitch', 'Knit every row (or alternate knit and purl rounds).'],
];

const builtinMap = new Map<string, GlossaryEntry>();
for (const [term, meaning, detail] of BUILTIN)
  if (!builtinMap.has(term)) builtinMap.set(term, { term, meaning, detail: detail || undefined, source: 'builtin' });

// ---------------------------------------------------------------- parse the pattern's own glossary

const HEADING_RE = /^(abbreviations?|abbreviations?(?:&|and)techniques|legend|chartkey|key|stitchkey|glossary)$/i;
// Letter-spaced headings come through as "A B B R E V…".
const squash = (t: string) => t.replace(/\s+/g, '');
const SEP_PAIR = /^([^\s:–—]{1,10}(?:\s?\([a-z]\))?)\s*(?::|\s[–—-]\s|[–—])\s*(.{2,80})$/;
const TOKEN = /^[A-Za-z*][\w\-\/()&*]{0,9}$/;
const ALL_CAPS_HEADING = /^[A-Z][A-Z&]{4,}$/;

function rowsBelow(page: PageText, heading: Line): Line[][] {
  const rows = new Map<number, Line[]>();
  for (const l of page.lines) {
    if (l.bbox.y <= heading.bbox.y + heading.bbox.h * 0.5) continue;
    // Stay in roughly the same column band as the heading (allow a wide glossary grid).
    if (l.bbox.x + l.bbox.w < heading.bbox.x - 20) continue;
    (rows.get(l.row) ?? rows.set(l.row, []).get(l.row)!).push(l);
  }
  return [...rows.values()].map(r => r.sort((a, b) => a.bbox.x - b.bbox.x)).sort((a, b) => a[0].bbox.y - b[0].bbox.y);
}

// A list with no heading we can read (often it's an image): a column of
// `• BOR - Beginning of round`, `K- knit`, `Sm -slip marker`.
const BULLET = /^[•·▪●◦*-]\s*/;
const LOOSE_PAIR = /^([A-Za-z][\w()\/&-]*(?:\s\d[\w-]*)?)(?:\s[-–—]\s?|[-–—]\s|\s?:\s?)\s*([A-Za-z].{1,79})$/;
const NOT_TERM = /^(rows?|rnds?|rounds?|steps?|sizes?|notes?)\s\d/i; // `Row 6: P, sm…`

function looseRuns(page: PageText): [string, string][][] {
  const ls = [...page.lines].sort((a, b) => a.bbox.y - b.bbox.y);
  const pairOf = (l: Line) => {
    const m = l.text.replace(BULLET, '').match(LOOSE_PAIR);
    return m && m[1].length <= 10 && !NOT_TERM.test(m[1]) ? [m[1], m[2]] as [string, string] : null;
  };
  const runs: [string, string][][] = [];
  const used = new Set<Line>();
  for (const start of ls) {
    if (used.has(start) || !pairOf(start)) continue;
    const run: Line[] = [start];
    let cur = start;
    for (;;) {
      const next = ls.find(l => !used.has(l) && !run.includes(l) && l.bbox.y > cur.bbox.y + 0.5 * cur.bbox.h
        && l.bbox.y - (cur.bbox.y + cur.bbox.h) < 1.5 * cur.bbox.h
        && Math.abs(l.bbox.x - start.bbox.x) < 1.5 * start.bbox.h && pairOf(l));
      if (!next) break;
      run.push(next); cur = next;
    }
    if (run.length >= 5) { run.forEach(l => used.add(l)); runs.push(run.map(l => pairOf(l)!)); }
  }
  return runs;
}

/**
 * `mA-D` → mA…mD, `C 1-5` → C1…C5, `St(s)` → St. Each one's meaning names just
 * that one: "marker A, B, C, D" → "marker C", "Colors 1 through 5" → "Color 3".
 */
function expandTerm(term: string, meaning: string): [string, string][] {
  const t = term.replace(/\((?:s|es)\)$/i, '');
  const m = t.match(/^([A-Za-z]+)\s?([A-Za-z]|\d+)-([A-Za-z]|\d+)$/);
  let items: string[] = [];
  if (m) {
    const [, , a, b] = m;
    const ca = a.toUpperCase().charCodeAt(0), cb = b.toUpperCase().charCodeAt(0);
    if (/\d/.test(a) && /\d/.test(b) && +b > +a && +b - +a < 12)
      items = Array.from({ length: +b - +a + 1 }, (_, i) => String(+a + i));
    // Letter ranges start at A, so `RDD-L` (left-leaning) stays one term.
    else if (/^[Aa]$/.test(a) && /[A-Za-z]/.test(b) && cb > ca && cb - ca < 12)
      items = Array.from({ length: cb - ca + 1 }, (_, i) => String.fromCharCode(a.charCodeAt(0) + i));
  }
  if (!items.length) return [[t, meaning]];
  const first = items[0], last = items[items.length - 1];
  const list = new RegExp(String.raw`(\w+?)s?(\s+)(?:${items.join(String.raw`\s*,\s*(?:and\s+|&\s*)?`)}|${first}\s*(?:through|to|-|–)\s*${last})\b`, 'i');
  return items.map(it => [`${m![1]}${it}`, meaning.replace(list, (_, w, sp) => `${w}${sp}${it}`)]);
}

export function parseGlossary(pages: PageText[]): GlossaryEntry[] {
  const out = new Map<string, GlossaryEntry>();
  const add = (term: string, meaning: string, detail?: string) => {
    const m = meaning.trim();
    if (!term.trim() || !m || /^https?:/i.test(m)) return;
    for (const [t, tm] of expandTerm(term.trim(), m)) {
      const key = t.toLowerCase();
      if (!out.has(key)) out.set(key, { term: t, meaning: tm, detail, source: 'pattern' });
    }
  };

  for (const page of pages) {
    for (const heading of page.lines.filter(l => HEADING_RE.test(squash(l.text)))) {
      const isLegend = /legend|key/i.test(heading.text);
      // Headings on the same row as ours (e.g. "TECHNIQUES USED") bound the column.
      const rightNeighbour = page.lines
        .filter(l => l.row === heading.row && l.bbox.x > heading.bbox.x)
        .sort((a, b) => a.bbox.x - b.bbox.x)[0];
      const maxX = rightNeighbour ? rightNeighbour.bbox.x - 4 : Infinity;
      const rows = rowsBelow(page, heading).map(r => r.filter(l => l.bbox.x < maxX)).filter(r => r.length);
      let lastY = heading.bbox.y + heading.bbox.h;
      for (let ri = 0; ri < rows.length; ri++) {
        const row = rows[ri];
        const top = row[0].bbox.y;
        if (top - lastY > 4 * heading.bbox.h) break;
        if (row.some(l => ALL_CAPS_HEADING.test(squash(l.text)) && !SEP_PAIR.test(l.text))) break;
        lastY = top + row[0].bbox.h;
        for (let i = 0; i < row.length; i++) {
          const t = row[i].text.trim();
          const sep = t.match(SEP_PAIR);
          if (sep) { add(sep[1], sep[2]); continue; }
          if (TOKEN.test(t) && t.length <= 7 && row[i + 1]) {
            add(t, row[i + 1].text); i++; continue;
          }
          // Legend style: a bold name on one line, the description on the lines below.
          if (isLegend && TOKEN.test(t) && row.length === 1) {
            const next = rows[ri + 1]?.[0];
            const after = rows.slice(ri + 2, ri + 6).map(r => r[0]).filter(l => l && l.bbox.h < row[0].bbox.h * 0.95);
            if (next) { add(t, next.text, after.map(l => l.text).join(' ') || undefined); ri++; lastY = next.bbox.y + next.bbox.h; }
          }
        }
      }
    }
  }
  if (!out.size) for (const page of pages) for (const run of looseRuns(page)) for (const [t, m] of run) add(t, m);
  return [...out.values()];
}

// ---------------------------------------------------------------- lookup

export class Glossary {
  private pattern = new Map<string, GlossaryEntry>();
  constructor(entries: GlossaryEntry[], private exclude: Set<string> = new Set()) {
    for (const e of entries) this.pattern.set(e.term.toLowerCase(), e);
  }

  /** Look up a token from the page. Pattern definitions win over built-ins. */
  lookup(token: string): GlossaryEntry | null {
    const t = token.toLowerCase().replace(/[.,;:]+$/, '');
    if (!t || this.exclude.has(t) || /^\d/.test(t)) return null;
    // `m1I` is how a capital I and a lowercase l look the same in many fonts.
    const tries = [t, t.replace(/\d+$/, ''), t.replace(/s$/, ''), t.replace(/(?<=\d)i$/, 'l')].filter(Boolean);
    for (const k of tries) {
      const hit = this.pattern.get(k);
      if (hit) return this.withDetail(hit, k);
    }
    for (const k of tries) {
      const hit = builtinMap.get(k);
      if (hit) return hit;
    }
    return null;
  }

  private withDetail(e: GlossaryEntry, key: string): GlossaryEntry {
    if (e.detail) return e;
    const b = builtinMap.get(key);
    return b?.detail ? { ...e, detail: b.detail } : e;
  }
}

/** Tokens on a line that might be abbreviations, with character ranges. */
export function tokens(text: string): { text: string; start: number; end: number }[] {
  return [...text.matchAll(/[A-Za-z][A-Za-z0-9&]*(?:-[LR]\b)?/g)].map(m => ({ text: m[0], start: m.index!, end: m.index! + m[0].length }));
}
