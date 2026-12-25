# The spreadsheet editor of Sheet

Built by `node scripts/build-sheet-vendor.mjs` from exact npm versions (`scripts/sheet-vendor/package-lock.json`); `--check` builds it again and compares. Do not edit these files by hand. `VERSIONS.json` lists every package with its checksum, the parts left out and the SHA-256 of each file; `LICENSES.txt` has all licence texts and notices.

| File | What |
|---|---|
| `core.js` | Workbook, reading and writing .xlsx, formulas, undo. Runs without a window. |
| `grid.js` | The drawn grid (`<xlsx-editor>`), without ribbon and dialogs. |
| `pdf.js` | PDF, loaded on first use. |
| `parts/` | Pieces those three share. |
| `fonts/` | Free fonts of matching widths, by hand; source and licence in `fonts/LICENSES.txt`. |

Our changes to the editor are in `scripts/sheet-vendor/patches.mjs`, each with its reason:

1. `session-run`: hands out the editor's own "one undo step" and history, for taking back one step of Kriya's.
2. `ink-on-dark`: text on cells without a fill is light enough to read in the dark theme.

JSZip is offered under MIT or GPL-3.0; it is used here under MIT.
