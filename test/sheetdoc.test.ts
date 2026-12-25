import assert from 'node:assert/strict';
import { test } from 'node:test';

// Sheet's adapter without a window (web/universe/apps/sheet/doc.js): batches, conflicts, undo that keeps later edits,
// stop in the middle of a step, the limits of look, and .csv files that come back as they were.
const APP = new URL('../web/universe/apps/sheet/', import.meta.url);
const core: any = await import(new URL('../../../vendor/ooxml-sheet/core.js', APP).href);
const { SheetDoc }: any = await import(new URL('doc.js', APP).href);
const { guide }: any = await import(new URL('guide.js', APP).href);
const { readCsv, writeCsv, lostInCsv }: any = await import(new URL('csv.js', APP).href);

const { loadXlsx, saveXlsx }: any = await import(new URL('xlsx.js', APP).href);

const TABLE = [['Region', 'October', 'November', 'December'], ['North', 412, 455, 498], ['South', 388, 402, 431], ['East', 295, 318, 340], ['West', 460, 471, 502], ['Export', 160, 174, 190]];
const TOTALS = [
  { op: 'set', at: 'E1', rows: [['Quarter']] }, { op: 'fill', at: 'E2:E6', formula: '=SUM(B2:D2)' }, { op: 'set', at: 'A7', value: 'Total' },
  { op: 'fill', at: 'B7:E7', formula: '=SUM(B2:B6)' }, { op: 'format', at: 'A7:E7', bold: true, fill: '#FEF3DC' },
];
const CHART = { op: 'chart', kind: 'column', title: 'Sales', x: 'A2:A6', y: ['E1:E6'] };

async function sheet(ui = {}) {
  const session = core.createEditSession(core.createWorkbook());
  const doc = new SheetDoc(session, { name: 'sales.xlsx', ui });
  await doc.do({ rev: doc.rev, label: 'Table', commands: [{ op: 'set', at: 'A1', rows: TABLE }] });
  const run = (commands: object[], rev = doc.rev, label = 'Step') => doc.do({ rev, label, commands });
  const at = (ref: string) => {
    const [, c, r] = ref.match(/([A-Z]+)(\d+)/)!;
    return session.workbook.sheets[0].rows.get(Number(r) - 1)?.get(core.columnIndex(c));
  };
  const val = (ref: string) => at(ref)?.value ?? null;
  const bold = (ref: string) => !!session.workbook.styles[at(ref)?.styleId ?? 0].font?.bold;
  const all = () => JSON.stringify([...session.workbook.sheets[0].rows].map(([r, l]: any) => [r, [...l].filter(([, c]: any) => c.value !== null && c.value !== 'later mark').sort((a: any, b: any) => a[0] - b[0]).map(([k, c]: any) => [k, c.value, c.formula])]).filter(([, l]: any) => l.length).sort((a: any, b: any) => a[0] - b[0]));
  const person = (ref: string, text: string) => {
    const [, c, r] = ref.match(/([A-Z]+)(\d+)/)!;
    session.setCellInput(0, Number(r) - 1, core.columnIndex(c), text);
  };
  return { session, doc, run, val, bold, all, person, at, drawings: () => session.workbook.sheets[0].drawings };
}

test('one do is one undo step, with results in check and the chart by name', async () => {
  const s = await sheet();
  const before = s.all();
  const r = await s.run([...TOTALS, CHART], s.doc.rev, 'Totals');
  assert.equal(s.val('E7'), 5496);
  assert.deepEqual(r.ids, ['Chart 1']);
  assert.match(r.check, /E7 = 5496/);
  assert.ok(s.bold('E7'));
  assert.equal(s.drawings().length, 1);
  assert.deepEqual(structuredClone(r), JSON.parse(JSON.stringify(r)));
  s.session.undo();
  assert.equal(s.all(), before);
  assert.equal(s.drawings().length, 0);
});

