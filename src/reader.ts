import type { PdfDoc } from './loader';
import { readTextLayer, ocrPage, refinePage } from './loader';
import { detect, type Detection } from './detect';
import { detectCharts, chartAt, type Chart, type ChartRow } from './chart';
import { Glossary, parseGlossary, tokens, type GlossaryEntry } from './glossary';
import type { Box, PageText } from './textmodel';
import { textSlots, textLikeLines } from './steps';
import { detectRepeat, detectRowRepeat, planRows, stitchesAfter, unevenLast, type RepeatPlan, type RowRepeat } from './repeat';
import { patternState, type PatternState, type Counter, type LibraryItem, type Note, type Override, type Rename } from './store';

const isComplete = (p: Partial<RepeatPlan>): p is RepeatPlan =>
  p.from != null && p.to != null && !!p.change && !!p.rows && planRows(p as RepeatPlan) != null;

type Tool = 'read' | 'counter' | 'fix' | 'bookmark' | 'note' | 'number';

interface PageView {
  n: number;
  width: number;
  height: number;
  el: HTMLDivElement;
  canvas: HTMLCanvasElement;
  marks: HTMLDivElement;   // scaled layer, PDF units
  picks: HTMLDivElement;   // scaled layer that multiplies onto the page, for highlights
  widgets: HTMLDivElement; // unscaled layer for counters / bookmark
  renderedZoom: number;
  rendering: Promise<void> | null;
}

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

const boxKey = (page: number, b: Box) => `${page}:${Math.round(b.x)}:${Math.round(b.y)}`;

const newId = () => Math.random().toString(36).slice(2, 9);

const repeatName = (r: RowRepeat) => `${r.unit === 'rnds' ? 'Rnds' : 'Rows'} ${r.first}–${r.first + r.rows - 1}`;

/**
 * The number a counter shows: the row (or repeat) you're on, from 1, staying on the
 * last one once it's done. The count underneath is rows finished. A chart counter's
 * count is already the chart row you're on.
 */
function counterShows(c: Counter): number {
  if (c.chart) return c.count;
  const per = c.repeat?.rows ?? 1;
  const on = Math.floor(c.count / per) + 1;
  return c.target != null ? Math.min(on, Math.ceil(c.target / per)) : on;
}

/** "3 / 10", or for a repeat counter "3 / 10 · row 2". */
function counterSummary(c: Counter): string {
  const r = c.repeat;
  const of = c.target != null ? ` / ${Math.ceil(c.target / (r?.rows ?? 1))}` : '';
  if (c.target != null && c.count >= c.target) return `${counterShows(c)}${of} ✓`;
  return `${counterShows(c)}${of}${r ? ` · ${r.unit === 'rnds' ? 'rnd' : 'row'} ${r.first + c.count % r.rows}` : ''}`;
}

