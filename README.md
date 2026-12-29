# Knit Lens

A local web app that sits on top of a PDF knitting pattern: pick your size and the numbers for the other sizes fade (or disappear), click an abbreviation to see what it means, and pin row counters beside instructions.

Your patterns stay in your browser (IndexedDB). Nothing is uploaded.

## Set up your own copy

You need [Node.js](https://nodejs.org/) 22.13 or newer and [Git](https://git-scm.com/).

```bash
git clone https://github.com/KaitlinMS/knit-lens-app.git
cd knit-lens-app
npm install
npm run dev
```

Open the URL it prints (usually http://localhost:5173) and drop in a PDF pattern of your own. No patterns come with the app. Then:

1. Pick your size in the sidebar. If the sizes are wrong, use "Edit sizes".
2. Click an underlined abbreviation to see what it means.
3. Use "Add a counter" and "Bookmark my place" to keep track of where you are.

To stop the app, press Ctrl+C in the terminal. To start it again, run `npm run dev` in the same folder. To update, run `git pull` and then `npm install`.

### Where your patterns are kept

Patterns, counters and notes are saved in the browser you opened them in, for that exact address. They don't sync between browsers or devices, and a pattern opened at `localhost:5173` won't show up if you later host the app somewhere else. Clearing the browser's site data deletes them, so keep your original PDFs.

### What it downloads

Your patterns never leave the browser, but the app does fetch two things from the internet: its fonts, from Google Fonts, and, the first time you open a scanned pattern, the text-recognition (OCR) engine and English language data, from the jsDelivr CDN. OCR reads English only.

## Host it on your own server (optional)

If you want to open Knit Lens from other devices on your network, you can run it with [Docker](https://docs.docker.com/get-started/get-docker/) and Docker Compose. From the project folder on the server:

```bash
docker compose -f docker-compose.prod.yml up -d --build
```

nginx then serves the app at `http://<your server's address>:3010`. To use another port, change `3010` in `docker-compose.prod.yml`. To update, run `git pull` and the same command again.

The app has no login, so anyone who can reach that address can open it. They can't see your patterns, which stay in your own browser.

## What it does

- **Size highlighting**: finds
  - inline size groups: `57 (63, 72, 81)`, `79[83:87:91:95:99]`, `2 (2, 2.25, 2.5)"`, groups that wrap onto the next line, groups split into back-to-back brackets (`30 (34, 38)(42, 46)"`), and `-` for sizes a step skips
  - size-only lines: `M: k1, m1…`, `Size 3: …`
  - size tables (Macaroon-, Brooklyn Tweed- and Marshmallow-style) where your size is a column
  - patterns sized only by bust: the sizes are named from the bust line (`30" / 76cm`)

  Your size gets a yellow highlight; the others are dimmed or hidden. Dimming samples the page colour, so it blends into tinted table cells.
- **Scanned / flattened PDFs**: pages with no real text are read with OCR (tesseract.js) the first time, then cached.
- **Abbreviations**: reads the pattern's own abbreviations list (with or without a heading; `mA-D` becomes mA…mD) and chart legend, and falls back to a built-in glossary with plain-English explanations. Click any underlined term.
- **Counters**: "Add a counter", then click beside an instruction. If the instruction says something like `28[30:30:32:32:34] rows`, the goal is filled in for your size. For "repeat these two rounds until you have 56 (64, 72, 80) sts", it finds the stitch count you started with and the decreases in the repeated rows, works out how many rows that is, and shows your stitch count as you go (with a reminder when the last decrease round only needs one). "Until… sts" on any counter lets you check or type in those numbers. Space/↑ adds one to the selected counter; ↓ takes one away.
- **Charts**: finds charts by their numbered rows (row 1 at the bottom). Drop a counter on or beside a chart and it follows the chart: it starts on row 1 with the top row as its goal, and the row you're on is highlighted across just that row's squares (read off the page image for shaped charts with no stitch numbers, like Biggie's crown). Click the bookmark onto a chart and it snaps to the chart's rows: Shift+↑ climbs the chart and carries on into the text above it.
- **Bookmark**: click "Bookmark my place", then click the step you're on. It shows as a highlighted strip with a ribbon, covering every line of a numbered step (or a "Row 5:" / "Rnd 9:" inside one) and staying within its column. Text that isn't part of a step is bookmarked a line at a time. Shift+↑/↓ moves it step by step in reading order (down one column, then the next, skipping photos, and carrying on to the next page). "Jump to my place" in the sidebar scrolls back to it, and it's saved with the pattern.
- **Notes**: "Add a note", then click beside the line it's about. It shows as a small sticky in the margin. Hover to peek, click to open, drag to move.
- **Change a number**: click any number in the pattern and type your own (`12"` → `48 rounds`), with an optional reason. The printed number stays visible, struck through, with yours pencilled above it. It belongs to the size you had picked, so it hides when you switch sizes. A counter dropped beside it counts to your number, and existing counters there switch over. Notes and changed numbers are listed under "My changes" in the sidebar.
- **Replace everywhere**: swap a word or phrase wherever the pattern prints it, e.g. `C1` → `Aegean` or `smaller needles` → `US 5`. It matches whole words, ignores case, and shows how many times each one was found. A phrase that wraps onto the next line isn't matched.
- **Fix highlighting**: click a wrong highlight to switch it off, or drag to hide an area the detector missed.
- **Edit sizes**: rename the sizes or change how many there are if detection got it wrong.

## Code map

| File | What it is |
|---|---|
| `src/textmodel.ts` | One text model (lines with per-character boxes in PDF units) for both the PDF text layer and OCR |
| `src/extract.ts` | pdf.js text items → runs; tesseract words → runs |
| `src/detect.ts` | Size detection: size labels, inline groups, size-prefixed lines, tables. Pure function. |
| `src/chart.ts` | Chart detection: the numbered row axis (and stitch axis, if any) → each row's position. Pure function. |
| `src/repeat.ts` | "Repeat until N sts": finds the start count, target and shaping per repeat, and turns them into a row goal |
| `src/glossary.ts` | Pattern glossary parsing, built-in glossary, token lookup |
| `src/reader.ts` | The reader UI: pages, overlays, counters, ruler, sidebar |
| `src/loader.ts` | PDF loading, exact glyph measurement, OCR |
| `src/store.ts` | IndexedDB persistence |

## Testing detection

Make a `fixtures/` folder and put your own pattern PDFs in it (it's gitignored, because patterns are copyrighted: please don't commit them). The names below, like `sock`, stand for your file's name without `.pdf`. Scanned PDFs also need `pdftoppm`, which comes with [Poppler](https://poppler.freedesktop.org/).

```bash
npm run detect             # every fixture
npm run detect -- sock     # one fixture
npx tsx scripts/dump-lines.ts sock 2   # the text model for one page
npx tsx scripts/repeat-report.ts sock  # "repeat until N sts" goals for each size
npx tsx scripts/chart-report.ts        # charts found, their rows and extent
```

The report prints every match with its context, so you can see both misses and false hits. In dev, `?fixture=sock` opens `fixtures/sock.pdf` directly.

## Not yet

- Charts: starting a chart counter on your size's row (e.g. Biggie's "CHILD SIZE START HERE"), and showing which way to read a row
- A second size dimension (beanie vs watchcap, standard vs pixie crown)
- Flagging pattern errors (e.g. the sock's "repeat rows 2 and 3" when there's no row 3)
- iPad layout

## License

Copyright © 2026 Kaitlin Smith. Knit Lens is free software under the [GNU General Public License, version 3](LICENSE): you can use, change and share it, and if you distribute your version, you must share its source code under the same license. It comes with no warranty.

The license covers this app, not the knitting patterns you open in it.
