// Print the bookmark slots (steps per column) for a fixture page: npx tsx scripts/steps-report.ts litebright 4
import { join } from 'node:path';
import { detectCharts, chartAt } from '../src/chart';
import { textSlots, textLikeLines } from '../src/steps';
import { loadPages, closeOcr, root } from './pages';

const [name, pg] = process.argv.slice(2);
const pages = await loadPages(join(root, 'fixtures', `${name}.pdf`));
const charts = detectCharts(pages);
for (const p of pages.filter(p => !pg || p.page === Number(pg))) {
  console.log(`\n======== ${name} p${p.page} (${p.source})`);
  const lines = textLikeLines(p.lines, l => !!chartAt(charts, p.page, l.bbox.x + l.bbox.w / 2, l.bbox.y + l.bbox.h / 2));
  for (const s of textSlots(lines, p.width)) {
    const inside = lines.filter(l => l.bbox.x + l.bbox.w / 2 > s.x && l.bbox.x + l.bbox.w / 2 < s.x + s.w && l.bbox.y + l.bbox.h / 2 > s.y && l.bbox.y + l.bbox.h / 2 < s.y + s.h)
      .sort((a, b) => a.bbox.y - b.bbox.y);
    console.log(`x${s.x.toFixed(0)}–${(s.x + s.w).toFixed(0)} y${s.y.toFixed(0)}–${(s.y + s.h).toFixed(0)}  ${inside.length}L  ${inside[0]?.text.slice(0, 50)}${inside.length > 1 ? ' … ' + inside[inside.length - 1].text.slice(-25) : ''}`);
  }
}
await closeOcr();
