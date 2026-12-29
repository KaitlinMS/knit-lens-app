// Where a bookmark can sit on a page of written instructions: whole numbered steps
// (and the "Row 5:" / "Rnd 9:" sub-steps inside them), each kept to its own column.
import type { Box, Line } from './textmodel';

export interface TextSlot { x: number; y: number; w: number; h: number }

/** A line that begins a step: "3. Set up…", "Row 5:", "Increase Rnd 9:", "• Knit one plain rnd." */
const STEP_START = /^\s*(\d{1,2}\.\s+[A-Za-z(]|((Increase|Decrease)\s+)?(Row|Rnd|Round)\s+\d+\b(?!\s*-)|[•●▪]\s*\S)/;

/**
 * Split lines into columns at gutters no line crosses. A gap between table cells
 * isn't a gutter: each side needs lines of running text, and only a few full-width
 * lines (an intro above the columns) may cross it — those get a group of their own.
 */
function columns(lines: Line[], pageWidth: number): Line[][] {
  const narrow = lines.filter(l => l.bbox.w < pageWidth * 0.6);
  if (narrow.length < 8) return [lines];
  const spans = narrow.map(l => [l.bbox.x, l.bbox.x + l.bbox.w] as const).sort((a, b) => a[0] - b[0]);
  const gaps: { at: number; gap: number }[] = [];
  let reach = spans[0][1];
  for (let i = 1; i < spans.length; i++) {
    const gap = spans[i][0] - reach;
    if (gap >= 10) gaps.push({ at: reach + gap / 2, gap });
    reach = Math.max(reach, spans[i][1]);
  }
  const cx = (l: Line) => l.bbox.x + l.bbox.w / 2;
  const prose = (ls: Line[]) => ls.filter(l => l.bbox.w >= pageWidth * 0.2).length >= 4;
  for (const { at } of gaps.sort((a, b) => b.gap - a.gap)) {
    const crosses = (l: Line) => l.bbox.x < at - 2 && l.bbox.x + l.bbox.w > at + 2;
    const across = lines.filter(crosses);
    if (across.length > lines.length * 0.1) continue;
    const rest = lines.filter(l => !crosses(l));
    const left = rest.filter(l => cx(l) < at), right = rest.filter(l => cx(l) >= at);
    if (!prose(left) || !prose(right)) continue;
    return [...(across.length ? [across] : []), ...columns(left, pageWidth), ...columns(right, pageWidth)];
  }
  return [lines];
}

/** One column's lines as visual rows (segments on one baseline merged), top to bottom. */
function rows(col: Line[]): { box: Box; text: string }[] {
  const by = new Map<number, Line[]>();
  for (const l of col) by.set(l.row, [...(by.get(l.row) ?? []), l]);
  return [...by.values()].map(ls => {
    ls.sort((a, b) => a.bbox.x - b.bbox.x);
    const x0 = Math.min(...ls.map(l => l.bbox.x)), y0 = Math.min(...ls.map(l => l.bbox.y));
    const x1 = Math.max(...ls.map(l => l.bbox.x + l.bbox.w)), y1 = Math.max(...ls.map(l => l.bbox.y + l.bbox.h));
    return { box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, text: ls.map(l => l.text).join(' ') };
  }).sort((a, b) => a.box.y - b.box.y);
}

/**
 * Bookmark positions in reading order (each column top to bottom, left to right).
 * A step covers every line from its number to the next step or a paragraph gap;
 * lines that aren't part of a step get one each.
 */
export function textSlots(lines: Line[], pageWidth: number): TextSlot[] {
  const out: TextSlot[] = [];
  for (const col of columns(lines, pageWidth)) {
    const rs = rows(col);
    if (!rs.length) continue;
    const x0 = Math.min(...rs.map(r => r.box.x)) - 4;
    const x1 = Math.max(...rs.map(r => r.box.x + r.box.w)) + 4;
    const pitches = rs.slice(1).map((r, i) => r.box.y - rs[i].box.y).sort((a, b) => a - b);
    const pitch = pitches[Math.floor(pitches.length / 2)] ?? 14;
    // Group into blocks: a step start or a paragraph gap begins a new one.
    const blocks: { rows: typeof rs; step: boolean }[] = [];
    rs.forEach((r, i) => {
      const gap = i > 0 && r.box.y - rs[i - 1].box.y > pitch * 1.6;
      const start = STEP_START.test(r.text);
      if (!blocks.length || gap || start) blocks.push({ rows: [r], step: start });
      else blocks[blocks.length - 1].rows.push(r);
    });
    for (const b of blocks) {
      // Prose that isn't a step goes line by line, as before.
      for (const part of b.step ? [b.rows] : b.rows.map(r => [r])) {
        const y0 = Math.min(...part.map(r => r.box.y)), y1 = Math.max(...part.map(r => r.box.y + r.box.h));
        out.push({ x: x0, y: y0 - 2, w: x1 - x0, h: y1 - y0 + 4 });
      }
    }
  }
  return out;
}

/** Lines that read as instruction text: skips OCR noise from photos (low confidence) and odd-sized fragments. */
export function textLikeLines(all: Line[], skip: (l: Line) => boolean = () => false): Line[] {
  const hs = all.map(l => l.bbox.h).sort((a, b) => a - b);
  const med = hs[Math.floor(hs.length / 2)] ?? 10;
  return all.filter(l => l.conf >= 65 && (l.text.match(/[A-Za-z0-9]/g)?.length ?? 0) >= 2
    && l.bbox.h < med * 1.8 && l.bbox.h > med * 0.5 && !skip(l));
}
