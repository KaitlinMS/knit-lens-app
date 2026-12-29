// Print the text model for one fixture page: npx tsx scripts/dump-lines.ts sock 2
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { buildLines } from '../src/textmodel';
import { pdfRuns, ocrRuns } from '../src/extract';
const [name, pg] = process.argv.slice(2);
const root = new URL('..', import.meta.url).pathname;
const n = Number(pg);
const cache = join(root, '.ocr-cache', `${name}.pdf-${n}.json`);
let runs;
if (existsSync(cache)) runs = ocrRuns(JSON.parse(readFileSync(cache, 'utf8')), 2.5);
else {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(join(root, 'fixtures', `${name}.pdf`))), verbosity: 0 }).promise;
  runs = (await pdfRuns(await doc.getPage(n))).runs;
}
for (const l of buildLines(n, runs)) console.log(`r${l.row}\tx${l.bbox.x.toFixed(0)}\ty${l.bbox.y.toFixed(0)}\th${l.bbox.h.toFixed(1)}\t${l.text}`);
