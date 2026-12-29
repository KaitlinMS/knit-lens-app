// Run chart detection over fixtures/*.pdf and print each chart's rows and extent.
// Usage: npx tsx scripts/chart-report.ts [name]
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { detectCharts } from '../src/chart';
import { loadPages, closeOcr, root } from './pages';

const only = process.argv[2];
const files = readdirSync(join(root, 'fixtures')).filter(f => f.endsWith('.pdf') && (!only || f.includes(only)));
for (const f of files) {
  const charts = detectCharts(await loadPages(join(root, 'fixtures', f)));
  console.log(`\n======== ${f}: ${charts.length} chart${charts.length === 1 ? '' : 's'}`);
  for (const c of charts) {
    const lo = c.rows[0], hi = c.rows[c.rows.length - 1];
    const cols = c.cols ? `grid x ${c.cols.x0.toFixed(1)}–${c.cols.x1.toFixed(1)}` : `grid ${c.side === 'right' ? 'left' : 'right'} of x ${c.axisX.toFixed(1)} (edge from the page image)`;
    console.log(`  ${c.id} p${c.page}: rows ${lo.n}–${hi.n}, pitch ${lo.h.toFixed(2)}, numbers on the ${c.side}; ${cols}`);
    console.log(`     row ${lo.n} y ${lo.y.toFixed(1)}–${(lo.y + lo.h).toFixed(1)} · row ${hi.n} y ${hi.y.toFixed(1)}–${(hi.y + hi.h).toFixed(1)}`);
  }
}
await closeOcr();
