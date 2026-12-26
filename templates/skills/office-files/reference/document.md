# New documents with docx (9.21.0)

```js
const D = await import(process.env.KRIYA_APP_ROOT + '/web/vendor/ooxml-make/docx.mjs');
const fs = await import('node:fs');
const font = 'Calibri';
const doc = new D.Document({
  styles: {
    default: { document: { run: { font, size: 22 } } },              // half-points: 22 = 11 pt
    paragraphStyles: [1, 2, 3].map((n) => ({
      id: `Heading${n}`, name: `Heading ${n}`, basedOn: 'Normal', next: 'Normal', quickFormat: true,
      run: { font, size: [32, 26, 24][n - 1], bold: true, color: '1F2937' },
      paragraph: { spacing: { before: [360, 240, 200][n - 1], after: 120 }, outlineLevel: n - 1 },
    })),
  },
  numbering: { config: [
    { reference: 'bullets', levels: [{ level: 0, format: D.LevelFormat.BULLET, text: '•', alignment: D.AlignmentType.LEFT, style: { paragraph: { indent: { left: 720, hanging: 360 } } } }] },
    { reference: 'numbers', levels: [{ level: 0, format: D.LevelFormat.DECIMAL, text: '%1.', alignment: D.AlignmentType.LEFT, style: { paragraph: { indent: { left: 720, hanging: 360 } } } }] },
  ] },
  sections: [{
    properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 } } }, // A4
    children: [
      new D.Paragraph({ heading: D.HeadingLevel.HEADING_1, children: [new D.TextRun('Quarterly review')] }),
      new D.Paragraph({ children: [new D.TextRun('This report shows how the shops did.')] }),
      new D.Paragraph({ numbering: { reference: 'bullets', level: 0 }, children: [new D.TextRun('Sales grew 18 percent')] }),
    ],
  }],
});
fs.writeFileSync('Quarterly review.docx', await D.Packer.toBuffer(doc));
```

## Traps

- **Page size**: set it. A4 is 11906 x 16838 (Letter 12240 x 15840, for the US). Margins 1440 = 1 inch.
- **Tables**: width in DXA on the table **and** the same widths on every cell (`width: { size, type: D.WidthType.DXA }`,
  `columnWidths` on the table). The text width of A4 with 1-inch margins is 9026. Percent widths break in Google Docs
  and LibreOffice.
- **Cell colour**: `shading: { type: D.ShadingType.CLEAR, fill: 'F2F2F2', color: 'auto' }`. SOLID makes it black.
- **No `\n` in text**: a new `Paragraph` for a new paragraph, `new D.TextRun({ text, break: 1 })` for a line break.
- **Lists are numbering**, never "•" or "1." typed into the text (the numbering config above).
- **Every heading level** gets font, size and spacing (paragraphStyles above); use `HeadingLevel` so the outline and
  a table of contents work.
- Page breaks: `new D.Paragraph({ children: [new D.PageBreak()] })`. Pictures: `new D.ImageRun({ type: 'png', data, transformation: { width, height } })`.

Then `node "$OFFICE" check` (it warns about each trap above), `pdf` when LibreOffice is there, and `app_open`.
