// Try the "repeat until N sts" planner on every such instruction in a fixture, for each size.
// Usage: npx tsx scripts/repeat-report.ts sock   (run `npm run detect` first to fill the OCR cache)
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { buildLines, type PageText } from '../src/textmodel';
import { pdfRuns, ocrRuns } from '../src/extract';
import { detect } from '../src/detect';
import { detectRepeat, planRows, unevenLast, type RepeatPlan } from '../src/repeat';

const name = process.argv[2] ?? 'sock';
const root = new URL('..', import.meta.url).pathname;
const doc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(join(root, 'fixtures', `${name}.pdf`))), verbosity: 0 }).promise;
const pages: PageText[] = [];
for (let n = 1; n <= doc.numPages; n++) {
  const cache = join(root, '.ocr-cache', `${name}.pdf-${n}.json`);
  const { runs, width, height } = await pdfRuns(await doc.getPage(n));
  if (existsSync(cache)) pages.push({ page: n, width, height, source: 'ocr', lines: buildLines(n, ocrRuns(JSON.parse(readFileSync(cache, 'utf8')), 2.5)) });
  else pages.push({ page: n, width, height, source: 'pdf', lines: buildLines(n, runs) });
}
const d = detect(pages);
for (const g of d.groups.filter(g => /until/i.test(g.context))) {
  console.log(`p${g.page} «${g.context}»`);
  d.sizes.labels.forEach((label, sel) => {
    const b = g.values[sel].boxes[0];
    const p = detectRepeat(pages[g.page - 1], d, sel, g.page, b.y + b.h / 2);
    const full = p && p.from != null && p.change && p.rows ? p as RepeatPlan : null;
    const rows = full ? planRows(full) : null;
    console.log(`  ${label}: ${JSON.stringify(p)}${rows != null ? ` → ${rows} ${full!.unit}${unevenLast(full!) ? ` (last one: ${unevenLast(full!)} only)` : ''}` : ''}`);
  });
}
