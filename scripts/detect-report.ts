// Run detection over fixtures/*.pdf and print every match with context.
// Usage: npm run detect [-- name]
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { detect } from '../src/detect';
import { parseGlossary } from '../src/glossary';
import { loadPages, closeOcr, root } from './pages';

const only = process.argv[2];
const files = readdirSync(join(root, 'fixtures')).filter(f => f.endsWith('.pdf') && (!only || f.includes(only)));
for (const f of files) {
  const file = join(root, 'fixtures', f);
  const pages = await loadPages(file);
  const d = detect(pages);
  console.log(`\n======== ${f}  (${pages.map(p => p.source[0]).join('')})`);
  console.log(`sizes: ${d.sizes.count} [${d.sizes.labels.join(' | ')}] via ${d.sizes.source}; candidate lengths ${JSON.stringify(d.candidateCounts)}`);
  console.log(`-- ${d.groups.length} inline groups`);
  for (const g of d.groups) console.log(`  p${g.page}: ${g.values.map(v => v.text).join(' / ')}    «${g.context}»`);
  console.log(`-- ${d.prefixLines.length} size-prefixed lines`);
  for (const l of d.prefixLines) console.log(`  p${l.page} [${d.sizes.labels[l.sizeIndex]}] ${l.text}`);
  console.log(`-- ${d.tables.length} tables`);
  for (const t of d.tables) {
    console.log(`  p${t.page}: header ${t.header.map(h => `${h.label}→${h.sizeIndex}`).join(', ')}; ${t.cells.length} cells`);
    const bySize = d.sizes.labels.map((_, i) => t.cells.filter(c => c.sizeIndex === i).slice(0, 6).map(c => c.text).join(', '));
    bySize.forEach((s, i) => console.log(`     ${d.sizes.labels[i]}: ${s}`));
  }
  const gl = parseGlossary(pages);
  console.log(`-- glossary (${gl.length}): ${gl.map(e => `${e.term}=${e.meaning}`).join(' ; ')}`);
}
await closeOcr();
