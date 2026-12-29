import './style.css';
import { library, type LibraryItem } from './store';
import { openPdf } from './loader';
import { Reader } from './reader';

const app = document.getElementById('app')!;
let reader: Reader | null = null;

async function openItem(item: LibraryItem) {
  const buf = await library.pdf(item.id);
  if (!buf) return showLibrary();
  await library.touch(item.id);
  const doc = await openPdf(buf);
  reader?.destroy();
  reader = new Reader(app, doc, item, () => { reader?.destroy(); reader = null; history.replaceState(null, '', location.pathname); showLibrary(); });
  history.replaceState(null, '', `#${item.id}`);
  await reader.mount();
}

async function addFile(name: string, buf: ArrayBuffer) {
  const doc = await openPdf(buf);
  const item = await library.add(name, buf, doc.numPages);
  await openItem(item);
}

async function showLibrary() {
  app.className = 'library';
  app.innerHTML = `
    <div class="lib-wrap">
      <header class="lib-head">
        <h1>Knit Lens</h1>
        <p>Open a PDF pattern, pick your size, and the other sizes fade away.</p>
      </header>
      <label class="drop" tabindex="0">
        <input type="file" accept="application/pdf" hidden>
        <span class="drop-big">Drop a PDF pattern here</span>
        <span class="drop-small">or click to choose one · it stays on this computer</span>
      </label>
      <section class="recent"></section>
    </div>`;
  const drop = app.querySelector<HTMLLabelElement>('.drop')!;
  const input = drop.querySelector('input')!;
  input.onchange = async () => {
    const f = input.files?.[0];
    if (f) await addFile(f.name, await f.arrayBuffer());
  };
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', async e => {
    e.preventDefault();
    drop.classList.remove('over');
    const f = [...(e.dataTransfer?.files ?? [])].find(f => f.type === 'application/pdf' || f.name.endsWith('.pdf'));
    if (f) await addFile(f.name, await f.arrayBuffer());
  });

  const items = await library.list();
  const recent = app.querySelector('.recent')!;
  if (!items.length) return;
  recent.innerHTML = '<h2>Your patterns</h2>';
  const list = document.createElement('ul');
  for (const it of items) {
    const li = document.createElement('li');
    const open = document.createElement('button');
    open.className = 'pat';
    open.innerHTML = `<span class="pat-name"></span><span class="pat-meta"></span>`;
    open.querySelector('.pat-name')!.textContent = it.name.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ');
    open.querySelector('.pat-meta')!.textContent = `${it.pages} pages · opened ${new Date(it.openedAt).toLocaleDateString()}`;
    open.onclick = () => openItem(it);
    const rm = document.createElement('button');
    rm.className = 'link rm';
    rm.textContent = 'Remove';
    rm.onclick = async () => {
      if (!confirm(`Remove “${it.name}” from Knit Lens? Your counters and settings for it will be deleted too.`)) return;
      await library.remove(it.id);
      showLibrary();
    };
    li.append(open, rm);
    list.append(li);
  }
  recent.append(list);
}

async function start() {
  // Dev helper: ?fixture=sock loads fixtures/sock.pdf (gitignored) without a file picker.
  const fx = new URLSearchParams(location.search).get('fixture');
  if (import.meta.env.DEV && fx) {
    const res = await fetch(`/fixtures/${fx}.pdf`);
    if (res.ok) return addFile(`${fx}.pdf`, await res.arrayBuffer());
  }
  const id = location.hash.slice(1);
  const item = id && (await library.list()).find(i => i.id === id);
  if (item) return openItem(item);
  showLibrary();
}

start();
