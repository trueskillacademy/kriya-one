# New presentations with pptxgenjs (4.0.1)

```js
const { default: PptxGenJS } = await import(process.env.KRIYA_APP_ROOT + '/web/vendor/ooxml-make/pptxgenjs.mjs');
const pres = new PptxGenJS();
pres.layout = 'LAYOUT_16x9';            // FIRST, before any slide: 10 x 5.625 inches
pres.title = 'Sales review';

const s = pres.addSlide();
s.background = { color: 'FFFFFF' };
s.addText('Sales review', { x: 0.5, y: 0.4, w: 9, h: 0.9, fontSize: 36, bold: true, color: '1F2937', fontFace: 'Calibri', isTextBox: true });
s.addText([
  { text: 'Sales grew 18 percent', options: { bullet: true } },
  { text: 'Two new shops opened', options: { bullet: true } },
], { x: 0.5, y: 1.5, w: 9, h: 3, fontSize: 20, color: '1F2937', isTextBox: true });
s.addNotes('What to say on this slide.');
await pres.writeFile({ fileName: 'Sales review.pptx' });
```

## Traps (each one breaks the file or its look)

- **Colours without #**: `color: '1C3EBA'`, never `'#1C3EBA'`.
- **Never reuse an option object** (a `shadow`, a `fill`, a whole options object) for two shapes: pptxgenjs changes it
  while writing, and the next shape gets a shadow thousands of inches wide. Make a new object each time
  (`const shadow = () => ({ type: 'outer', blur: 3, offset: 2, angle: 45, color: '000000', opacity: 0.3 })`).
- **Set `pres.layout` first.** Positions are in inches of that layout.
- **`isTextBox: true`** on text that is not a placeholder, so PowerPoint treats it as a text box.
- **Real bullets** (`bullet: true`, or `bullet: { type: 'number' }`), never "•" typed into the text.
- **Stacked charts**: no `dataLabelPosition: 'outEnd'` (PowerPoint repairs the file). Leave the position out.
- **Combined charts** (bars and a line): give both `catAxes` and `valAxes` lists, one entry per axis, with
  `secondaryValAxis`/`secondaryCatAxis` on the second chart.
- Text that does not fit: shorten it, or `fit: 'shrink'`; never below 14 pt on a slide.
- One idea per slide; titles of a few words; numbers in a chart or table, not in sentences.

Charts: `s.addChart(pres.ChartType.bar, [{ name: 'Q3', labels: ['North', 'South'], values: [120, 90] }], { x, y, w, h, barDir: 'col', showLegend: true })`.
Tables: `s.addTable(rows, { x, y, w, colW: [3, 2, 2], fontSize: 14, border: { type: 'solid', pt: 0.5, color: 'BFBFBF' } })`, header row cells as `{ text, options: { bold: true, fill: { color: 'F2F2F2' } } }`.
Pictures: `s.addImage({ path: '/full/path.png', x, y, w, h })` (keep the picture's proportions).

Then `node "$OFFICE" check` and `node "$OFFICE" pdf` to see the pages, and `app_open`.
