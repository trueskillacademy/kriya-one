import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';

// Sheet in a real browser on its stand-alone page (scripts/sheet-try.mjs): a person typing with real keys during a
// step of Kriya's, saving by itself, first copy and back, a file changed by another program, PDF, dark text, and that
// nothing is loaded from outside. Skips when there is no Chromium.
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const { serve } = (await import(new URL('../scripts/sheet-try.mjs', import.meta.url).href)) as any;

let browser: Browser;
let dir = '';
let server: any;
let port = 0;
const wrong: string[] = [];
before(async () => {
  if (skip) return;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sheet-browser-'));
  ({ server, port } = await serve(dir));
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
});
after(async () => {
  await browser?.close();
  server?.close();
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});
const CSV = 'Region,October,November\nNorth,412,455\nSouth,388,402\nEast,295,318\n';
async function open(name: string, text = CSV, q = '') {
  fs.writeFileSync(path.join(dir, name), text);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && wrong.push(m.text()));
  page.on('pageerror', (e) => wrong.push(e.message));
  page.on('request', (r) => { if (!r.url().startsWith(`http://127.0.0.1:${port}/`) && !/^(data|blob):/.test(r.url())) wrong.push(`outside: ${r.url()}`); });
  page.setDefaultTimeout(8000);
  await page.goto(`http://127.0.0.1:${port}/universe/apps/sheet/try.html?file=${encodeURIComponent(name)}${q}`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  return page;
}
const app = (page: Page, name: string, arg?: unknown): Promise<any> => page.evaluate(async ([n, a]: any) => {
  try {
    return await (globalThis as any).sheetTry.app[n](a);
  } catch (e: any) {
    return { error: e.message };
  }
}, [name, arg]);
const select = (page: Page, row: number, col: number) => page.evaluate(([r, c]) => {
  const ed: any = document.querySelector('xlsx-editor');
  ed.core.selection.set({ active: { row: r, col: c }, ranges: [{ start: { row: r, col: c }, end: { row: r, col: c } }] });
  ed.focusGrid();
}, [row, col]);
const fileIs = async (name: string, want: RegExp) => {
  for (let i = 0; i < 60; i++) {
    if (want.test(fs.readFileSync(path.join(dir, name), 'utf8'))) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.match(fs.readFileSync(path.join(dir, name), 'utf8'), want);
};
const clean = () => assert.deepEqual(wrong.splice(0), []);

test('a person types with real keys while Kriya works: nothing typed is lost', { skip }, async () => {
  const page = await open('type.csv');
  const { rev } = await app(page, 'look', {});
  await select(page, 1, 1);
  await page.keyboard.type('77');
  // Same cell: refused. Elsewhere: done, and the typing goes on.
  const no = await app(page, 'do', { rev, label: 'x', commands: [{ op: 'set', at: 'B2', value: 1 }] });
  assert.match(no.conflict[0], /B2: the person is typing/);
  const yes = await app(page, 'do', { rev, label: 'Totals', commands: [{ op: 'set', at: 'A5', value: 'Total' }, { op: 'fill', at: 'B5:C5', formula: '=SUM(B2:B4)' }, { op: 'format', at: 'A5:C5', bold: true }] });
  assert.ok(yes.stepId, JSON.stringify(yes));
  await page.keyboard.type('88');
  await page.keyboard.press('Enter');
  // Many steps while the person types cell after cell.
  await select(page, 0, 8);
  const steps = page.evaluate(async () => {
    const a = (globalThis as any).sheetTry.app;
    let bad = 0;
    for (let i = 0; i < 25; i++) {
      const { rev: now } = await a.look({ what: 'A1' });
      const r = await a.do({ rev: now, label: 's', commands: [{ op: 'set', at: `F${i + 1}`, value: i }] });
      if (!r.stepId) bad++;
    }
    return bad;
  });
  for (let i = 0; i < 12; i++) {
    await page.keyboard.type(`word${i}`, { delay: 8 });
    await page.keyboard.press('Enter');
  }
  assert.equal(await steps, 0);
  const { text } = await app(page, 'look', { what: 'A1:I26' });
  for (let i = 0; i < 12; i++) assert.match(text, new RegExp(`word${i}\\b`));
  assert.match(text, /7788/);
  // Kriya's older step goes, the person's words stay.
  const u = await app(page, 'undo', yes.stepId);
  assert.deepEqual([u.undone, u.left], [true, 0]);
  const after = (await app(page, 'look', { what: 'A1:I26' })).text;
  assert.doesNotMatch(after, /Total/);
  assert.match(after, /word11/);
  await page.close();
  clean();
});

test('saves by itself, First copy and My version', { skip }, async () => {
  const page = await open('save.csv');
  assert.equal(await page.isVisible('button:text-is("First copy")'), false, 'nothing kept yet, so no button');
  await select(page, 1, 1);
  await page.keyboard.type('500');
  await page.keyboard.press('Enter');
  await fileIs('save.csv', /^Region,October,November\nNorth,500,455\nSouth,388,402\nEast,295,318\n$/);
  await page.click('button:text-is("First copy")');
  await fileIs('save.csv', /North,412/);
  await page.click('button:text-is("My version")');
  await fileIs('save.csv', /North,500/);
  assert.equal(await page.isVisible('button:text-is("First copy")'), true);
  await page.close();
  clean();
});

test('the open file named again: it stays as it is, with its steps to undo; changed by another program: read anew', { skip }, async () => {
  const page = await open('again.csv');
  const { rev, docId } = await app(page, 'look', {}).then(async (l) => ({ ...l, docId: (await app(page, 'open', null)).docId }));
  const step = await app(page, 'do', { rev, label: 'Totals', commands: [{ op: 'set', at: 'A5', value: 'Total' }] });
  assert.ok(step.stepId, JSON.stringify(step));
  const o = await app(page, 'open', { path: docId, name: 'again.csv' });
  assert.deepEqual([o.docId, o.rev], [docId, step.rev], 'not loaded again');
  await fileIs('again.csv', /Total/);
  const u = await app(page, 'undo', step.stepId);
  assert.deepEqual([u.undone, u.left], [true, 0]);
  assert.doesNotMatch((await app(page, 'look', { what: 'A1:C6' })).text, /Total/);
  await fileIs('again.csv', /East,295,318\n$/);
  fs.writeFileSync(path.join(dir, 'again.csv'), 'theirs\n');
  await app(page, 'open', { path: docId, name: 'again.csv' });
  assert.match((await app(page, 'look', { what: 'A1:C6' })).text, /theirs/);
  await page.close();
  clean();
});

test('changed by another program: not written over, and a copy can be kept', { skip }, async () => {
  const page = await open('other.csv');
  fs.writeFileSync(path.join(dir, 'other.csv'), 'theirs\n');
  await select(page, 1, 1);
  await page.keyboard.type('500');
  await page.keyboard.press('Enter');
  await page.waitForSelector('button:text-is("Save a copy")');
  assert.equal(fs.readFileSync(path.join(dir, 'other.csv'), 'utf8'), 'theirs\n');
  assert.match((await app(page, 'close')).error, /Not saved/, 'closing does not lose it either');
  await page.click('button:text-is("Save a copy")');
  await page.waitForFunction(() => /Saved as/.test(document.querySelector('.sheet-saved')!.textContent!));
  assert.ok(fs.existsSync(path.join(dir, 'other copy.xlsx')));
  assert.equal(fs.readFileSync(path.join(dir, 'other.csv'), 'utf8'), 'theirs\n');
  await page.close();
  wrong.splice(0, wrong.length, ...wrong.filter((w) => !/409/.test(w)));
  clean();
});

test('PDF, one page wide, beside the file', { skip }, async () => {
  const page = await open('wide.csv', `${[Array.from({ length: 30 }, (_, i) => `Column ${i}`), ...Array.from({ length: 90 }, (_, r) => Array.from({ length: 30 }, (_, c) => r * c))].map((r) => r.join(',')).join('\n')}\n`);
  const r = await app(page, 'exportPdf');
  assert.ok(r.path, JSON.stringify(r));
  assert.equal(fs.readFileSync(path.join(dir, 'wide.pdf')).subarray(0, 5).toString(), '%PDF-');
  assert.ok(r.pages <= 3, `${r.pages} pages`); // 90 rows need two; more would mean the columns were split
  await page.close();
  clean();
});

test('text can be read in the dark, on empty and on filled cells', { skip }, async () => {
  const page = await open('dark.csv', CSV, '&theme=dark');
  const { rev } = await app(page, 'look', {});
  await app(page, 'do', { rev, label: 'x', commands: [{ op: 'format', at: 'A2', fill: '#FFF1D6' }, { op: 'format', at: 'A3', color: '#112672' }] });
  const colors = await page.evaluate(() => {
    const px = (css: string) => {
      const c = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d')!;
      c.fillStyle = css;
      c.fillRect(0, 0, 1, 1);
      const [r, g, b] = c.getImageData(0, 0, 1, 1).data;
      return (0.2126 * r! + 0.7152 * g! + 0.0722 * b!) / 255;
    };
    const root = document.querySelector('xlsx-editor')!;
    const of = (t: string) => px(getComputedStyle([...(root.shadowRoot ?? root).querySelectorAll('.xg-t')].find((x) => x.textContent === t)!).color);
    return [of('Region'), of('South'), of('North')];
  });
  assert.ok(colors[0]! > 0.6 && colors[1]! > 0.5, `light on dark: ${colors}`);
  assert.ok(colors[2]! < 0.2, `dark on its own light fill: ${colors}`);
  await page.close();
  clean();
});

test('OS view: Sheets is view only for the person (keys, paste, cut, drop, double click), Kriya still changes it', { skip }, async () => {
  const page = await open('view.csv', CSV, '&readonly=1');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: `http://127.0.0.1:${port}` });
  assert.equal(await page.isVisible('button[aria-label="Bold"]'), false, 'no buttons that write');
  assert.equal(await page.isVisible('button[aria-label="Add up the cells above"]'), false);
  assert.equal(await page.$eval('.sheet-bar input', (i) => (i as HTMLInputElement).readOnly), true);
  await select(page, 1, 1);
  await page.keyboard.type('999');
  await page.keyboard.press('Enter');
  for (const k of ['Delete', 'Backspace', 'F2', 'Control+x', 'Control+v', 'Control+z', 'Control+d']) await page.keyboard.press(k);
  await page.evaluate(() => {
    const ed = document.querySelector('xlsx-editor')!;
    const target = ed.shadowRoot?.activeElement ?? ed;
    const data = new DataTransfer();
    data.setData('text/plain', 'pasted\tby\thand');
    target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, composed: true, cancelable: true }));
    target.dispatchEvent(new ClipboardEvent('cut', { clipboardData: new DataTransfer(), bubbles: true, composed: true, cancelable: true }));
    target.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, composed: true, cancelable: true }));
  });
  const box = (await page.locator('.sheet-grid').boundingBox())!;
  await page.mouse.dblclick(box.x + 140, box.y + 45);
  await page.keyboard.type('hand');
  await page.keyboard.press('Enter');
  // The formula line takes no typing either.
  await page.click('.sheet-bar input');
  await page.keyboard.type('xyz');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  const { text, rev } = await app(page, 'look', { what: 'A1:D5' });
  assert.match(text, /North.*412.*455/s, text);
  assert.doesNotMatch(text, /999|pasted|hand|xyz/, text);
  assert.equal(fs.readFileSync(path.join(dir, 'view.csv'), 'utf8'), CSV, 'the file is as it was');
  // Selecting and copying still work.
  await select(page, 1, 0);
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Control+c');
  const copied = await page.evaluate(() => navigator.clipboard.readText().catch((e) => `no: ${e.message}`));
  assert.match(copied, /North\s+412/, copied);
  // Kriya's commands work and land in the file; Undo takes them back.
  const step = await app(page, 'do', { rev, label: 'Total', commands: [{ op: 'set', at: 'A5', value: 'Total' }, { op: 'fill', at: 'B5:C5', formula: '=SUM(B2:B4)' }] });
  assert.ok(step.stepId, JSON.stringify(step));
  assert.match((await app(page, 'look', { what: 'A5:C5' })).text, /Total.*1,?095/s);
  await fileIs('view.csv', /Total,1095,1175/);
  await app(page, 'undo', step.stepId);
  await fileIs('view.csv', /East,295,318\n$/);
  await page.close();
  clean();
});