test('a wrong command changes nothing and says what to do', async () => {
  const s = await sheet();
  const before = s.all();
  const { rev } = s.doc;
  const wrong: [object[], RegExp][] = [
    [[{ op: 'set', at: 'A1', value: 'x' }, { op: 'paint', at: 'A1' }], /Command 2.*no command "paint"/],
    [[{ op: 'set', at: 'A1', value: 'x' }, { op: 'set', at: 'B1', value: '=SUMM(A1)' }], /no function SUMM/],
    [[{ op: 'set', at: 'A1', value: 'x' }, { op: 'set', at: 'B1', value: '=WEBSERVICE("http://x.test")' }], /not allowed/],
    [[{ op: 'set', at: 'Nowhere!A1', value: 'x' }], /Nowhere/],
    [[{ op: 'chart', y: ['B2:B6'], x: 'A2:A4' }], /x has 3 cells/],
    [[{ op: 'remove', id: 'Chart 9' }], /no chart or picture "Chart 9"/],
    [[{ op: 'merge', at: 'A1:B2' }], /would be lost/],
    [[{ op: 'set', at: 'A1', rows: [[{ a: 1 }]] }], /a value is text/],
    [[{ op: '__proto__' }], /no command/],
    [[], /at least one/],
  ];
  for (const [commands, message] of wrong) await assert.rejects(s.run(commands), message);
  assert.equal(s.all(), before);
  assert.equal(s.doc.rev, rev);
  // Also when the editor itself says no in the middle of the batch.
  const real = s.session.addChart;
  s.session.addChart = () => { throw new Error('no chart today'); };
  await assert.rejects(s.run([{ op: 'set', at: 'A1', value: 'x' }, CHART]), /no chart today/);
  s.session.addChart = real;
  assert.equal(s.all(), before);
});

test('refused where the person changed the same place, not elsewhere', async () => {
  const s = await sheet();
  const { rev } = s.doc;
  s.person('B3', '999');
  const r = await s.run([{ op: 'set', at: 'A9', value: 'x' }, { op: 'format', at: 'A3:D3', bold: true }], rev);
  assert.match(r.conflict[0], /B3: the person put "999"/);
  assert.equal(r.rev, s.doc.rev);
  assert.equal(s.val('A9'), null);
  assert.ok((await s.run([{ op: 'set', at: 'A9', value: 'x' }], rev)).stepId, 'another place is fine with the old rev');
  assert.ok((await s.run([{ op: 'set', at: 'B3', value: 1 }])).stepId, 'the same place with the new rev too');
  const old = s.doc.rev;
  s.session.insertRows(0, 2, 1);
  assert.match((await s.run([{ op: 'set', at: 'H1', value: 1 }], old)).conflict[0], /inserted rows/);
  await assert.rejects(s.run([{ op: 'set', at: 'A1', value: 1 }], s.doc.rev + 5), /no rev/);
});

test('refused where the person is typing now', async () => {
  let typing: object | null = null;
  const s = await sheet({ typingAt: () => typing });
  typing = { s: 0, row: 1, col: 1 };
  assert.match((await s.run([{ op: 'set', at: 'B2', value: 1 }])).conflict[0], /B2: the person is typing/);
  assert.match((await s.run([{ op: 'insert', rows: '9' }])).conflict[0], /typing/);
  assert.ok((await s.run([{ op: 'set', at: 'C2', value: 1 }])).stepId);
});

test('undo of one step keeps what the person did later, also after rows moved', async () => {
  const s = await sheet();
  const { stepId } = await s.run([...TOTALS, CHART]);
  s.person('B3', '999'); // not Kriya's
  s.person('E7', 'mine'); // on Kriya's cell
  s.session.insertRows(0, 3, 2);
  s.person('A20', 'later');
  const u = await s.doc.undo(stepId);
  assert.deepEqual([u.undone, u.left], [true, 1]);
  assert.equal(s.val('E9'), 'mine');
  assert.equal(s.val('B3'), 999);
  assert.equal(s.val('A20'), 'later');
  assert.equal(s.val('A9'), null);
  assert.equal(s.val('E2'), null);
  assert.equal(s.val('E8'), null);
  assert.ok(!s.bold('B9'));
  assert.equal(s.drawings().length, 0);
  assert.deepEqual(await s.doc.undo(stepId), { rev: s.doc.rev, undone: false, left: 0 });
  // The person's own undo still works, and "put it back" brings Kriya's step again.
  const r = await s.doc.redo(stepId);
  assert.equal(r.done, true);
  assert.equal(s.val('E2'), 1365);
  assert.equal(s.val('E9'), 'mine');
  assert.equal(s.val('A9'), 'Total');
  assert.equal(s.drawings().length, 1);
});