/** A number as printed, with its unit if it's a measurement: 12, 2.5, 1/2, 12", 37cm. */
const NUMBER = /\d+(?:[.\/]\d+)?(?:\s?(?:["”″]|cm\b|mm\b|in\b))?/g;
/** Text right after a number that makes it a count of rows (so it can be a counter's goal). */
/** Where a word or phrase is printed: whole words only, any case. */
const wordRe = (w: string) => new RegExp(`(?<![A-Za-z0-9])${w.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')}(?![A-Za-z0-9])`, 'gi');
const ROWS_AFTER = /^[\s)\]}"”]*(rows?|rounds?|rnds?|times|repeats?)\b/i;

type Span = { x0: number; x1: number };
type Slot = { y: number; h: number; x?: number; w?: number };

export class Reader {
  private root: HTMLElement;
  private side!: HTMLElement;
  private scroller!: HTMLElement;
  private pagesEl!: HTMLElement;
  private views: PageView[] = [];
  private texts: (PageText | null)[] = [];
  private detection: Detection | null = null;
  private charts: Chart[] = [];
  private chartsKey = '';
  /** Each chart row's squares, once its rows have been lined up with the page image. */
  private chartGrid = new Map<string, (Span | null)[]>();
  private glossary = new Glossary([]);
  private glossaryEntries: GlossaryEntry[] = [];
  private state!: PatternState;
  private tool: Tool = 'read';
  private activeCounter: string | null = null;
  private ocrStatus = '';
  private saveTimer = 0;
  private observer!: IntersectionObserver;
  private destroyed = false;
  private editingSizes = false;
  private popover: HTMLElement | null = null;
  private refined = new Set<number>();
  /** The note that's open, or the changed number whose editor is open. */
  private openNote: string | null = null;
  private openOverride: string | null = null;

  constructor(root: HTMLElement, private doc: PdfDoc, private item: LibraryItem, private onBack: () => void) {
    this.root = root;
  }

  async mount() {
    this.state = await patternState.load(this.item.id);
    this.root.innerHTML = '';
    this.root.className = 'reader';
    this.side = h('aside', 'side');
    this.scroller = h('main', 'scroller');
    this.pagesEl = h('div', 'pages');
    this.scroller.append(this.pagesEl);
    this.root.append(this.side, this.scroller);

    this.observer = new IntersectionObserver(entries => {
      for (const e of entries) if (e.isIntersecting) {
        const v = this.views.find(v => v.el === e.target);
        if (v) this.renderPage(v);
      }
    }, { root: this.scroller, rootMargin: '600px 0px' });

    for (let n = 1; n <= this.doc.numPages; n++) {
      const page = await this.doc.getPage(n);
      const vp = page.getViewport({ scale: 1 });
      const el = h('div', 'page');
      const canvas = h('canvas');
      const picks = h('div', 'marks picks');
      const marks = h('div', 'marks');
      const widgets = h('div', 'widgets');
      el.append(canvas, picks, marks, widgets);
      el.dataset.page = String(n);
      this.pagesEl.append(el);
      const v: PageView = { n, width: vp.width, height: vp.height, el, canvas, marks, picks, widgets, renderedZoom: 0, rendering: null };
      this.views.push(v);
      this.wirePage(v);
      this.observer.observe(el);
    }
    if (!this.state.zoom) {
      const w = Math.max(...this.views.map(v => v.width));
      this.state.zoom = Math.max(0.6, Math.min(1.8, Math.round(((this.scroller.clientWidth - 64) / w) * 10) / 10));
    }
    this.layout();
    this.scroller.scrollTop = this.state.scrollTop;
    if (this.state.ruler) requestAnimationFrame(() => this.scrollToBookmark(false));
    this.scroller.addEventListener('scroll', () => { this.state.scrollTop = this.scroller.scrollTop; this.save(); }, { passive: true });
    document.addEventListener('keydown', this.onKey);
    document.addEventListener('pointerdown', this.onDocPointer, true);

    this.renderSide();
    this.texts = await readTextLayer(this.doc);
    for (const v of this.views) if (v.renderedZoom && this.texts[v.n - 1]?.source === 'pdf') {
      this.refined.add(v.n);
      this.texts[v.n - 1] = await refinePage(this.doc, v.n);
    }
    this.analyse();
    this.runOcr();
  }

  destroy() {
    this.destroyed = true;
    this.observer.disconnect();
    document.removeEventListener('keydown', this.onKey);
    document.removeEventListener('pointerdown', this.onDocPointer, true);
  }

  // ------------------------------------------------------------ analysis

  private async runOcr() {
    const todo = this.texts.map((t, i) => (t ? 0 : i + 1)).filter(Boolean);
    let done = 0;
    for (const n of todo) {
      if (this.destroyed) return;
      this.ocrStatus = `Reading page ${n} of ${this.doc.numPages} (this pattern is scanned/flattened, so it has to be read like a photo)…`;
      this.renderStatus();
      this.texts[n - 1] = await ocrPage(this.doc, this.item.id, n);
      done++;
      this.analyse();
    }
    this.ocrStatus = todo.length ? `Read ${done} image-only page${done === 1 ? '' : 's'} with OCR.` : '';
    this.renderStatus();
  }

  private analyseTimer = 0;
  private resnapped = false;
  private scheduleAnalyse() {
    clearTimeout(this.analyseTimer);
    this.analyseTimer = window.setTimeout(() => this.analyse(), 60);
  }

  private analyse() {
    const pages = this.texts.filter((t): t is PageText => !!t);
    this.detection = detect(pages, this.state.sizesOverride ?? undefined);
    // Re-analysis runs as each page renders; only redraw chart pages when the charts themselves change.
    const charts = detectCharts(pages);
    const key = charts.map(c => `${c.id}:${c.rows.length}:${c.rows[0].y.toFixed(1)}`).join();
    const redraw = new Set(key === this.chartsKey ? [] : [...this.charts, ...charts].map(c => c.page));
    // Keep the same charts otherwise: their rows have been lined up with the page image.
    if (redraw.size) { this.chartGrid.clear(); this.charts = charts; }
    this.chartsKey = key;
    this.glossaryEntries = parseGlossary(pages);
    const labels = new Set(this.detection.sizes.labels.map(l => l.toLowerCase()));
    this.glossary = new Glossary(this.glossaryEntries, labels);
    this.renderSide();
    for (const v of this.views) {
      this.drawMarks(v);
      if (redraw.has(v.n)) this.drawWidgets(v);
    }
    // A bookmark saved before steps were a thing covers one full-width line: snap it to its step.
    const r = this.state.ruler;
    if (!this.resnapped && r && r.w == null && this.texts[r.page - 1]) {
      this.resnapped = true;
      this.placeBookmark(r.page, -1, r.y + (r.h ?? 16) / 2);
    }
  }

  // ------------------------------------------------------------ layout & rendering

  private get zoom() { return this.state.zoom; }

  private layout() {
    for (const v of this.views) {
      const z = this.zoom;
      v.el.style.width = `${v.width * z}px`;
      v.el.style.height = `${v.height * z}px`;
      for (const layer of [v.marks, v.picks]) {
        layer.style.width = `${v.width}px`;
        layer.style.height = `${v.height}px`;
        layer.style.transform = `scale(${z})`;
      }
      this.drawWidgets(v);
    }
  }

  private async renderPage(v: PageView) {
    if (v.renderedZoom === this.zoom || v.rendering) return;
    const z = this.zoom;
    v.rendering = (async () => {
      const page = await this.doc.getPage(v.n);
      const dpr = window.devicePixelRatio || 1;
      const vp = page.getViewport({ scale: z * dpr });
      const c = document.createElement('canvas');
      c.width = Math.ceil(vp.width);
      c.height = Math.ceil(vp.height);
      await page.render({ canvas: c, viewport: vp }).promise;
      c.style.width = `${v.width * z}px`;
      c.style.height = `${v.height * z}px`;
      v.canvas.replaceWith(c);
      v.canvas = c;
      v.renderedZoom = z;
    })();
    await v.rendering;
    v.rendering = null;
    // Fonts for this page are loaded now, so character boxes can be made exact.
    if (!this.refined.has(v.n) && this.texts[v.n - 1]?.source === 'pdf') {
      this.refined.add(v.n);
      this.texts[v.n - 1] = await refinePage(this.doc, v.n);
      this.scheduleAnalyse();
    }
    this.drawMarks(v);
    // Charts read off the page image can be placed now.
    if (this.charts.some(c => c.page === v.n && !this.chartGrid.has(c.id))) this.drawWidgets(v);
    if (v.renderedZoom !== this.zoom) this.renderPage(v);
  }

  /** Background colour just outside a box, so dimming blends into tinted table cells. */
  private sampleBg(v: PageView, b: Box): string {
    if (!v.renderedZoom) return '#ffffff';
    const ctx = v.canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return '#ffffff';
    const s = v.canvas.width / v.width;
    const px = (x: number, y: number) => ctx.getImageData(Math.max(0, Math.round(x * s)), Math.max(0, Math.round(y * s)), 1, 1).data;
    const lum = (c: Uint8ClampedArray) => c[0] + c[1] + c[2];
    const lightest = (cs: Uint8ClampedArray[]) => cs.reduce((a, c) => (lum(c) > lum(a) ? c : a));
    // Prefer samples beside the box (same table row band); fall back to above/below if they hit ink.
    const my = b.y + b.h / 2;
    const side = lightest([px(b.x - 2, my), px(b.x - 4, my), px(b.x + b.w + 2, my), px(b.x + b.w + 4, my)]);
    const best = lum(side) > 360 ? side : lightest([side, px(b.x + b.w / 2, b.y - 2), px(b.x + b.w / 2, b.y + b.h + 2)]);
    return `rgb(${best[0]},${best[1]},${best[2]})`;
  }

  private drawMarks(v: PageView) {
    v.marks.innerHTML = '';
    v.picks.innerHTML = '';
    const d = this.detection;
    // A saved size may be out of range while scanned pages are still being read.
    const sel = d && this.state.sizeIndex != null && this.state.sizeIndex < d.sizes.count ? this.state.sizeIndex : null;
    const disabled = new Set(this.state.disabled);
    const fix = this.tool === 'fix';
    const add = (b: Box, cls: string, opts: { key?: string; dim?: boolean } = {}) => {
      const e = h('div', `mark ${cls}`);
      Object.assign(e.style, { left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px` });
      if (opts.dim) e.style.background = this.sampleBg(v, b);
      if (opts.key) {
        e.dataset.key = opts.key;
        if (disabled.has(opts.key)) e.classList.add('off');
      }
      // Highlights multiply onto the page so the ink shows through; in fix mode
      // everything sits in the clickable layer.
      (cls.startsWith('pick') && !fix ? v.picks : v.marks).append(e);
      return e;
    };
    const pad = (b: Box, p = 1): Box => ({ x: b.x - p, y: b.y - p * 0.6, w: b.w + 2 * p, h: b.h + p * 1.2 });

    // Abbreviation hints first, so faded text covers its underline.
    const text = this.texts[v.n - 1];
    if (text && this.tool === 'read') {
      for (const line of text.lines) for (const tk of tokens(line.text)) {
        const hit = this.glossary.lookup(tk.text);
        if (!hit) continue;
        const bs = line.boxes.slice(tk.start, tk.end);
        if (!bs.length) continue;
        const x0 = bs[0].x, x1 = bs[bs.length - 1].x + bs[bs.length - 1].w;
        const y0 = Math.min(...bs.map(b => b.y)), y1 = Math.max(...bs.map(b => b.y + b.h));
        // Chart squares read as stray letters; don't underline them.
        if (this.inChart(v.n, (x0 + x1) / 2, (y0 + y1) / 2)) continue;
        const e = add({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, `abbr${this.state.hints ? ' hint' : ''}`);
        e.dataset.term = tk.text;
      }
    }
    if (d && sel != null) {
      for (const g of d.groups) if (g.page === v.n) {
        g.values.forEach((val, i) => val.boxes.forEach(b => {
          const key = boxKey(v.n, b);
          add(pad(b), i === sel ? 'pick' : `dim ${this.state.mode}`, { key, dim: i !== sel });
        }));
      }
      for (const l of d.prefixLines) if (l.page === v.n) {
        add(pad(l.box, 2), l.sizeIndex === sel ? 'pick-line' : `dim ${this.state.mode}`, { key: boxKey(v.n, l.box), dim: l.sizeIndex !== sel });
      }
      for (const t of d.tables) if (t.page === v.n) {
        for (const c of t.cells) add(pad(c.box), c.sizeIndex === sel ? 'pick' : `dim ${this.state.mode}`, { key: boxKey(v.n, c.box), dim: c.sizeIndex !== sel });
        for (const hd of t.header) add(pad(hd.box), hd.sizeIndex === sel ? 'pick-head' : `dim ${this.state.mode}`, { key: boxKey(v.n, hd.box), dim: hd.sizeIndex !== sel });
      }
    }
    for (const a of this.state.hiddenAreas) if (a.page === v.n) {
      const e = add(a, `dim ${this.state.mode} area`, { dim: true });
      e.dataset.area = JSON.stringify(a);
    }

    if (fix) v.marks.classList.add('fixing'); else v.marks.classList.remove('fixing');
  }

  // ------------------------------------------------------------ page interaction

  private toPage(v: PageView, ev: MouseEvent) {
    const r = v.el.getBoundingClientRect();
    return { x: (ev.clientX - r.left) / this.zoom, y: (ev.clientY - r.top) / this.zoom };
  }

  private wirePage(v: PageView) {
    let drag: { x: number; y: number; el: HTMLDivElement } | null = null;

    v.el.addEventListener('pointerdown', ev => {
      const target = ev.target as HTMLElement;
      if (target.closest('.counter, .ruler-handle, .note, .ov-tag, .ov-edit')) return;
      const p = this.toPage(v, ev);
      if (this.openNote || this.openOverride) this.closeEditors();

      if (this.tool === 'counter') {
        this.addCounter(v.n, p.x, p.y);
        this.setTool('read');
        return;
      }
      if (this.tool === 'bookmark') {
        this.placeBookmark(v.n, p.x, p.y);
        this.setTool('read');
        return;
      }
      if (this.tool === 'note') {
        this.addNote(v.n, p.x, p.y);
        this.setTool('read');
        return;
      }
      if (this.tool === 'number') {
        // Stay in the tool if there's no number here, so you can try again.
        if (this.changeNumber(v.n, p.x, p.y)) this.setTool('read');
        return;
      }
      if (this.tool === 'fix') {
        const key = target.dataset.key;
        if (key) { this.toggleDisabled(key); return; }
        if (target.dataset.area) {
          const a = JSON.parse(target.dataset.area);
          this.state.hiddenAreas = this.state.hiddenAreas.filter(x => JSON.stringify(x) !== JSON.stringify(a));
          this.save(); this.drawMarks(v); return;
        }
        const el = h('div', 'drag-rect');
        v.marks.append(el);
        drag = { ...p, el };
        v.el.setPointerCapture(ev.pointerId);
        return;
      }
      if (target.dataset.term) {
        this.showAbbr(target.dataset.term, target);
      }
    });
    v.el.addEventListener('pointermove', ev => {
      if (!drag) return;
      const p = this.toPage(v, ev);
      Object.assign(drag.el.style, {
        left: `${Math.min(p.x, drag.x)}px`, top: `${Math.min(p.y, drag.y)}px`,
        width: `${Math.abs(p.x - drag.x)}px`, height: `${Math.abs(p.y - drag.y)}px`,
      });
    });
    v.el.addEventListener('pointerup', ev => {
      if (!drag) return;
      const p = this.toPage(v, ev);
      const a = { page: v.n, x: Math.min(p.x, drag.x), y: Math.min(p.y, drag.y), w: Math.abs(p.x - drag.x), h: Math.abs(p.y - drag.y) };
      drag.el.remove();
      drag = null;
      if (a.w > 4 && a.h > 4) { this.state.hiddenAreas.push(a); this.save(); this.drawMarks(v); }
    });
  }

  private toggleDisabled(key: string) {
    const s = new Set(this.state.disabled);
    if (s.has(key)) s.delete(key); else s.add(key);
    this.state.disabled = [...s];
    this.save();
    for (const v of this.views) this.drawMarks(v);
  }

  private showAbbr(term: string, anchor: HTMLElement) {
    const e = this.glossary.lookup(term);
    if (!e) return;
    this.closePopover();
    const pop = h('div', 'popover');
    const head = h('div', 'pop-head');
    head.append(h('span', 'pop-term', e.term), h('span', 'pop-meaning', e.meaning));
    pop.append(head);
    if (e.detail) pop.append(h('p', 'pop-detail', e.detail));
    pop.append(h('div', 'pop-src', e.source === 'pattern' ? 'From this pattern’s abbreviations' : 'From the general knitting glossary'));
    document.body.append(pop);
    const r = anchor.getBoundingClientRect();
    const pr = pop.getBoundingClientRect();
    let left = r.left + r.width / 2 - pr.width / 2;
    left = Math.max(12, Math.min(left, window.innerWidth - pr.width - 12));
    let top = r.bottom + 8;
    if (top + pr.height > window.innerHeight - 12) top = r.top - pr.height - 8;
    Object.assign(pop.style, { left: `${left}px`, top: `${top}px` });
    this.popover = pop;
  }

  private closePopover() { this.popover?.remove(); this.popover = null; }

  private onDocPointer = (ev: PointerEvent) => {
    if (this.popover && !this.popover.contains(ev.target as Node) && !(ev.target as HTMLElement).dataset?.term) this.closePopover();
  };

  // ------------------------------------------------------------ counters

  private addCounter(page: number, x: number, y: number) {
    // On (or right beside) a chart, the counter steps through its rows, starting on the first.
    const chart = this.chartNear(page, x, y);
    // Under "work rows 1-2 below 10 times", it counts the rows and the repeats.
    const found = chart ? null : this.findRowRepeat(page, x, y);
    const repeat: RowRepeat | null = found ? { rows: found.rows, first: found.first, unit: found.unit } : null;
    let target = chart ? chart.rows[chart.rows.length - 1].n
      : found ? this.timesGoal(page, found.y, found.times, found.rows)
      : this.overrideGoal(page, y) ?? this.nearbySizeValue(page, y);
    let plan: RepeatPlan | null = null;
    if (target == null && !repeat) {
      const found = this.findRepeat(page, y);
      if (found && isComplete(found)) { plan = found; target = planRows(found); }
    }
    const c: Counter = {
      id: newId(),
      page, x, y,
      // A "-" for your size means those rows aren't worked in it.
      label: chart ? 'Chart' : repeat ? `${repeatName(repeat)}${target == null ? ' · not your size' : ''}` : `Counter ${this.state.counters.length + 1}`,
      count: chart ? chart.rows[0].n : 0,
      target,
      plan,
      repeat,
      chart: chart?.id ?? null,
    };
    this.state.counters.push(c);
    this.activeCounter = c.id;
    this.save();
    this.drawWidgets(this.views[page - 1]);
    this.renderSide();
  }

  /** If a counter is dropped beside "… 28[30:32] rows", use the selected size's number as its goal. */
  private nearbySizeValue(page: number, y: number): number | null {
    const d = this.detection, sel = this.state.sizeIndex;
    if (!d || sel == null) return null;
    let best: { dist: number; val: string } | null = null;
    for (const g of d.groups) if (g.page === page) {
      // Only counts of rows/rounds/repeats make sense as a goal, not stitch counts.
      if (!ROWS_AFTER.test(g.after)) continue;
      const b = g.values[sel].boxes[0];
      if (!b) continue;
      const dist = Math.abs(b.y + b.h / 2 - y);
      if (dist < 24 && (!best || dist < best.dist)) best = { dist, val: g.values[sel].text };
    }
    const n = best ? parseFloat(best.val) : NaN;
    return Number.isInteger(n) ? n : null;
  }

  /** "Repeat … until you have 56 (64, 72, 80) sts" near this spot, for the selected size. */
  private findRepeat(page: number, y: number): Partial<RepeatPlan> | null {
    const d = this.detection, sel = this.state.sizeIndex;
    if (!d || sel == null) return null;
    return detectRepeat(this.texts[page - 1] ?? undefined, d, sel, page, y);
  }

  /** "Work rows 1-2 below 5 (6, 7)(10, 11) times" at or above this spot, for the selected size. */
  private findRowRepeat(page: number, x: number, y: number) {
    const d = this.detection, sel = this.state.sizeIndex;
    if (!d || sel == null) return null;
    return detectRowRepeat(this.texts[page - 1] ?? undefined, d, sel, page, x, y);
  }

  /** The goal in rows for "N times": your number if you've changed it, else the printed one. */
  private timesGoal(page: number, y: number, times: number | null, rows: number): number | null {
    const o = this.visibleOverrides().find(o => o.page === page && Math.abs(o.y + o.h / 2 - y) < 6);
    const n = (o && this.overrideRows(o)) ?? times;
    return n ? n * rows : null;
  }

  /** A labelled number box for the counter's little forms. */
  private formField(form: HTMLElement, label: string, value: number | undefined, title: string) {
    const inp = h('input', 'c-target') as HTMLInputElement;
    inp.inputMode = 'numeric';
    inp.value = value != null ? String(value) : '';
    const l = h('label', 'c-pf');
    l.title = title;
    l.append(h('span', '', label), inp);
    form.append(l);
    return inp;
  }

  /** The "work rows 1-2 N times" form: which rows repeat, and how many times. */
  private repeatForm(c: Counter, done: () => void, untilSts: () => void): HTMLElement {
    const found = c.repeat ? null : this.findRowRepeat(c.page, c.x, c.y);
    const guess = c.repeat ?? found;
    const times = c.repeat ? (c.target != null ? Math.ceil(c.target / c.repeat.rows) : undefined) : found?.times ?? undefined;
    const form = h('div', 'c-plan-form');
    const field = (label: string, value: number | undefined, title: string) => this.formField(form, label, value, title);
    const first = field('First row', guess?.first ?? 1, 'The pattern’s number for the first repeated row, e.g. 1 in “rows 1-2”');
    const rows = field('Rows per repeat', guess?.rows, 'How many rows or rounds are repeated, e.g. 2 for “rows 1-2”');
    const count = field('Times', times, 'How many times to work them (leave empty to just keep counting)');
    const msg = h('div', 'c-pf-msg');
    if (found) msg.textContent = 'Filled in from the pattern. Check these against it.';
    const ok = h('button', 'c-mini', 'Set');
    const clear = h('button', 'c-mini', c.repeat ? 'Stop using' : 'Cancel');
    const other = h('button', 'c-mini', 'Until… sts');
    other.title = 'Work out the goal from stitch counts, for “repeat until you have N sts”';
    const btns = h('div', 'c-row c-pf-btns');
    btns.append(other, ok, clear);
    form.append(msg, btns);
    ok.onclick = () => {
      const num = (i: HTMLInputElement) => parseInt(i.value, 10);
      const r: RowRepeat = { rows: num(rows), first: num(first), unit: guess?.unit ?? 'rows' };
      const n = count.value.trim() ? num(count) : null;
      if (!(r.rows >= 1 && r.rows <= 50 && r.first >= 0) || (n != null && !(n >= 1))) {
        msg.textContent = 'Rows per repeat and first row need whole numbers; times can be empty.'; return;
      }
      if (c.label === `Counter ${this.state.counters.indexOf(c) + 1}` || (c.repeat && c.label === repeatName(c.repeat))) c.label = repeatName(r);
      c.repeat = r; c.plan = null; c.target = n != null ? n * r.rows : null;
      this.save(); this.renderSide(); done();
    };
    clear.onclick = () => {
      if (c.repeat) { c.repeat = null; c.target = null; this.save(); this.renderSide(); }
      done();
    };
    other.onclick = () => { form.remove(); untilSts(); };
    return form;
  }

  /** The "until … sts" form: start, target and shaping per repeat, which set the goal in rows. */
  private planForm(c: Counter, done: () => void): HTMLElement {
    const guess: Partial<RepeatPlan> = c.plan ?? this.findRepeat(c.page, c.y) ?? {};
    const form = h('div', 'c-plan-form');
    const field = (label: string, value: number | undefined, title: string) => this.formField(form, label, value, title);
    const from = field('Start sts', guess.from, 'Stitches on your needles before you start repeating');
    const to = field('Until sts', guess.to, 'The stitch count to stop at');
    const change = field('± per repeat', guess.change, 'Stitches decreased (or increased) in one repeat');
    const rows = field('Rows per repeat', guess.rows, 'How many rows or rounds are repeated');
    const msg = h('div', 'c-pf-msg');
    if (!c.plan && guess.to != null) msg.textContent = 'Filled in from the pattern. Check these against it.';
    const ok = h('button', 'c-mini', 'Set goal');
    const clear = h('button', 'c-mini', c.plan ? 'Stop using' : 'Cancel');
    const btns = h('div', 'c-row c-pf-btns');
    btns.append(ok, clear);
    form.append(msg, btns);
    ok.onclick = () => {
      const num = (i: HTMLInputElement) => parseInt(i.value, 10);
      const p: RepeatPlan = { from: num(from), to: num(to), change: Math.abs(num(change)), rows: num(rows), at: guess.at ?? 1, unit: guess.unit ?? 'rows' };
      const goal = [p.from, p.to, p.change, p.rows].every(n => Number.isFinite(n) && n >= 0) ? planRows(p) : null;
      if (goal == null) { msg.textContent = 'Fill in all four with whole numbers (start and until can’t match).'; return; }
      c.plan = p; c.repeat = null; c.target = goal;
      this.save(); this.renderSide(); done();
    };
    clear.onclick = () => {
      if (c.plan) { c.plan = null; c.target = null; this.save(); this.renderSide(); }
      done();
    };
    return form;
  }

  private drawWidgets(v: PageView) {
    v.widgets.innerHTML = '';
    const z = this.zoom;
    const place = (el: HTMLElement, b: Box) => Object.assign(el.style, { left: `${b.x * z}px`, top: `${b.y * z}px`, width: `${b.w * z}px`, height: `${b.h * z}px` });

    // A counter on a chart lights up the row it's on.
    for (const c of this.state.counters) {
      const chart = c.chart ? this.charts.find(ch => ch.id === c.chart && ch.page === v.n) : null;
      const row = chart?.rows.find(r => r.n === c.count);
      if (!chart || !row) continue;
      const el = h('div', 'chart-row');
      place(el, this.chartRowBox(chart, row));
      el.title = `${c.label}: row ${row.n}`;
      v.widgets.append(el);
    }
    for (const c of this.state.counters.filter(c => c.page === v.n)) {
      const el = h('div', 'counter');
      if (c.id === this.activeCounter) el.classList.add('active');
      if (c.target != null && c.count >= c.target) el.classList.add('done');
      el.style.left = `${c.x * z}px`;
      el.style.top = `${c.y * z}px`;

      const grip = h('div', 'c-grip', '⋮⋮');
      grip.title = 'Drag to move';
      const label = h('input', 'c-label') as HTMLInputElement;
      label.value = c.label;
      label.addEventListener('input', () => { c.label = label.value; this.save(); this.renderSide(); });
      const minus = h('button', 'c-btn', '−');
      minus.title = 'Down one (↓ or −)';
      const num = h('div', 'c-num');
      const plus = h('button', 'c-btn c-plus', '+');
      plus.title = 'Up one (Space, ↑ or +)';
      const tgt = h('input', 'c-target') as HTMLInputElement;
      tgt.placeholder = 'goal';
      tgt.inputMode = 'numeric';
      const per = c.repeat?.rows ?? 1;
      tgt.value = c.target != null ? String(Math.ceil(c.target / per)) : '';
      const planBtn = h('button', 'c-mini', c.plan ? 'Plan' : c.repeat ? 'Repeat' : 'Repeat…');
      planBtn.title = c.plan ? 'Work out the goal from stitch counts, for “repeat until you have N sts”'
        : 'Count repeats of a few rows (“work rows 1-2 10 times”), or until you have N sts';
      const more = h('div', 'c-more');
      const reset = h('button', 'c-mini', 'Reset');
      const remove = h('button', 'c-mini', 'Remove');
      more.append(reset, remove);
      const bar = h('div', 'c-bar');
      const fill = h('div', 'c-fill');
      bar.append(fill);
      const sts = h('div', 'c-sts');
      const reps = h('div', 'c-reps');

      const paint = () => {
        num.innerHTML = '';
        const r = c.repeat;
        // A repeat counter shows the repeat you're on; the row within it shows below.
        num.append(String(counterShows(c)));
        if (c.target != null) num.append(h('span', 'c-of', ` / ${Math.ceil(c.target / per)}`));
        reps.innerHTML = '';
        reps.style.display = r ? '' : 'none';
        if (r) {
          const u = r.unit === 'rnds' ? 'Rnd' : 'Row';
          if (c.target != null && c.count >= c.target) reps.append(`All ${Math.ceil(c.target / r.rows)} done`);
          else {
            reps.append(h('span', 'c-reps-l', u));
            for (let i = 0; i < r.rows; i++) reps.append(h('span', `c-pip${i === c.count % r.rows ? ' on' : i < c.count % r.rows ? ' past' : ''}`, String(r.first + i)));
          }
        }
        fill.style.width = c.target ? `${Math.min(100, (c.count / c.target) * 100)}%` : '0';
        bar.style.display = c.target ? '' : 'none';
        el.classList.toggle('done', c.target != null && c.count >= c.target);
        sts.innerHTML = '';
        sts.style.display = c.plan ? '' : 'none';
        if (c.plan) {
          const p = c.plan, u = p.unit === 'rnds' ? 'rnd' : 'row';
          // n is the row you're on, so show the stitches you'll have once it's done.
          const n = c.count + 1, finished = c.target != null && c.count >= c.target;
          if (finished) sts.append(h('b', '', `${p.to} sts`), ' · done');
          else sts.append(h('b', '', `${stitchesAfter(p, n)} sts`), ` after this ${u} · stop at ${p.to}`);
          if (!finished) {
            const word = p.to < p.from ? 'dec' : 'inc';
            const shaping = n >= p.at && (n - p.at) % p.rows === 0;
            // The last shaping row only needs part of the usual shaping when the counts don't divide evenly.
            const odd = unevenLast(p);
            const each = shaping && odd && n === c.target ? odd : p.change;
            const what = shaping ? `${word === 'dec' ? 'Decrease' : 'Increase'} ${u} (${word === 'dec' ? '−' : '+'}${each})` : `Plain ${u}, no ${word}s`;
            const tip = h('div', `c-sts-tip${shaping ? ' shaping' : ''}`, `${u === 'rnd' ? 'Rnd' : 'Row'} ${n}: ${what}`);
            if (each !== p.change) tip.append(h('div', '', `Only ${each} ${word} this time, not ${p.change}.`));
            sts.append(tip);
          }
        }
      };
      paint();
      const bump = (d: number) => {
        c.count = Math.max(0, c.count + d); paint(); this.save(); this.renderSide();
        if (c.chart) this.drawWidgets(v);
      };
      minus.onclick = () => bump(-1);
      plus.onclick = () => bump(1);
      reset.onclick = () => { c.count = 0; paint(); this.save(); this.renderSide(); if (c.chart) this.drawWidgets(v); };
      remove.onclick = () => {
        this.state.counters = this.state.counters.filter(x => x.id !== c.id);
        if (this.activeCounter === c.id) this.activeCounter = null;
        this.save(); this.drawWidgets(v); this.renderSide();
      };
      tgt.addEventListener('input', () => {
        const n = parseInt(tgt.value, 10);
        c.target = Number.isFinite(n) && n > 0 ? n * per : null;
        // A goal typed by hand replaces the stitch-count plan.
        if (c.plan) { c.plan = null; planBtn.textContent = 'Until… sts'; }
        paint(); this.save();
      });
      el.addEventListener('pointerdown', () => {
        if (this.activeCounter !== c.id) {
          this.activeCounter = c.id;
          for (const w of this.root.querySelectorAll('.counter')) w.classList.toggle('active', w === el);
        }
      });

      // Drag by the grip.
      grip.addEventListener('pointerdown', ev => {
        ev.preventDefault();
        grip.setPointerCapture(ev.pointerId);
        const sx = ev.clientX, sy = ev.clientY, ox = c.x, oy = c.y;
        const move = (e: PointerEvent) => {
          c.x = ox + (e.clientX - sx) / z; c.y = oy + (e.clientY - sy) / z;
          el.style.left = `${c.x * z}px`; el.style.top = `${c.y * z}px`;
        };
        const up = () => { grip.removeEventListener('pointermove', move); this.save(); };
        grip.addEventListener('pointermove', move);
        grip.addEventListener('pointerup', up, { once: true });
      });

      const row1 = h('div', 'c-row');
      row1.append(grip, label, planBtn);
      const row2 = h('div', 'c-row c-main');
      row2.append(minus, num, plus);
      const row3 = h('div', 'c-row c-foot');
      row3.append(h('span', 'c-goal-l', c.repeat ? 'Times' : 'Goal'), tgt, more);
      el.append(row1, row2, reps, bar, sts, row3);
      planBtn.onclick = () => {
        const open = el.querySelector('.c-plan-form');
        if (open) { open.remove(); return; }
        const redraw = () => this.drawWidgets(v);
        const untilSts = () => el.append(this.planForm(c, redraw));
        if (c.plan) untilSts();
        else el.append(this.repeatForm(c, redraw, untilSts));
      };
      v.widgets.append(el);
    }

    // Bookmark: a highlighter strip on the line you're up to, with a ribbon to drag it.
    if (this.state.ruler?.page === v.n) {
      const r = this.state.ruler;
      const el = h('div', 'ruler');
      el.style.top = `${r.y * z}px`;
      el.style.height = `${(r.h ?? 16) * z}px`;
      // On a chart it covers just the row's squares.
      if (r.w != null) Object.assign(el.style, { left: `${(r.x ?? 0) * z}px`, width: `${r.w * z}px`, right: 'auto' });
      const handle = h('div', 'ruler-handle');
      handle.title = 'Your bookmark · drag to move · Shift + ↑/↓ moves it step by step';
      el.append(handle);
      handle.addEventListener('pointerdown', ev => {
        ev.preventDefault();
        handle.setPointerCapture(ev.pointerId);
        const sy = ev.clientY, oy = r.y;
        const move = (e: PointerEvent) => {
          r.y = Math.max(0, Math.min(v.height - 10, oy + (e.clientY - sy) / z));
          el.style.top = `${r.y * z}px`;
        };
        handle.addEventListener('pointermove', move);
        handle.addEventListener('pointerup', () => {
          handle.removeEventListener('pointermove', move);
          // A chart-row bookmark stays in its chart; a line bookmark stays on text.
          this.placeBookmark(v.n, r.w != null ? (r.x ?? 0) + r.w / 2 : v.width / 2, r.y + (r.h ?? 16) / 2);
        }, { once: true });
      });
      v.widgets.append(el);
    }
    this.drawChanges(v);
  }

  /** Text on a page as bookmark positions in reading order: whole steps, each within its column. Charts have their own rows. */
  private lineSlots(page: number): Required<Slot>[] {
    const t = this.texts[page - 1];
    if (!t) return [];
    return textSlots(textLikeLines(t.lines, l => this.inChart(page, l.bbox.x + l.bbox.w / 2, l.bbox.y + l.bbox.h / 2)), t.width);
  }

  /** The chart row a bookmark is on, if it's on one. */
  private rulerRow(r: NonNullable<PatternState['ruler']>): { chart: Chart; row: ChartRow } | null {
    if (r.w == null || !this.inChart(r.page, (r.x ?? 0) + r.w / 2, r.y + (r.h ?? 16) / 2)) return null;
    for (const chart of this.charts) if (chart.page === r.page) {
      const row = chart.rows.find(x => Math.abs(x.y - r.y) < x.h / 3);
      if (row) return { chart, row };
    }
    return null;
  }

  private placeBookmark(page: number, x: number, y: number) {
    // On a chart, snap to its rows; anywhere else, to text lines (a column beside the chart included).
    const chart = chartAt(this.charts, page, x, y, this.gridX);
    const slots = chart ? chart.rows.map(row => this.chartRowBox(chart, row)) : this.lineSlots(page);
    // The step under the click, else the nearest one (by its edge) in the click's column.
    const dist = (s: Required<Slot>) => Math.max(0, s.y - y, y - (s.y + s.h));
    const inCol = (s: Required<Slot>) => x >= s.x && x <= s.x + s.w;
    const pool = slots.some(inCol) ? slots.filter(inCol) : slots;
    const near = pool.reduce<Required<Slot> | null>((best, s) => !best || dist(s) < dist(best) ? s : best, null);
    const old = this.state.ruler?.page;
    this.state.ruler = near && dist(near) < 30 ? { page, ...near } : { page, y: y - 8, h: 16 };
    if (old && old !== page) this.drawWidgets(this.views[old - 1]);
    this.drawWidgets(this.views[page - 1]);
    this.save(); this.renderSide();
  }

  private moveRuler(dir: number) {
    const r = this.state.ruler;
    if (!r) return;
    // Step to the next text line, carrying on to the next/previous page at the ends.
    let page = r.page;
    let slots = this.lineSlots(page);
    let next: Slot | undefined;
    const on = this.rulerRow(r);
    if (on) {
      // In a chart, ↑ is the next row up (row numbers count up the page); past its top or bottom row, back to text.
      const row = on.chart.rows.find(x => x.n === on.row.n - dir);
      const edge = dir > 0 ? on.chart.box.y + on.chart.box.h : on.chart.box.y;
      // Out of the chart: the text just past it, in its own column if there's any there.
      const b = on.chart.box;
      const col = slots.filter(s => s.x < b.x + b.w && s.x + s.w > b.x);
      const pool = col.length ? col : slots;
      next = row ? this.chartRowBox(on.chart, row)
        : dir > 0 ? pool.find(s => s.y + s.h / 2 > edge) : [...pool].reverse().find(s => s.y + s.h / 2 < edge);
    } else {
      // The step the bookmark is on (an older bookmark may be a bare line), then the next in reading order.
      const cx = r.w != null ? (r.x ?? 0) + r.w / 2 : null, cy = r.y + (r.h ?? 16) / 2;
      const i = slots.findIndex(s => (cx == null || (cx >= s.x && cx <= s.x + s.w)) && cy >= s.y && cy <= s.y + s.h);
      next = i >= 0 ? slots[i + dir]
        : dir > 0 ? slots.find(s => s.y > r.y + 3) : [...slots].reverse().find(s => s.y < r.y - 3);
    }
    while (!next && (dir > 0 ? page < this.views.length : page > 1)) {
      page += dir;
      slots = this.lineSlots(page);
      next = dir > 0 ? slots[0] : slots[slots.length - 1];
    }
    if (!next) {
      const v = this.views[r.page - 1];
      next = { y: Math.max(0, Math.min(v.height - 16, r.y + dir * 16)), h: r.h ?? 16, x: r.x, w: r.w };
    }
    const old = r.page;
    this.state.ruler = { page, ...next };
    if (old !== page) this.drawWidgets(this.views[old - 1]);
    this.drawWidgets(this.views[page - 1]);
    this.scrollToBookmark(false);
    this.save(); this.renderSide();
  }

  /** Bring the bookmark into view (always when jumping; only if off-screen when nudging). */
  private scrollToBookmark(force: boolean) {
    const r = this.state.ruler;
    if (!r) return;
    const v = this.views[r.page - 1];
    const top = v.el.offsetTop + r.y * this.zoom;
    const sc = this.scroller;
    const visible = top > sc.scrollTop + 60 && top < sc.scrollTop + sc.clientHeight - 80;
    if (force || !visible) sc.scrollTo({ top: top - sc.clientHeight / 3, behavior: force ? 'smooth' : 'auto' });
  }

  // ------------------------------------------------------------ your changes: notes and numbers

  private addNote(page: number, x: number, y: number) {
    const n: Note = { id: newId(), page, x, y, text: '' };
    this.state.notes.push(n);
    this.openNote = n.id;
    this.drawWidgets(this.views[page - 1]);
    this.view(page, y);
    (this.root.querySelector(`.note[data-id="${n.id}"] textarea`) as HTMLTextAreaElement | null)?.focus();
  }

  /** The number printed at this spot, if there is one. */
  private numberAt(page: number, x: number, y: number): { box: Box; text: string; after: string } | null {
    for (const l of this.texts[page - 1]?.lines ?? []) {
      const b = l.bbox;
      if (y < b.y - 2 || y > b.y + b.h + 2 || x < b.x - 4 || x > b.x + b.w + 4) continue;
      let best: { dist: number; box: Box; text: string; after: string } | null = null;
      for (const m of l.text.matchAll(NUMBER)) {
        const bs = l.boxes.slice(m.index, m.index + m[0].length);
        if (!bs.length) continue;
        const x0 = bs[0].x, x1 = bs[bs.length - 1].x + bs[bs.length - 1].w;
        const dist = x < x0 ? x0 - x : x > x1 ? x - x1 : 0;
        if (dist < 4 && (!best || dist < best.dist)) {
          const y0 = Math.min(...bs.map(c => c.y)), y1 = Math.max(...bs.map(c => c.y + c.h));
          best = { dist, box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, text: m[0], after: l.text.slice(m.index + m[0].length) };
        }
      }
      if (best) return best;
    }
    return null;
  }

  /** Click a printed number to put your own in its place (or edit the one already there). */
  private changeNumber(page: number, x: number, y: number): boolean {
    const hit = this.numberAt(page, x, y);
    if (!hit) return false;
    const size = this.state.sizeIndex;
    let o = this.state.overrides.find(o => o.page === page && o.size === size && Math.abs(o.x - hit.box.x) < 2 && Math.abs(o.y - hit.box.y) < 2);
    if (!o) {
      o = { id: newId(), page, ...hit.box, from: hit.text, to: '', why: '', size, rows: ROWS_AFTER.test(hit.after) };
      this.state.overrides.push(o);
    }
    this.openOverride = o.id;
    this.drawWidgets(this.views[page - 1]);
    (this.root.querySelector('.ov-edit input') as HTMLInputElement | null)?.focus();
    return true;
  }

  /** Changed numbers that show for the size you've picked. */
  private visibleOverrides(): Override[] {
    return this.state.overrides.filter(o => o.size == null || o.size === this.state.sizeIndex);
  }

  /** The whole number in yours, if it counts rows (so it can be a counter's goal). */
  private overrideRows(o: Override): number | null {
    if (!o.rows && !/\b(rows?|rounds?|rnds?)\b/i.test(o.to)) return null;
    const n = parseInt(o.to, 10);
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  /** Your number for rows on this line, for a counter dropped beside it. */
  private overrideGoal(page: number, y: number): number | null {
    const near = this.visibleOverrides().filter(o => o.page === page && Math.abs(o.y + o.h / 2 - y) < 24 && this.overrideRows(o) != null);
    near.sort((a, b) => Math.abs(a.y + a.h / 2 - y) - Math.abs(b.y + b.h / 2 - y));
    return near.length ? this.overrideRows(near[0]) : null;
  }

  /** Counters beside a changed number that were counting to the old one count to the new one. */
  private retarget(o: Override, from: number | null, to: number | null) {
    if (from == null || to == null || from === to) return;
    for (const c of this.state.counters) {
      if (c.page !== o.page || c.plan || c.chart) continue;
      // A repeat counter's goal is times × rows, and it sits under the "N times" line.
      const per = c.repeat?.rows ?? 1, dy = o.y + o.h / 2 - c.y;
      const near = c.repeat ? dy < 20 && dy > -130 : Math.abs(dy) < 24;
      if (near && c.target === from * per) c.target = to * per;
    }
  }

  private closeEditors() {
    const o = this.state.overrides.find(o => o.id === this.openOverride);
    const n = this.state.notes.find(n => n.id === this.openNote);
    // One that was never filled in goes away.
    if (o && !o.to.trim()) this.state.overrides = this.state.overrides.filter(x => x !== o);
    if (n && !n.text.trim()) this.state.notes = this.state.notes.filter(x => x !== n);
    this.openOverride = this.openNote = null;
    for (const p of new Set([o?.page, n?.page])) if (p) this.drawWidgets(this.views[p - 1]);
    this.save(); this.renderSide();
  }

  /** Scroll a spot on a page into view. */
  private view(page: number, y: number) {
    const v = this.views[page - 1];
    const top = v.el.offsetTop + y * this.zoom, sc = this.scroller;
    if (top < sc.scrollTop + 60 || top > sc.scrollTop + sc.clientHeight - 200) sc.scrollTo({ top: top - sc.clientHeight / 3, behavior: 'smooth' });
  }

  /** Each place a replaced word is printed on a page. */
  private renameHits(page: number, r: Rename): Box[] {
    if (!r.from.trim()) return [];
    const re = wordRe(r.from), out: Box[] = [];
    for (const l of this.texts[page - 1]?.lines ?? []) for (const m of l.text.matchAll(re)) {
      const bs = l.boxes.slice(m.index, m.index + m[0].length);
      if (!bs.length) continue;
      const y0 = Math.min(...bs.map(c => c.y)), y1 = Math.max(...bs.map(c => c.y + c.h));
      out.push({ x: bs[0].x, y: y0, w: bs[bs.length - 1].x + bs[bs.length - 1].w - bs[0].x, h: y1 - y0 });
    }
    return out;
  }

  private drawChanges(v: PageView) {
    const z = this.zoom;
    for (const r of this.state.renames) if (r.to.trim()) for (const b of this.renameHits(v.n, r)) {
      const strike = h('div', 'ov-strike');
      Object.assign(strike.style, { left: `${(b.x - 1) * z}px`, top: `${b.y * z}px`, width: `${(b.w + 2) * z}px`, height: `${b.h * z}px` });
      const tag = h('button', 'ov-tag', r.to);
      Object.assign(tag.style, { left: `${(b.x - 2) * z}px`, top: `${b.y * z}px`, fontSize: `${Math.max(11, b.h * z * 1.05)}px` });
      tag.title = `Pattern: ${r.from} · replaced everywhere · click to change`;
      tag.onclick = () => {
        const inp = this.side.querySelector(`.rn[data-id="${r.id}"] .rn-to`) as HTMLInputElement | null;
        inp?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        inp?.focus();
      };
      v.widgets.append(strike, tag);
    }
    for (const o of this.visibleOverrides().filter(o => o.page === v.n)) {
      const editing = o.id === this.openOverride;
      // The printed number stays readable underneath, struck through.
      const strike = h('div', 'ov-strike');
      Object.assign(strike.style, { left: `${(o.x - 1) * z}px`, top: `${o.y * z}px`, width: `${(o.w + 2) * z}px`, height: `${o.h * z}px` });
      if (o.to || editing) v.widgets.append(strike);
      if (o.to) {
        // Yours, pencilled in just above it.
        const tag = h('button', 'ov-tag', o.to);
        Object.assign(tag.style, { left: `${(o.x - 2) * z}px`, top: `${o.y * z}px`, fontSize: `${Math.max(11, o.h * z * 1.05)}px` });
        tag.title = `Pattern: ${o.from}${o.why ? ` · ${o.why}` : ''} · click to change`;
        tag.onclick = () => { this.closeEditors(); this.openOverride = o.id; this.drawWidgets(v); (v.widgets.querySelector('.ov-edit input') as HTMLInputElement | null)?.focus(); };
        v.widgets.append(tag);
      }
      if (editing) v.widgets.append(this.overrideEditor(o, v));
    }
    for (const n of this.state.notes.filter(n => n.page === v.n)) {
      const open = n.id === this.openNote;
      const el = h('div', `note${open ? ' open' : ''}`);
      el.dataset.id = n.id;
      el.style.left = `${n.x * z}px`;
      el.style.top = `${n.y * z}px`;
      const pin = h('button', 'note-pin');
      pin.title = open ? 'Close · drag to move' : `${n.text} · drag to move`;
      el.append(pin);
      if (open) {
        const card = h('div', 'note-card');
        const ta = h('textarea', 'note-text') as HTMLTextAreaElement;
        ta.value = n.text;
        ta.placeholder = 'Your note, e.g. Short sleeves: rib in Emerald';
        ta.rows = 3;
        ta.addEventListener('input', () => { n.text = ta.value; this.save(); });
        ta.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); this.closeEditors(); } });
        const foot = h('div', 'note-foot');
        const done = h('button', 'c-mini', 'Done');
        done.onclick = () => this.closeEditors();
        const rm = h('button', 'c-mini', 'Remove');
        rm.onclick = () => { n.text = ''; this.closeEditors(); };
        foot.append(rm, done);
        card.append(ta, foot);
        el.append(card);
      } else if (n.text) {
        el.append(h('div', 'note-peek', n.text));
      }
      // Click the pin to open or close it; drag it to move.
      pin.addEventListener('pointerdown', ev => {
        ev.preventDefault();
        pin.setPointerCapture(ev.pointerId);
        const sx = ev.clientX, sy = ev.clientY, ox = n.x, oy = n.y;
        let moved = false;
        const move = (e: PointerEvent) => {
          if (Math.abs(e.clientX - sx) + Math.abs(e.clientY - sy) > 3) moved = true;
          n.x = ox + (e.clientX - sx) / z; n.y = oy + (e.clientY - sy) / z;
          el.style.left = `${n.x * z}px`; el.style.top = `${n.y * z}px`;
        };
        pin.addEventListener('pointermove', move);
        pin.addEventListener('pointerup', () => {
          pin.removeEventListener('pointermove', move);
          if (moved) { this.save(); this.renderSide(); return; }
          if (open) { this.closeEditors(); return; }
          this.closeEditors();
          this.openNote = n.id;
          this.drawWidgets(v);
          (v.widgets.querySelector('.note.open textarea') as HTMLTextAreaElement | null)?.focus();
        }, { once: true });
      });
      v.widgets.append(el);
    }
  }

  private overrideEditor(o: Override, v: PageView): HTMLElement {
    const z = this.zoom;
    const form = h('div', 'ov-edit');
    Object.assign(form.style, { left: `${o.x * z}px`, top: `${(o.y + o.h) * z + 6}px` });
    form.append(h('div', 'ov-from', `Pattern says ${o.from}${o.size != null ? ` for size ${this.detection?.sizes.labels[o.size] ?? o.size + 1}` : ''}`));
    const field = (label: string, value: string, placeholder: string) => {
      const inp = h('input', 'ov-in') as HTMLInputElement;
      inp.value = value;
      inp.placeholder = placeholder;
      const l = h('label', 'ov-f');
      l.append(h('span', '', label), inp);
      form.append(l);
      return inp;
    };
    const to = field('Yours', o.to, o.rows ? `e.g. ${o.from} rows` : 'e.g. 48 rounds');
    const why = field('Why', o.why, 'optional, e.g. cropped to my waist');
    const btns = h('div', 'c-row ov-btns');
    const rm = h('button', 'c-mini', o.to ? 'Use the pattern’s' : 'Cancel');
    const ok = h('button', 'btn', 'Save');
    btns.append(rm, ok);
    form.append(btns);
    const save = () => {
      const before = this.overrideRows(o) ?? parseInt(o.from, 10);
      o.to = to.value.trim(); o.why = why.value.trim();
      this.retarget(o, before, this.overrideRows(o));
      this.closeEditors();
      this.drawWidgets(v);
    };
    ok.onclick = save;
    rm.onclick = () => {
      // Back to the printed number: counters that were counting to yours go back to the pattern's.
      const printed = parseInt(o.from, 10);
      if (o.rows) this.retarget(o, this.overrideRows(o), Number.isFinite(printed) ? printed : null);
      o.to = '';
      this.closeEditors();
      this.drawWidgets(v);
    };
    for (const inp of [to, why]) inp.addEventListener('keydown', e => {
      if (e.key === 'Enter') save();
      if (e.key === 'Escape') { e.stopPropagation(); this.closeEditors(); }
    });
    return form;
  }

  // ------------------------------------------------------------ charts

  /**
   * Where a chart row's squares are. The first time the page image is ready, this also lines the
   * rows up with the grid's lines, since the row numbers' text can sit a little off (on scanned
   * pages its spacing can be out by enough to drift a quarter row over a tall chart).
   */
  private chartSpans(c: Chart): (Span | null)[] {
    const known = this.chartGrid.get(c.id);
    if (known) return known;
    const v = this.views[c.page - 1];
    const ctx = v.renderedZoom ? v.canvas.getContext('2d', { willReadFrequently: true }) : null;
    if (!ctx) return c.rows.map(() => c.cols);
    const s = v.canvas.width / v.width;
    const img = ctx.getImageData(0, 0, v.canvas.width, v.canvas.height);
    const lum = (x: number, y: number) => {
      const px = Math.round(x * s), py = Math.round(y * s);
      if (px < 0 || px >= img.width || py < 0 || py >= img.height) return 765;
      const i = (py * img.width + px) * 4;
      return img.data[i] + img.data[i + 1] + img.data[i + 2];
    };
    const scan = () => (c.cols ? c.rows.map(() => c.cols) : this.scanGrid(v, c, lum, s));
    this.alignRows(c, scan(), lum, s);
    const spans = scan();
    this.chartGrid.set(c.id, spans);
    return spans;
  }

  /** Fit the row lines to the page image: the offset and spacing (within half a row and 3%) where the grid's lines are. */
  private alignRows(c: Chart, spans: (Span | null)[], lum: (x: number, y: number) => number, s: number) {
    const known = spans.filter((sp): sp is Span => !!sp);
    if (!known.length) return;
    const x0 = Math.min(...known.map(sp => sp.x0)), x1 = Math.max(...known.map(sp => sp.x1));
    const xs: number[] = [];
    for (let x = x0 + 1; x < x1 - 1; x += 0.5) xs.push(x);
    const n = c.rows.length, pitch = c.rows[0].h, k = 0.15 * pitch;
    const mid = c.rows[n - 1].y + (n * pitch) / 2;
    // How line-like each pixel row is: darker or lighter than just above and below it (grid lines
    // show dark on white squares and light on filled ones).
    const cache = new Map<number, number>();
    const line = (y: number) => {
      const key = Math.round(y * s);
      let v = cache.get(key);
      if (v == null) {
        v = 0;
        for (const x of xs) v += Math.abs(2 * lum(x, y) - lum(x, y - k) - lum(x, y + k));
        cache.set(key, v);
      }
      return v;
    };
    const fit = (d: number, p: number) => {
      let t = 0;
      for (let i = 0; i <= n; i++) t += line(mid + d + (i - n / 2) * p);
      return t;
    };
    let best = { d: 0, p: pitch, t: fit(0, pitch) };
    for (let scale = 0.97; scale <= 1.0301; scale += 0.0025) {
      for (let d = -pitch / 2; d <= pitch / 2; d += 1 / s) {
        const t = fit(d, pitch * scale);
        if (t > best.t) best = { d, p: pitch * scale, t };
      }
    }
    // rows[0] is the bottom row, whose top line is n − 1 lines below the grid's top.
    c.rows.forEach((row, j) => { row.y = mid + best.d + (n - 1 - j - n / 2) * best.p; row.h = best.p; });
    const extra = c.box.h - n * pitch;
    c.box.y = c.rows[n - 1].y;
    c.box.h = n * best.p + extra;
  }

  /** The squares of one row: ink running away from the row numbers, until a gap wider than a few squares. */
  private scanGrid(v: PageView, c: Chart, lum: (x: number, y: number) => number, s: number): (Span | null)[] {
    const pitch = c.rows[0].h;
    const dark = (x: number, y: number) => lum(x, y) < 600;
    const run = (row: ChartRow, from: number, dir: number): Span | null => {
      // Sample inside the row, clear of the lines between rows (and any size lines drawn on them).
      const ys = [0.3, 0.5, 0.7].map(f => row.y + f * row.h);
      let first: number | null = null, last = from, gap = 0;
      for (let x = from; x > 0 && x < v.width; x += dir / s) {
        // Shaped charts step in from the numbers too, so allow a longer gap before the first square.
        if (ys.some(y => dark(x, y))) { first ??= x; last = x; gap = 0; } else if ((gap += 1 / s) > (first == null ? 16 : 4) * pitch) break;
      }
      return first == null ? null : { x0: Math.min(first, last), x1: Math.max(first, last) };
    };
    // A column of bare numbers could be on either side of the grid: take the side with squares.
    const width = (sp: Span | null) => (sp ? sp.x1 - sp.x0 : 0);
    const left = c.rows.map(r => run(r, c.box.x - 1, -1)), right = c.rows.map(r => run(r, c.box.x + c.box.w + 1, 1));
    const total = (sps: (Span | null)[]) => sps.reduce((a, sp) => a + width(sp), 0);
    return total(left) >= total(right) ? left : right;
  }

  /** A chart row's band, falling back to a stretch beside the numbers until the page image is ready. */
  private chartRowBox(c: Chart, row: ChartRow): Required<Slot> {
    const sp = this.chartSpans(c)[c.rows.indexOf(row)]
      ?? (c.side === 'right' ? { x0: Math.max(0, c.axisX - 12 * row.h), x1: c.axisX } : { x0: c.axisX, x1: c.axisX + 12 * row.h });
    return { x: sp.x0 - 1, y: row.y, w: sp.x1 - sp.x0 + 2, h: row.h };
  }

  /** The grid's full width (all rows together), for hit-testing. */
  private gridX = (c: Chart): Span | null => {
    const sps = this.chartSpans(c).filter((sp): sp is Span => !!sp);
    return sps.length ? { x0: Math.min(...sps.map(sp => sp.x0)), x1: Math.max(...sps.map(sp => sp.x1)) } : null;
  };

  private inChart(page: number, x: number, y: number) {
    return !!chartAt(this.charts, page, x, y, this.gridX);
  }

  /** A chart a counter dropped here belongs to: on its rows, or in the margin beyond its row numbers. */
  private chartNear(page: number, x: number, y: number): Chart | null {
    return this.charts.find(c => {
      if (c.page !== page) return false;
      const g = this.gridX(c), pitch = c.rows[0].h;
      const x0 = Math.min(c.box.x, g?.x0 ?? Infinity), x1 = Math.max(c.box.x + c.box.w, g?.x1 ?? -Infinity);
      // The other side may be a text column's gutter, where a counter belongs to the text.
      const [m0, m1] = c.side === 'right' ? [pitch, 60] : [60, pitch];
      return y >= c.box.y - pitch && y <= c.box.y + c.box.h + pitch && x >= x0 - m0 && x <= x1 + m1;
    }) ?? null;
  }

  // ------------------------------------------------------------ keyboard

  private onKey = (ev: KeyboardEvent) => {
    const t = ev.target;
    if (t instanceof HTMLElement && t.matches('input, textarea')) { if (ev.key === 'Escape') t.blur(); return; }
    if (ev.key === 'Escape') { this.closePopover(); this.setTool('read'); return; }
    if (ev.shiftKey && (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') && this.state.ruler) {
      ev.preventDefault(); this.moveRuler(ev.key === 'ArrowDown' ? 1 : -1); return;
    }
    const c = this.state.counters.find(c => c.id === this.activeCounter);
    if (!c) return;
    let d = 0;
    if (ev.key === ' ' || ev.key === '+' || ev.key === '=' || ev.key === 'ArrowUp') d = 1;
    if (ev.key === '-' || ev.key === 'ArrowDown') d = -1;
    if (!d) return;
    ev.preventDefault();
    c.count = Math.max(0, c.count + d);
    this.save();
    this.drawWidgets(this.views[c.page - 1]);
    this.renderSide();
  };

  // ------------------------------------------------------------ sidebar

  private setTool(t: Tool) {
    if (this.tool === t) return;
    this.tool = t;
    this.root.dataset.tool = t;
    this.renderSide();
    for (const v of this.views) this.drawMarks(v);
  }

  private save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => patternState.save(this.item.id, this.state), 250);
  }

  private setZoom(z: number) {
    const anchor = this.scroller.scrollTop / this.scroller.scrollHeight;
    this.state.zoom = Math.max(0.6, Math.min(3, Math.round(z * 10) / 10));
    this.layout();
    this.scroller.scrollTop = anchor * this.scroller.scrollHeight;
    for (const v of this.views) {
      const r = v.el.getBoundingClientRect();
      if (r.bottom > -600 && r.top < window.innerHeight + 600) this.renderPage(v);
    }
    this.save();
    this.renderSide();
  }

  private fitWidth() {
    const w = Math.max(...this.views.map(v => v.width));
    this.setZoom((this.scroller.clientWidth - 64) / w);
  }

  private renderStatus() {
    const s = this.side.querySelector('.status');
    if (s) { s.textContent = this.ocrStatus; s.classList.toggle('busy', this.ocrStatus.startsWith('Reading')); }
  }

  private renderSide() {
    const s = this.side;
    s.innerHTML = '';
    const d = this.detection;

    const top = h('div', 'side-top');
    const back = h('button', 'link back', '← All patterns');
    back.onclick = () => { patternState.save(this.item.id, this.state); this.onBack(); };
    top.append(back, h('h1', 'title', this.item.name.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ')));
    s.append(top);

    // Size picker.
    const sizeSec = h('section', 'sec');
    sizeSec.append(h('h2', '', 'Your size'));
    if (!d) {
      sizeSec.append(h('p', 'muted', 'Reading the pattern…'));
    } else if (!d.sizes.count) {
      sizeSec.append(h('p', 'muted', 'I couldn’t find multiple sizes in this pattern. If it has them, tell me how many:'));
      sizeSec.append(this.sizeEditor());
    } else if (this.editingSizes) {
      sizeSec.append(this.sizeEditor());
    } else {
      const chips = h('div', 'chips');
      d.sizes.labels.forEach((label, i) => {
        const b = h('button', `chip${i === this.state.sizeIndex ? ' on' : ''}`, label);
        b.onclick = () => {
          this.state.sizeIndex = i === this.state.sizeIndex ? null : i;
          this.save(); this.renderSide();
          // Changed numbers belong to a size.
          for (const v of this.views) { this.drawMarks(v); this.drawWidgets(v); }
        };
        chips.append(b);
      });
      sizeSec.append(chips);
      if (this.state.sizeIndex == null) sizeSec.append(h('p', 'nudge', 'Pick the size you’re knitting and I’ll dim the numbers for the others.'));
      const meta = h('p', 'muted small');
      const from = { 'size list': 'from the pattern’s size list', 'size table': 'from a size table', counted: 'by counting the numbers in each size group', you: 'as you set them' }[d.sizes.source] ?? '';
      meta.append(`${d.sizes.count} sizes, ${from}. `);
      const edit = h('button', 'link', 'Edit sizes');
      edit.onclick = () => { this.editingSizes = true; this.renderSide(); };
      meta.append(edit);
      sizeSec.append(meta);

      const seg = h('div', 'seg');
      for (const m of ['dim', 'hide'] as const) {
        const b = h('button', this.state.mode === m ? 'on' : '', m === 'dim' ? 'Dim other sizes' : 'Hide other sizes');
        b.onclick = () => { this.state.mode = m; this.save(); this.renderSide(); for (const v of this.views) this.drawMarks(v); };
        seg.append(b);
      }
      sizeSec.append(seg);
    }
    s.append(sizeSec);

    // Tools.
    const tools = h('section', 'sec');
    tools.append(h('h2', '', 'Tools'));
    const toolBtn = (t: Tool, label: string, hint: string) => {
      const b = h('button', `tool${this.tool === t ? ' on' : ''}`);
      b.append(h('span', 'tool-l', label), h('span', 'tool-h', hint));
      b.onclick = () => this.setTool(this.tool === t ? 'read' : t);
      return b;
    };
    tools.append(toolBtn('counter', 'Add a counter', this.tool === 'counter'
      ? `Click a blank spot beside the instruction${this.charts.length ? ', or on a chart to follow it row by row' : ''}`
      : 'Pin a row counter beside any instruction'));
    const bm = this.state.ruler;
    if (bm && this.tool !== 'bookmark') {
      const jump = h('button', 'tool bookmark-jump');
      jump.append(h('span', 'tool-l', 'Jump to my place'), h('span', 'tool-h', `Bookmark on page ${bm.page} · Shift + ↑/↓ moves it step by step`));
      jump.onclick = () => this.scrollToBookmark(true);
      const row = h('div', 'bm-actions');
      const move = h('button', 'link', 'Move bookmark');
      move.onclick = () => this.setTool('bookmark');
      const rm = h('button', 'link', 'Remove');
      rm.onclick = () => { this.state.ruler = null; this.drawWidgets(this.views[bm.page - 1]); this.save(); this.renderSide(); };
      row.append(move, rm);
      tools.append(jump, row);
    } else {
      tools.append(toolBtn('bookmark', bm ? 'Move bookmark' : 'Bookmark my place',
        this.tool === 'bookmark' ? 'Click the step you’re on · Esc to cancel' : 'Mark the step you’re up to so you can jump back'));
    }
    tools.append(toolBtn('note', 'Add a note', this.tool === 'note'
      ? 'Click beside the line it’s about · Esc to cancel'
      : 'Pin a note of your own beside any instruction'));
    tools.append(toolBtn('number', 'Change a number', this.tool === 'number'
      ? 'Click a number in the pattern, then type yours · Esc to cancel'
      : 'Put your own number in place of the pattern’s, e.g. 12" → 48 rounds'));
    tools.append(toolBtn('fix', 'Fix highlighting', this.tool === 'fix'
      ? 'Click a highlight to switch it off/on · drag to hide an area · Esc when done'
      : 'Switch off a wrong highlight, or hide something I missed'));
    const hint = h('label', 'check');
    const cb = h('input') as HTMLInputElement;
    cb.type = 'checkbox'; cb.checked = this.state.hints;
    cb.onchange = () => { this.state.hints = cb.checked; this.save(); for (const v of this.views) this.drawMarks(v); };
    hint.append(cb, ' Underline abbreviations (click one to explain it)');
    tools.append(hint);
    s.append(tools);

    // Counters list.
    if (this.state.counters.length) {
      const cs = h('section', 'sec');
      cs.append(h('h2', '', 'Counters'));
      for (const c of this.state.counters) {
        const row = h('button', `clist${c.id === this.activeCounter ? ' on' : ''}`);
        row.append(h('span', '', c.label), h('span', 'clist-n', counterSummary(c)));
        row.onclick = () => {
          this.activeCounter = c.id;
          const v = this.views[c.page - 1];
          this.scroller.scrollTo({ top: v.el.offsetTop + c.y * this.zoom - this.scroller.clientHeight / 3, behavior: 'smooth' });
          this.drawWidgets(v); this.renderSide();
        };
        cs.append(row);
      }
      cs.append(h('p', 'muted small', 'Space or ↑ adds one to the selected counter; ↓ takes one away.'));
      s.append(cs);
    }

    s.append(this.renameSection());

    // Your changes, in page order.
    const changes = [
      ...this.visibleOverrides().filter(o => o.to).map(o => ({ page: o.page, y: o.y, open: () => { this.openOverride = o.id; }, el: this.changeRow(`${o.from} → ${o.to}`, o.why) })),
      ...this.state.notes.filter(n => n.text.trim()).map(n => ({ page: n.page, y: n.y, open: () => { this.openNote = n.id; }, el: this.changeRow(n.text, '') })),
    ].sort((a, b) => a.page - b.page || a.y - b.y);
    if (changes.length) {
      const cs = h('section', 'sec');
      cs.append(h('h2', '', 'My changes'));
      for (const c of changes) {
        c.el.prepend(h('span', 'chg-p', `p${c.page}`));
        c.el.onclick = () => {
          this.closeEditors();
          c.open();
          this.drawWidgets(this.views[c.page - 1]);
          this.view(c.page, c.y);
        };
        cs.append(c.el);
      }
      s.append(cs);
    }

    // What was found.
    if (d) {
      const found = h('section', 'sec found');
      found.append(h('h2', '', 'What I found'));
      const ul = h('ul');
      const li = (t: string) => ul.append(h('li', '', t));
      if (d.groups.length) li(`${d.groups.length} places with a number per size`);
      if (d.prefixLines.length) li(`${d.prefixLines.length} size-specific lines`);
      if (d.tables.length) li(`${d.tables.length} size table${d.tables.length === 1 ? '' : 's'}`);
      if (this.charts.length) li(`${this.charts.length} chart${this.charts.length === 1 ? '' : 's'} (put a counter on one to follow it row by row)`);
      li(`${this.glossaryEntries.length} abbreviations defined in the pattern`);
      found.append(ul);
      s.append(found);
    }

    // Zoom.
    const zoom = h('section', 'sec zoom');
    const zm = h('button', 'zbtn', '−'); zm.onclick = () => this.setZoom(this.zoom - 0.2);
    const zp = h('button', 'zbtn', '+'); zp.onclick = () => this.setZoom(this.zoom + 0.2);
    const zf = h('button', 'link', 'Fit width'); zf.onclick = () => this.fitWidth();
    zoom.append(zm, h('span', 'zval', `${Math.round(this.zoom * 100)}%`), zp, zf);
    s.append(zoom);

    const st = h('p', 'status');
    s.append(st);
    this.renderStatus();
  }

  /** "Replace everywhere": colour names for C1, C2…, needle sizes for "smaller needles", and so on. */
  private renameSection(): HTMLElement {
    const sec = h('section', 'sec');
    sec.append(h('h2', '', 'Replace everywhere'));
    const redraw = () => { for (const v of this.views) this.drawWidgets(v); };
    const count = (r: Rename) => this.views.reduce((n, v) => n + this.renameHits(v.n, r).length, 0);
    for (const r of this.state.renames) {
      const row = h('div', 'rn');
      row.dataset.id = r.id;
      const from = h('input', 'rn-in') as HTMLInputElement;
      from.value = r.from;
      const to = h('input', 'rn-in rn-to') as HTMLInputElement;
      to.value = r.to;
      const n = h('span', 'rn-n');
      const paintCount = () => { const c = count(r); n.textContent = c ? `${c}×` : 'none'; n.title = c ? `Printed ${c} time${c === 1 ? '' : 's'} in the pattern` : 'Not found in the pattern'; };
      paintCount();
      const edit = () => { r.from = from.value; r.to = to.value; paintCount(); this.save(); redraw(); };
      from.addEventListener('input', edit);
      to.addEventListener('input', edit);
      const rm = h('button', 'rn-rm', '×');
      rm.title = 'Stop replacing this';
      rm.onclick = () => { this.state.renames = this.state.renames.filter(x => x !== r); this.save(); redraw(); this.renderSide(); };
      row.append(from, h('span', 'rn-arrow', '→'), to, n, rm);
      sec.append(row);
    }
    const add = h('button', 'link', this.state.renames.length ? 'Add another' : 'Replace a word or phrase');
    add.onclick = () => {
      this.state.renames.push({ id: newId(), from: '', to: '' });
      this.renderSide();
      (this.side.querySelector('.rn:last-of-type .rn-in') as HTMLInputElement | null)?.focus();
    };
    sec.append(add);
    if (!this.state.renames.length) sec.append(h('p', 'muted small', 'e.g. C1 → Aegean, or smaller needles → US 5'));
    return sec;
  }

  private changeRow(text: string, why: string): HTMLButtonElement {
    const row = h('button', 'chg');
    const body = h('span', 'chg-t', text);
    if (why) body.append(h('span', 'chg-why', why));
    row.append(body);
    return row;
  }

  private sizeEditor(): HTMLElement {
    const d = this.detection!;
    const wrap = h('div', 'size-edit');
    wrap.append(h('label', 'small', 'Size names, in the order the pattern lists them (comma separated):'));
    const input = h('input', 'text') as HTMLInputElement;
    input.value = d.sizes.labels.join(', ');
    input.placeholder = 'e.g. S, M, L, XL';
    const row = h('div', 'row');
    const ok = h('button', 'btn', 'Save');
    const cancel = h('button', 'link', 'Cancel');
    const reset = h('button', 'link', 'Use detected');
    ok.onclick = () => {
      const labels = input.value.split(',').map(s => s.trim()).filter(Boolean);
      if (labels.length < 2) return;
      this.state.sizesOverride = { count: labels.length, labels };
      this.editingSizes = false;
      this.save(); this.analyse();
    };
    cancel.onclick = () => { this.editingSizes = false; this.renderSide(); };
    reset.onclick = () => { this.state.sizesOverride = null; this.editingSizes = false; this.save(); this.analyse(); };
    row.append(ok, cancel);
    if (this.state.sizesOverride) row.append(reset);
    wrap.append(input, row);
    return wrap;
  }
}
