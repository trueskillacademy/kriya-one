// Our changes to the ooxml suite's code, all of them. Each replaces one exact piece of text that must be there exactly
// once; the build stops when it is not. web/vendor/ooxml-sheet/README.md lists them for people.
export const PATCHES = [
  {
    id: 'session-run',
    file: 'ooxml-core/dist/xlsx/chunks/chunk-VLZGCJOS.mjs',
    why: 'Undo of one step that keeps the person’s later edits puts cells back exactly as they were (value, formula, format). The editor has both parts inside (EditContext.run: one undo step over named scopes; History: what each step changed) but does not hand them out.',
    find: '  const session = {\n    workbook: workbook2,\n    calc,\n',
    put: '  const session = {\n    workbook: workbook2,\n    calc,\n    kriyaRun: run,\n    kriyaHistory: history,\n',
  },
  {
    id: 'ink-on-dark',
    file: 'ooxml-ui/dist/chunk-A3CFNDUV.js',
    why: 'In the dark theme a cell without a fill of its own has a dark ground, but its text kept the file’s colour, mostly black. Its lightness now has a floor (--sheet-ink-min, 0 in the light theme). Only the drawing changes, never the file.',
    find: 'style.lineHeight = lineOf(item.text, boxFont), style.color = font.color;\n',
    put: 'style.lineHeight = lineOf(item.text, boxFont), style.color = font.color;\n  if (!fillPaint(view.fill)) style.color = `oklch(from ${font.color} max(l, var(--sheet-ink-min, 0)) c h)`;\n',
  },
];