test('undo of an older step leaves Kriya’s own newer step', async () => {
  const s = await sheet();
  const a = await s.run([{ op: 'set', at: 'G1', value: 'a' }, { op: 'set', at: 'G2', value: 'a2' }]);
  await s.run([{ op: 'set', at: 'G2', value: 'b' }, { op: 'set', at: 'G3', value: 'b3' }]);
  const u = await s.doc.undo(a.stepId);
  assert.equal(u.left, 1);
  assert.deepEqual([s.val('G1'), s.val('G2'), s.val('G3')], [null, 'b', 'b3']);
});

test('undo of rows, columns, widths, freeze, a new sheet, a rule and a sort', async () => {
  for (const commands of [
    [{ op: 'insert', rows: '3:4' }], [{ op: 'delete', rows: '3' }], [{ op: 'insert', cols: 'B' }], [{ op: 'delete', cols: 'C:D' }], [{ op: 'sort', at: 'A1:D6', by: 'B', desc: true }],
    [{ op: 'width', cols: 'A', px: 200 }], [{ op: 'freeze', rows: 1 }], [{ op: 'sheet.add', name: 'Plan' }], [{ op: 'rule', at: 'B2:D6', kind: 'scale' }], [{ op: 'filter', at: 'A1:D6', col: 'A', only: ['North'] }],
    [{ op: 'merge', at: 'F1:G1' }], [{ op: 'choices', at: 'F2:F4', list: ['yes', 'no'] }],
  ]) {
    const name = JSON.stringify(commands);
    const s = await sheet();
    const state = () => {
      const w = s.session.workbook;
      const x = w.sheets[0];
      return JSON.stringify([s.all(), w.sheets.length, x.columns, x.view, x.conditionalFormats?.length ?? 0, x.merges, x.dataValidations?.length ?? 0, !!x.autoFilter]);
    };
    const before = state();
    const r = await s.run(commands);
    assert.notEqual(state(), before, name);
    s.person('J30', 'later mark'); // so the editor's own undo is not enough
    const u = await s.doc.undo(r.stepId);
    assert.equal(u.left, 0, `${name}: ${JSON.stringify(u)}`);
    const cells = (t: string) => JSON.parse(t);
    assert.deepEqual(cells(state())[0], cells(before)[0], name);
    assert.deepEqual(cells(state()).slice(1, 3), cells(before).slice(1, 3), name);
    assert.deepEqual(cells(state()).slice(4), cells(before).slice(4), name);
  }
});

test('the person’s Ctrl+Z on Kriya’s step is known as undone', async () => {
  const s = await sheet();
  const { stepId } = await s.run([{ op: 'set', at: 'G1', value: 'a' }]);
  s.session.undo();
  assert.deepEqual({ ...(await s.doc.undo(stepId)), rev: 0 }, { rev: 0, undone: true, left: 0 });
  assert.equal(s.val('A1'), 'Region');
});

