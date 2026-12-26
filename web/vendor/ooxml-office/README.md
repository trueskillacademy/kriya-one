# ooxml-office: our fixed copy of the ooxml suite's Word and PowerPoint parts

For the OS view's apps Document (`web/universe/apps/document/`) and Presentation (`web/universe/apps/presentation/`).
Built by `node scripts/build-office-vendor.mjs` from the same pinned packages as `../ooxml-sheet/` (`scripts/sheet-vendor/package*.json`:
ooxml-core and ooxml-ui 3.5.0, Apache-2.0, https://github.com/ChristopherVR/ooxml). `--check` rebuilds and compares.

- `document.js`: the Word page (`<docx-editor>`, shown read-only) and `loadDocx`. `document-core.js`: only `loadDocx` (no window needed).
- `presentation.js`: the slide renderer (`loadPresentation`, `renderSlideStage`) and `PptxHandler`. `presentation-core.js`: only `PptxHandler`.
- `presentation-pdf.js`: PDF of a deck, loaded on the first PDF.
- `LICENSES.txt`: every licence and notice. `VERSIONS.json`: versions, checksums, what was left out.

Left out, and the build stops if they come back:
- mtx-decompressor (MPL-2.0): fonts packed inside Word and PowerPoint files. A stand-in refuses; such text shows in the nearest font.
- Microsoft's SmartArt layout, style and colour definitions (an empty stand-in where the suite imports them directly), the
  themes of Office, emf-converter (EMF, WMF, TIFF and CMYK pictures). The same as in Sheet's copy, for the same doubt.
- Macros, working together over a server, add-ins, sharing, 3D (three.js is not installed).

No patches. Fonts: the apps use `../ooxml-sheet/fonts/` (Carlito, Caladea, Tinos, Cousine) under the names Calibri,
Cambria, Times New Roman and Courier New.
