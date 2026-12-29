import { get, set, del } from 'idb-keyval';
import type { OcrWord } from './extract';
import type { RepeatPlan, RowRepeat } from './repeat';

export interface LibraryItem { id: string; name: string; pages: number; addedAt: number; openedAt: number }

export interface Counter {
  id: string;
  page: number;
  x: number;
  y: number;
  label: string;
  count: number;
  target: number | null;
  /** "Repeat until N sts": the goal was worked out from these stitch counts. */
  plan?: RepeatPlan | null;
  /** "Work rows 1-2 N times": the count is still rows done, shown as repeats and the row you're on. */
  repeat?: RowRepeat | null;
  /** The chart this counter steps through: the count is the chart row you're on. */
  chart?: string | null;
}

/** A note of your own, pinned beside a line. */
export interface Note { id: string; page: number; x: number; y: number; text: string }

/** Your own number in place of the pattern's, e.g. 12" → 48 rounds. */
export interface Override {
  id: string;
  page: number;
  /** The printed number's box. */
  x: number; y: number; w: number; h: number;
  /** The printed number, and yours. */
  from: string;
  to: string;
  why: string;
  /** The size it's for: it only shows while that size is picked (null = every size). */
  size: number | null;
  /** The printed number counts rows or rounds, so a counter beside it takes yours as its goal. */
  rows: boolean;
}

/** Words to swap everywhere they're printed, e.g. C1 → Aegean, smaller needles → US 5. */
export interface Rename { id: string; from: string; to: string }

export interface Area { page: number; x: number; y: number; w: number; h: number }

export interface PatternState {
  sizeIndex: number | null;
  sizesOverride: { count: number; labels: string[] } | null;
  mode: 'dim' | 'hide';
  hints: boolean;
  zoom: number;
  counters: Counter[];
  hiddenAreas: Area[];
  /** Detected boxes the user switched off, keyed by page + position. */
  disabled: string[];
  /** The bookmark: the line you're up to (or a chart row, with its x-extent). */
  ruler: { page: number; y: number; h?: number; x?: number; w?: number } | null;
  scrollTop: number;
  notes: Note[];
  overrides: Override[];
  renames: Rename[];
}

export const defaultState = (): PatternState => ({
  sizeIndex: null,
  sizesOverride: null,
  mode: 'dim',
  hints: true,
  zoom: 0, // 0 = fit to width on first open
  counters: [],
  hiddenAreas: [],
  disabled: [],
  ruler: null,
  scrollTop: 0,
  notes: [],
  overrides: [],
  renames: [],
});

export async function hashBytes(buf: ArrayBuffer): Promise<string> {
  // crypto.subtle only exists on https:// and localhost, so the home-server
  // copy (plain http on the LAN) needs the fallback. Both give the same IDs.
  const d = crypto.subtle ? new Uint8Array(await crypto.subtle.digest('SHA-256', buf)) : sha256(new Uint8Array(buf));
  return [...d].slice(0, 12).map(b => b.toString(16).padStart(2, '0')).join('');
}

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256(data: Uint8Array): Uint8Array {
  // Pad: 0x80, zeros, then the bit length as a 64-bit big-endian number.
  const len = data.length;
  const padded = new Uint8Array(Math.ceil((len + 9) / 64) * 64);
  padded.set(data);
  padded[len] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(len / 0x20000000));
  view.setUint32(padded.length - 4, (len << 3) >>> 0);

  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i];
      const t2 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c));
      hh = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  h.forEach((v, i) => outView.setUint32(i * 4, v));
  return out;
}

export const library = {
  async list(): Promise<LibraryItem[]> {
    return ((await get<LibraryItem[]>('lib')) ?? []).sort((a, b) => b.openedAt - a.openedAt);
  },
  async add(name: string, buf: ArrayBuffer, pages: number): Promise<LibraryItem> {
    const id = await hashBytes(buf);
    const items = await library.list();
    let item = items.find(i => i.id === id);
    if (!item) {
      item = { id, name, pages, addedAt: Date.now(), openedAt: Date.now() };
      await set(`pdf:${id}`, buf);
      await set('lib', [...items, item]);
    }
    return item;
  },
  async touch(id: string) {
    const items = await library.list();
    const it = items.find(i => i.id === id);
    if (it) { it.openedAt = Date.now(); await set('lib', items); }
  },
  async remove(id: string) {
    const items = (await library.list()).filter(i => i.id !== id);
    await set('lib', items);
    await del(`pdf:${id}`);
    await del(`state:${id}`);
  },
  pdf: (id: string) => get<ArrayBuffer>(`pdf:${id}`),
};

export const patternState = {
  async load(id: string): Promise<PatternState> {
    return { ...defaultState(), ...((await get<PatternState>(`state:${id}`)) ?? {}) };
  },
  save: (id: string, s: PatternState) => set(`state:${id}`, s),
};

export const ocrCache = {
  get: (id: string, page: number) => get<OcrWord[]>(`ocr:${id}:${page}`),
  set: (id: string, page: number, words: OcrWord[]) => set(`ocr:${id}:${page}`, words),
};