test('stop in the middle of a step takes all of it back', async () => {
  // Before anything was written.
  const s = await sheet();
  const before = s.all();
  const one = s.run(TOTALS);
  assert.deepEqual(await s.doc.stop(), { rolledBack: true });
  assert.deepEqual(await one, { stopped: true });
  assert.equal(s.all(), before);
  // After the cells are written, before the answer.
  let go = () => {};
  let reached = () => {};
  const written = new Promise<void>((r) => (reached = r));
  const t = await sheet();
  t.doc.ui.painted = () => (reached(), new Promise<void>((r) => (go = r)));
  const start = t.all();
  const two = t.run([...TOTALS, CHART]);
  await written;
  assert.equal(t.val('E7'), 5496);
  await assert.rejects(t.run([{ op: 'set', at: 'A1', value: 1 }]), /still working/);
  t.person('J1', 'typed meanwhile');
  const stopped = t.doc.stop();
  go();
  assert.deepEqual(await stopped, { rolledBack: true });
  assert.deepEqual(await two, { stopped: true });
  t.person('J1', '');
  assert.equal(t.all(), start);
  assert.equal(t.drawings().length, 0);
  assert.deepEqual(await t.doc.stop(), { rolledBack: false });
});

test('look, summary and guide keep their limits', async () => {
  const s = await sheet();
  assert.ok(guide.length <= 1600, `guide ${guide.length}`);
  await s.run([{ op: 'set', at: 'A1', rows: Array.from({ length: 1000 }, (_, i) => Array.from({ length: 10 }, (_, k) => `some longer words ${i} ${k}`)) }]);
  const l = await s.doc.look({ what: 'A1:J1000' });
  assert.ok(l.text.length <= 3200, String(l.text.length));
  assert.ok(l.more);
  const big = await s.doc.look({ what: 'A1:J1000', max: 1e9 });
  assert.ok(big.text.length > 3200 && big.text.length <= 12_000, String(big.text.length));
  assert.ok(s.doc.summary().length <= 600);
  assert.match((await s.doc.look({ what: 'find:words 7 3' })).text, /D8/);
  await assert.rejects(s.doc.look({ what: 'nonsense here' }));
  await assert.rejects(s.run([{ op: 'set', at: 'A1', rows: Array.from({ length: 10_001 }, () => [1]) }]), /at most 10000/);
});

test('.csv: what nobody touched comes back byte for byte', () => {
  const enc = new TextEncoder();
  for (const text of [
    'a,b,c\n1,2,3\n', 'code,n\r\n007,12.50\r\n1-2,1e5\r\n', 'd;x\n2025-12-24;3,50\n2025-02-30;-1,25\n', 'only', 'a\tb\n1\t\n', 'x,y\n"a, b","say ""hi"""\n', 'f,g\n=1+1,+49 170\n-5,TRUE\n',
    '\uFEFFname,ü\nkāmada,ಕನ್ನಡ\n', 'n\n12345678901234567890\n0.1\n-0\n1234567.891\n', 'a,b\n\n1,2\n',
  ]) {
    const { workbook, how } = readCsv(enc.encode(text), 'x.csv');
    assert.equal(new TextDecoder('utf-8', { ignoreBOM: true }).decode(writeCsv(workbook, how)), text);
  }
  const { workbook } = readCsv(enc.encode('n,d\n5,2025-12-24\n=1+1,x\n'), 'x.csv');
  const rows = workbook.sheets[0].rows;
  assert.equal(rows.get(1).get(0).value, 5);
  assert.equal(rows.get(1).get(1).value, 46015);
  assert.equal(rows.get(2).get(0).formula, undefined);
  assert.equal(lostInCsv(workbook), '');
});

test('.xlsx: saved as a workbook, with formulas, looks and the chart', async () => {
  const s = await sheet();
  await s.run([...TOTALS, CHART]);
  const w = await loadXlsx(await saveXlsx(s.session.workbook));
  const e7 = w.sheets[0].rows.get(6).get(4);
  assert.equal(e7.formula, 'SUM(E2:E6)');
  assert.equal(e7.value, 5496);
  assert.equal(w.styles[e7.styleId].font.bold, true);
  assert.equal(w.sheets[0].drawings[0].name, 'Chart 1');
  await assert.rejects(loadXlsx(new TextEncoder().encode('a,b\n1,2\n'.repeat(50))), /not an Excel file/);
  await assert.rejects(loadXlsx(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0])), /password/);
});
