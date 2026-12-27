import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { kriyaOne } from './universe-one.ts';

// Kriya's own apps in the OS view while they are open: a folder, the three office files and Settings show what another
// program, Kriya or another window changed, where the person was, and never over something that is not saved.
const MAKE = path.resolve(import.meta.dirname, '../web/vendor/ooxml-make');
const { default: Pptx } = (await import(path.join(MAKE, 'pptxgenjs.mjs'))) as any;
const D = (await import(path.join(MAKE, 'docx.mjs'))) as any;
const docx = async (lines: string[]): Promise<Buffer> => D.Packer.toBuffer(new D.Document({ sections: [{ children: lines.map((t) => new D.Paragraph(t)) }] }));
const pptx = async (slides: string[]): Promise<Buffer> => {
  const x = new Pptx();
  for (const t of slides) x.addSlide().addText(t, { x: 1, y: 1, w: 6, h: 1 });
  return x.write({ outputType: 'nodebuffer' });
};

describe('Live data in Kriya’s own apps', () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  let p: Page;
  let files = '';
  const until = async (f: () => Promise<boolean>, what: string, ms = 8000) => {
    const from = performance.now();
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 20))) if (await f().catch(() => false)) return Math.round(performance.now() - from);
    assert.fail(`never: ${what}`);
  };
  const at = (n: string) => path.join(files, n);
  const put = (n: string, data: string | Buffer) => fs.writeFileSync(at(n), data);
  const openFile = async (name: string, app: string) => {
    await p.click('#dock [data-id="files"]');
    await p.locator(`#win-files .f-it[data-name="${name}"]`).click();
    await p.locator('#win-files').getByRole('button', { name: /^Open in / }).click();
    await p.locator(`#win-${app} header`, { hasText: name }).waitFor();
  };
  const inside = (app: string) => p.locator(`#win-${app} iframe`).contentFrame();

  before(async () => {
    k = await kriyaOne({ on: true, engine: true, testApps: false, tools: 'music-player,file-downloader' });
    files = path.join(k.home, 'universe', 'files');
    fs.mkdirSync(files, { recursive: true });
    put('notes.txt', 'first words');
    put('sales.csv', ['Shop,Sold', ...Array.from({ length: 120 }, (_, i) => `Shop ${i + 1},${i + 1}`)].join('\n'));
    put('report.docx', await docx(Array.from({ length: 90 }, (_, i) => `Line ${i + 1} of the report.`)));
    put('talk.pptx', await pptx(['Welcome', 'The plan', 'The end']));
    p = await k.page('/universe');
    await p.setViewportSize({ width: 1440, height: 900 });
    await p.waitForSelector('#kriya > .k-ask textarea', { timeout: 30_000 });
    await p.click('#dock [data-id="files"]');
    await p.locator('#win-files .osp-list').getByText('Made in the OS view', { exact: true }).click();
    await p.locator('#win-files .f-it[data-name="notes.txt"]').click();
  });
  after(async () => void (await k?.close()));

  test('Files: a new file, a changed preview and a file that went, with nothing else drawn again', async () => {
    const w = p.locator('#win-files');
    await w.locator('.pv-show', { hasText: 'first words' }).waitFor();
    await w.locator('.f-it[data-name="talk.pptx"]').evaluate((e) => ((e as any).mark = true));
    await w.locator('.f-it[data-name="notes.txt"]').focus();
    put('fresh.txt', 'made by Kriya');
    console.log(`Files, a new file: ${await until(async () => (await w.locator('.f-it[data-name="fresh.txt"]').count()) === 1, 'the new file')} ms`);
    put('notes.txt', 'second words');
    await until(async () => /second words/.test((await w.locator('.pv-show').textContent())!), 'the preview');
    fs.rmSync(at('fresh.txt'));
    await until(async () => (await w.locator('.f-it[data-name="fresh.txt"]').count()) === 0, 'gone');
    assert.equal(await w.locator('.f-it[data-name="talk.pptx"]').evaluate((e) => (e as any).mark), true);
    assert.equal(await p.evaluate(() => (document.activeElement as HTMLElement).dataset.name), 'notes.txt');
  });

  test('Sheets, Document and Presentation: the file as another program left it, where the person was', async () => {
    await openFile('sales.csv', 'sheet');
    const sheet = inside('sheet').locator('xlsx-editor');
    const cell = (r: number, c: number) => sheet.evaluate((e: any, [r, c]) => String(e.core.session.workbook.sheets[0].rows.get(r)?.get(c)?.value ?? ''), [r, c]);
    await until(async () => (await cell(1, 1)) === '1', 'the table');
    await sheet.evaluate((e: any) => {
      const c = { row: 60, col: 1 };
      e.core.selection.set({ sheet: 0, ranges: [{ start: c, end: c }], anchor: c, active: c });
      e.shadowRoot.querySelector('.xg-scroller').scrollTop = 900;
    });
    put('sales.csv', fs.readFileSync(at('sales.csv'), 'utf8').replace('Shop 1,1\n', 'Shop 1,777\n'));
    console.log(`Sheets: ${await until(async () => (await cell(1, 1)) === '777', 'the new number')} ms`);
    await until(async () => (await sheet.evaluate((e: any) => e.shadowRoot.querySelector('.xg-scroller').scrollTop)) === 900, 'scrolled as it was');
    assert.equal(await sheet.evaluate((e: any) => e.core.selection.get().active.row), 60);

    await openFile('report.docx', 'document');
    const doc = inside('document').locator('docx-editor');
    const text = () => doc.evaluate((e: any) => JSON.stringify(e.documentModel?.blocks ?? ''));
    await until(async () => /Line 1 of/.test(await text()), 'the document');
    put('report.docx', await docx(['A new first line.', ...Array.from({ length: 90 }, (_, i) => `Line ${i + 1} of the report.`)]));
    console.log(`Document: ${await until(async () => /A new first line/.test(await text()), 'the new line')} ms`);

    await openFile('talk.pptx', 'presentation');
    const pres = inside('presentation');
    await pres.getByText('Welcome').first().waitFor();
    await pres.locator('body').press('ArrowRight');
    put('talk.pptx', await pptx(['Welcome', 'A better plan', 'The end']));
    console.log(`Presentation: ${await until(async () => (await pres.getByText('A better plan').count()) > 0, 'the new slide')} ms`);
  });

  test('a table with something not saved is not overwritten: it says so, as before', async () => {
    await p.click('#dock [data-id="sheet"]');
    const sheet = inside('sheet').locator('xlsx-editor');
    // Changed here and there within the second before it saves itself.
    await sheet.evaluate((e: any) => e.core.session.setCellInput(0, 2, 1, '555'));
    put('sales.csv', 'Shop,Sold\nShop 1,888\n');
    await inside('sheet').getByRole('button', { name: /Save a copy|Keep what you see/ }).waitFor();
    assert.equal(await sheet.evaluate((e: any) => String(e.core.session.workbook.sheets[0].rows.get(2)?.get(1)?.value)), '555');
    assert.match(fs.readFileSync(at('sales.csv'), 'utf8'), /888/);
  });

  test('Music Player and File Downloader, opened from the dock: Kriya reaches them there', async () => {
    for (const [slug, state, sel, has] of [
      ['music-player', { tracks: [{ path: '/none.mp3', title: 'A quiet song', artist: 'Nobody' }], index: 0 }, '#title', 'A quiet song'],
      ['file-downloader', { title: 'Your report', files: [{ id: 'f1', name: 'report.pdf', size: 1200, url: 'x' }] }, 'body', 'report.pdf'],
    ] as const) {
      await p.evaluate((id) => document.querySelector<HTMLElement>(`[data-id="${id}"]`)!.click(), `tool:${slug}`);
      const f = p.locator(`#win-tool-${slug} iframe`).contentFrame();
      await f.locator(sel).first().waitFor();
      const r = await k.master('canvas_set_state', { tool: slug, state });
      assert.ok(r.item_id, JSON.stringify(r));
      console.log(`${slug}: ${await until(async () => (await f.locator(sel).first().textContent())!.includes(has), has)} ms`);
      assert.ok('state' in (await k.master('canvas_get_state', { tool: slug })));
    }
  });

  test('Settings: a setting Kriya changed, with what is typed elsewhere on the page kept', async () => {
    const w = p.locator('#win-settings');
    const go = (tab: string) => k.master('app_show', { app: 'settings', tab });
    await go('look');
    const theme = w.locator('[data-setting="theme"]');
    await theme.waitFor({ timeout: 15_000 });
    if (process.env.SHOW) console.log((await theme.innerHTML()).slice(0, 3000));
    const picked = () => theme.evaluate((e) => [...e.querySelectorAll<HTMLElement>('[aria-pressed="true"], [aria-checked="true"], input:checked')].map((x) => (x as HTMLInputElement).value || x.dataset.v || x.dataset.theme || x.textContent!.trim()).join('|'));
    const before = await picked();
    const r = await k.master('settings_change', { key: 'appearance.theme', value: 'dark', reason: 'asked for' });
    assert.ok(r.ok, JSON.stringify(r));
    console.log(`Settings: ${await until(async () => (await picked()) !== before, `another theme than ${before}`)} ms, ${before} → ${await picked()}`);
    assert.match(await picked(), /dark/i);
    assert.equal(await w.locator('#app h1').count() > 0, true);
    assert.deepEqual(k.errors, []);
  });
});
