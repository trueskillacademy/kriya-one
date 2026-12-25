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
];
