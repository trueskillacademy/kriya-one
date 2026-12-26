import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { kriyaOne } from './universe-one.ts';

// Sheet inside the desk of a whole Kriya One: its frame is cut off (no address of its own, no cookie), and in it one request
// opens a file, puts in totals and a chart, is undone as one, and the PDF holds the fonts. The engine is a stand-in.

const CSV = 'Region,October,November,December\nNorth,412,455,498\nSouth,388,402,431\nEast,295,318,340\nWest,460,471,502\nExport,160,174,190\n';

describe('The OS view: Sheet in the desk', () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  let p: Page;
  let files = '';
  const outside: string[] = [];
  const wrote: string[] = [];
  before(async () => {
    k = await kriyaOne({ on: true, engine: true, testApps: false });
    files = path.join(k.home, 'universe', 'files');
    fs.mkdirSync(files, { recursive: true });
    fs.writeFileSync(path.join(files, 'sales-q4.csv'), CSV);
    p = await k.page('/universe');
    p.on('response', (r) => { if (/universe\/files/.test(r.url())) wrote.push(`${Date.now() % 1e6} ${r.status()} ${r.url().split('/files/')[1]!.replace(/path=[^&]*/, '')}`); });
    // The brand's fonts (server/brand.ts) are the one thing Kriya's pages ask for elsewhere, Classic too.
    p.on('request', (r) => { if (!r.url().startsWith(k.base.split(':').slice(0, 2).join(':')) && !/^(data|blob):/.test(r.url()) && !/^https:\/\/fonts\.(googleapis|gstatic)\.com\//.test(r.url())) outside.push(r.url()); });
    try {
      await p.waitForSelector('#kriya > .k-ask textarea', { timeout: 30_000 });
    } catch (e) {
      throw new Error(`${(e as Error).message}\n${await p.locator('#kriya').innerText()}; ${wrote.join(' | ')}`);
    }
  });
  after(async () => void (await k?.close()));
  const frame = () => p.frames().find((f) => /frame\.html/.test(f.url()))!;
  const shot = async (name: string) => {
    if (!process.env.UNIVERSE_SHOTS) return;
    for (const [width, height] of [[1280, 800], [1920, 1080]] as const) for (const colorScheme of ['light', 'dark'] as const) {
      await p.setViewportSize({ width, height });
      await p.emulateMedia({ colorScheme });
      await p.waitForTimeout(500);
      await p.screenshot({ path: `${process.env.UNIVERSE_SHOTS}/${name}-${width}x${height}-${colorScheme}.png` });
    }
    await p.setViewportSize({ width: 1400, height: 860 });
  };

  test('the apps in their order; one request on a file; one Undo; a PDF with its fonts', async () => {
    assert.deepEqual(await p.locator('#dock [data-id]').evaluateAll((l) => l.map((x) => x.getAttribute('data-id'))), ['files', 'presentation', 'sheet', 'document', 'whiteboard', 'workforce', 'settings', 'desk']);
    // The person opens the file, then types: Kriya's session changes what is open.
    await p.click('#dock [data-id="files"]');
    await p.locator('#win-files .osp-list').getByText('Made in the OS view', { exact: true }).click();
    await p.locator('#win-files .f-it[data-name="sales-q4.csv"]').click();
    await p.locator('#win-files').getByRole('button', { name: /^Open in / }).click();
    await p.locator('#win-sheet header', { hasText: 'sales-q4.csv' }).waitFor();
    await p.fill('#kriya > .k-ask textarea', 'Open sales-q4.csv and add the quarter totals and a chart');
    await p.press('#kriya > .k-ask textarea', 'Enter');
    await p.locator('#kriya .k-kri', { hasText: /Every region|Not done|didn/ }).first().waitFor({ timeout: 30_000 });
    assert.match((await p.textContent('#kriya .k-log'))!, /Every region/);
    const f = frame();
    assert.equal(await f.evaluate(() => origin), 'null', 'no address of its own');
    assert.equal(await f.evaluate(() => { try { return document.cookie; } catch { return 'refused'; } }), 'refused');
    const look = async () => (await f.evaluate(() => (document.querySelector('xlsx-editor') as any).core.session.workbook.sheets[0].drawings.length));
    assert.equal(await look(), 1, 'the chart');
    const file = () => fs.readFileSync(path.join(files, 'sales-q4.csv'), 'utf8');
    for (let i = 0; i < 80 && !/Quarter/.test(file()); i++) await p.waitForTimeout(100);
    assert.match(file(), /Quarter[^]*North,412,455,498,"1,365"/, 'the totals are in the file by themselves');
    await shot('sheet');
    // The PDF: made in the frame, with the fonts in it, saved by the server.
    await p.frameLocator('#win-sheet iframe').getByRole('button', { name: /PDF/ }).click();
    const pdf = path.join(files, 'sales-q4.pdf');
    for (let i = 0; i < 150 && !fs.existsSync(pdf); i++) await p.waitForTimeout(100);
    const b = fs.readFileSync(pdf);
    assert.equal(b.subarray(0, 5).toString(), '%PDF-');
    assert.match(b.toString('latin1'), /\/FontFile2/, 'the fonts are inside');
    await p.click('#undo');
    await p.locator('#kriya .k-below', { hasText: /Undone/ }).waitFor();
    assert.equal(await look(), 0);
    for (let i = 0; i < 80 && fs.readFileSync(path.join(files, 'sales-q4.csv'), 'utf8') !== CSV; i++) await p.waitForTimeout(100);
    assert.equal(fs.readFileSync(path.join(files, 'sales-q4.csv'), 'utf8').trim(), CSV.trim(), `the file is as it was; Sheet says: ${await f.locator('.sheet-bar').innerText()}; ${wrote.join(' | ')}`);
    assert.deepEqual([k.errors, outside], [[], []]);
  });
});
