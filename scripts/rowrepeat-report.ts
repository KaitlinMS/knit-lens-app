// Try the "work rows 1-2 below N times" finder on every such instruction in a fixture, for each size.
// Usage: npx tsx scripts/rowrepeat-report.ts litebright   (run `npm run detect` first to fill the OCR cache)
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { buildLines, type PageText } from '../src/textmodel';
import { pdfRuns, ocrRuns } from '../src/extract';
import { detect } from '../src/detect';
import { detectRowRepeat } from '../src/repeat';

const name = process.argv[2] ?? 'litebright';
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
const groups = d.groups;
for (const g of groups.filter(g => /^[\s)\]}"”]*times\b/i.test(g.after))) {
  // The printed total usually follows: "10 (12, …) rows". Times × rows per repeat should match it.
  const total = groups.find(t => t.page === g.page && t !== g && /^[\s)\]}"”]*(rows|rnds|rounds)\b/i.test(t.after)
    && t.values[0].boxes[0] && g.values[0].boxes[0] && t.values[0].boxes[0].y > g.values[0].boxes[0].y
    && t.values[0].boxes[0].y - g.values[0].boxes[0].y < 40);
  console.log(`p${g.page} «${g.context}»`);
  d.sizes.labels.forEach((label, sel) => {
    const b = g.values[sel].boxes[0] ?? g.values[0].boxes[0];
    // Drop a counter two lines below the instruction, as you would beside "Row 1".
    const r = detectRowRepeat(pages[g.page - 1], d, sel, g.page, b.x, b.y + 30);
    const want = total ? parseInt(total.values[sel].text, 10) : NaN;
    const got = r && r.times != null ? r.times * r.rows : null;
    const ok = got == null ? (Number.isNaN(want) ? 'skip ok' : `MISSING (want ${want})`) : got === want ? 'ok' : `MISMATCH (want ${want})`;
    console.log(`  ${label}: ${r ? `${r.unit} ${r.first}–${r.first + r.rows - 1} × ${r.times ?? '-'} = ${got ?? '-'}` : 'none'}  ${ok}`);
  });
}
