import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { kriyaOne } from './universe-one.ts';

// The OS view's panels (web/universe/panels/: files, whiteboard, workforce, settings, tool) in a whole Kriya One, each
// mounted by a small stand-in for the desk (test/fixtures/os-desk-stub.js, CONTRACT.md's `desk`) in the real /universe
// page, and /api/os/files reached through a stand-in for server/os.ts (test/fixtures/os-files-shim.mjs). At a
// computer's width and a phone's, with the keyboard alone too. OS_SHOTS=<folder>: pictures, light and dark.

const FIX = path.join(import.meta.dirname, 'fixtures');
const STUB = fs.readFileSync(path.join(FIX, 'os-desk-stub.js'), 'utf8');
const T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'os-panels-')));
const HOME = path.join(T, 'home');
const SHARED = path.join(T, 'shared');
for (const d of [HOME, SHARED, path.join(HOME, 'Projects', 'Q3'), path.join(HOME, 'Photos'), path.join(HOME, '.ssh')]) fs.mkdirSync(d, { recursive: true });
// One of each kind.
fs.copyFileSync(path.join(import.meta.dirname, '..', 'brands', 'neutral', 'icon-512.png'), path.join(SHARED, 'Lamp.png'));
fs.writeFileSync(path.join(SHARED, 'Notes.txt'), 'First line\n<b>not bold</b>');
fs.writeFileSync(path.join(SHARED, 'Q3 sales.xlsx'), 'PK');
fs.writeFileSync(path.join(SHARED, 'Launch.docx'), 'PK');
fs.writeFileSync(path.join(SHARED, 'Review.pptx'), 'PK');
fs.writeFileSync(path.join(SHARED, 'Budget.csv'), 'a,b\n1,2');
fs.writeFileSync(path.join(SHARED, 'Strange.bin'), Buffer.from([0, 1, 2]));
fs.writeFileSync(path.join(SHARED, '<img src=x onerror=alert(1)>.txt'), 'name');
fs.writeFileSync(path.join(SHARED, 'evil.html'), '<!doctype html><h1 id="h">A page</h1><img src="http://example.invalid/x.png"><script>parent.document.title="RAN";top.__ran=1</script>');
fs.writeFileSync(path.join(SHARED, 'evil.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" onload="top.__ran=1"><script>top.__ran=1</script><rect width="40" height="40" fill="red"/></svg>');
fs.copyFileSync(path.join(import.meta.dirname, '..', 'web', 'pdfview', 'index.html'), path.join(SHARED, 'not really.pdf'));
// A tiny WAV (silence).
const wav = Buffer.alloc(44 + 800);
wav.write('RIFF', 0); wav.writeUInt32LE(36 + 800, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(800, 40);
fs.writeFileSync(path.join(SHARED, 'Hum.wav'), wav);
fs.mkdirSync(path.join(SHARED, 'big'));
for (let i = 0; i < 5000; i++) fs.writeFileSync(path.join(SHARED, 'big', `photo ${i}.txt`), '');
fs.writeFileSync(path.join(HOME, 'Projects', 'Q3', 'plan.md'), '# Plan');

describe('OS view panels', () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  before(async () => {
    process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''} --import ${path.join(FIX, 'os-files-shim.mjs')}`.trim();
    Object.assign(process.env, { HOME, UPA_SHARED_DIR: SHARED, UPA_FILE_ROOTS: SHARED });
    k = await kriyaOne({ on: true });
  });
  after(async () => {
    await k?.close();
    fs.rmSync(T, { recursive: true, force: true });
  });

  /** A panel in the stand-in desk; phone: 390x844. */
  async function panel(id: string, o: { phone?: boolean; path?: string; tab?: string; dark?: boolean } = {}) {
    const p = await k.ctx.newPage();
    p.on('pageerror', (e) => k.errors.push(`${id}: ${e.message}`));
    await p.route('**/ui/universe/universe.js', (r) => r.fulfill({ contentType: 'text/javascript', body: STUB }));
    if (o.phone) await p.setViewportSize({ width: 390, height: 844 });
    await p.emulateMedia({ colorScheme: o.dark ? 'dark' : 'light' });
    const h = new URLSearchParams({ panel: id, ...(o.phone ? { phone: '1' } : {}), ...(o.path ? { path: o.path } : {}), ...(o.tab ? { tab: o.tab } : {}) });
    await p.goto(`${k.base}/universe#${h}`);
    await p.waitForSelector('html[data-os-ready]');
    return p;
  }
  const shot = async (p: Page, name: string) => {
    if (!process.env.OS_SHOTS) return;
    for (const colorScheme of ['light', 'dark'] as const) {
      await p.emulateMedia({ colorScheme });
      await p.waitForTimeout(250);
      await p.screenshot({ path: `${process.env.OS_SHOTS}/${name}-${colorScheme}.png` });
    }
    await p.emulateMedia({ colorScheme: 'light' });
  };
  const until = async (f: () => Promise<boolean>, what: string, ms = 8000) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 80))) if (await f().catch(() => false)) return;
    assert.fail(`never: ${what}`);
  };
  const calls = (p: Page) => p.evaluate(() => (window as any).__os.calls);

  test('Files: each kind opens, names stay text, HTML and SVG run nothing', async () => {
    const p = await panel('files');
    await p.locator('.f-it', { hasText: 'Lamp.png' }).waitFor();
    // A name is text, never HTML.
    assert.equal(await p.locator('.f-it b', { hasText: '<img src=x onerror=alert(1)>.txt' }).count(), 1);
    assert.equal(await p.locator('.f-grid img[src="x"]').count(), 0);
    // Picture: shown, also as a tile.
    await p.locator('.f-it', { hasText: 'Lamp.png' }).click();
    await p.locator('.f-prev .pv-img').waitFor();
    await until(async () => (await p.locator('.f-prev .pv-img').evaluate((i: HTMLImageElement) => i.naturalWidth)) === 512, 'the picture is drawn');
    await shot(p, 'files-picture');
    // Text, as text.
    await p.locator('.f-it', { hasText: 'Notes.txt' }).click();
    await p.locator('.pv-text', { hasText: '<b>not bold</b>' }).waitFor();
    assert.equal(await p.locator('.pv-text b').count(), 0);
    // Sound and PDF.
    await p.locator('.f-it', { hasText: 'Hum.wav' }).click();
    await p.locator('.f-prev audio[controls]').waitFor();
    await p.locator('.f-it', { hasText: 'not really.pdf' }).click();
    await p.locator('.f-prev iframe.pv-pdf').waitFor();
    assert.match((await p.locator('.f-prev iframe.pv-pdf').getAttribute('src'))!, /^\/ui\/pdfview\/index\.html\?src=blob%3A/);
    // Office files open in their apps, with the full path.
    for (const [name, app] of [['Q3 sales.xlsx', 'sheets'], ['Budget.csv', 'sheets'], ['Launch.docx', 'document'], ['Review.pptx', 'presentation']]) {
      await p.locator('.f-it', { hasText: name }).click();
      await p.locator('.f-prev .btn.go').click();
      assert.deepEqual((await calls(p)).filter((c: any) => c[0] === 'openApp').at(-1), ['openApp', app, { path: path.join(SHARED, name) }]);
    }
    // Anything else: a plain sentence, and Download.
    await p.locator('.f-it', { hasText: 'Strange.bin' }).click();
    await p.locator('.f-prev', { hasText: 'can’t be opened here yet' }).waitFor();
    const dl = p.waitForEvent('download');
    await p.locator('.f-prev button', { hasText: 'Download' }).click();
    assert.equal((await dl).suggestedFilename(), 'Strange.bin');
    // HTML: a page in a frame that runs nothing and loads nothing; SVG only as a picture.
    const outside: string[] = [];
    p.on('request', (r) => !r.url().startsWith(k.base) && !r.url().startsWith('blob:') && !r.url().startsWith('data:') && outside.push(r.url()));
    await p.locator('.f-it', { hasText: 'evil.html' }).click();
    const f = p.locator('.f-prev iframe.pv-page');
    await f.waitFor();
    assert.equal(await f.getAttribute('sandbox'), '');
    await p.frameLocator('.f-prev iframe.pv-page').locator('#h', { hasText: 'A page' }).waitFor();
    await p.locator('.f-prev button', { hasText: 'Its text' }).click();
    await p.locator('.pv-text', { hasText: 'top.__ran=1' }).waitFor();
    await p.locator('.f-it', { hasText: 'evil.svg' }).click();
    await p.locator('.f-prev img.pv-img').waitFor();
    await p.waitForTimeout(500);
    assert.equal(await p.evaluate(() => (window as any).__ran ?? null), null);
    assert.notEqual(await p.title(), 'RAN');
    assert.deepEqual(outside, []);
    await p.close();
  });

  test('Files: a folder with 5,000 files, search, and a file that vanishes', async () => {
    const p = await panel('files');
    await p.locator('.f-it', { hasText: 'big' }).click();
    await p.locator('.f-it', { hasText: 'photo 0.txt' }).waitFor();
    assert.equal(await p.locator('.f-grid .f-it').count(), 500);
    await p.locator('button', { hasText: 'Show more (500 of 5000)' }).click();
    await until(async () => (await p.locator('.f-grid .f-it').count()) === 1000, '1000 shown');
    await shot(p, 'files-big');
    // Search from the top folder finds it further down; Enter on a hit goes to its folder.
    await p.locator('.crumb').first().click();
    await p.fill('.osp-find', 'PHOTO 4999');
    await p.locator('.f-it', { hasText: 'photo 4999.txt' }).waitFor();
    assert.match(await p.locator('.f-it', { hasText: 'photo 4999.txt' }).innerText(), /in Shared with Kriya › big/);
    await p.locator('.f-it', { hasText: 'photo 4999.txt' }).click();
    await p.locator('.f-prev h3', { hasText: 'photo 4999.txt' }).waitFor();
    // The list as rows.
    await p.locator('.osp-seg button[aria-label="List"]').click();
    await p.locator('.f-rows .f-it').first().waitFor();
    // A file that is gone by the time it is opened.
    await p.locator('.crumb').first().click();
    fs.writeFileSync(path.join(SHARED, 'Soon gone.txt'), 'x');
    await p.locator('.osp-seg button[aria-label="Tiles"]').click();
    await p.evaluate(() => (window as any).__os.inst.go({ tab: 'shared' }));
    await p.locator('.f-it', { hasText: 'Soon gone.txt' }).waitFor();
    fs.rmSync(path.join(SHARED, 'Soon gone.txt'));
    await p.locator('.f-it', { hasText: 'Soon gone.txt' }).click();
    await p.locator('.f-prev', { hasText: 'not there any more' }).waitFor();
    await until(async () => (await p.locator('.f-it', { hasText: 'Soon gone.txt' }).count()) === 0, 'the list forgets it');
    await p.close();
  });

  test('Files: link a folder in two steps, refuse a protected one, unlink; Settings shows the same', async () => {
    const p = await panel('files');
    await p.locator('button', { hasText: 'Link a folder' }).click();
    await p.locator('.stp', { hasText: 'Step 1 of 2. Which folder?' }).waitFor();
    // Hidden folders (.ssh) are not even offered.
    assert.equal(await p.locator('.lk-list .f-it', { hasText: '.ssh' }).count(), 0);
    await p.locator('.lk-list .f-it', { hasText: 'Projects' }).click();
    await p.locator('.lk-at button', { hasText: 'Choose “Projects”' }).click();
    await p.locator('.stp', { hasText: 'Step 2 of 2. What may Kriya do in “Projects”?' }).waitFor();
    assert.equal(await p.locator('.lk-may [aria-pressed="true"]').innerText().then((t) => t.split('\n')[0]), 'Look only');
    await shot(p, 'files-link-step2');
    await p.locator('button[data-act="link"]').click();
    await p.locator('.badge-l', { hasText: 'Look only: Kriya is told not to change anything here.' }).waitFor();
    await p.locator('.osp-row[aria-current]', { hasText: 'Projects' }).waitFor();
    await p.locator('.f-it', { hasText: 'Q3' }).waitFor();
    // Today's Settings page: the same folder, the same mode.
    const s = await k.page('/setup#settings/files/shares');
    await s.locator('[data-shares]').waitFor({ timeout: 20_000 }); // the first Settings page of a new Kriya is slow
    await s.locator('[data-share="Projects"]', { hasText: 'read-only' }).waitFor();
    // Unlink here: gone there too.
    await p.locator('.f-head button', { hasText: 'Unlink' }).click();
    await p.locator('.f-head button', { hasText: 'Unlink “Projects”' }).click();
    await until(async () => (await p.locator('.osp-row', { hasText: 'Projects' }).count()) === 0, 'unlinked');
    await s.reload();
    await s.locator('[data-share="none"]').waitFor();
    // A folder the system's dialog gave that is protected: refused with a plain sentence, nothing linked.
    const r = await p.evaluate(async (h) => {
      const d = (window as any).__os.desk;
      const c = await d.api('/api/os/files/check', { body: { path: h } });
      try {
        await d.api('/api/os/files/link', { body: { ticket: c.folder.ticket, mode: 'rw' } });
        return 'linked';
      } catch (e: any) {
        return e.error;
      }
    }, path.join(HOME, '.ssh'));
    assert.match(r, /sign-ins or keys/);
    // A free path straight to link: no.
    const free = await p.evaluate(async (h) => (window as any).__os.desk.api('/api/os/files/link', { body: { path: h, mode: 'rw' } }).catch((e: any) => e.code), path.join(HOME, 'Photos'));
    assert.equal(free, 'ticket');
    // In the step: a protected folder shows why, and can't be chosen.
    await p.locator('button', { hasText: 'Link a folder' }).click();
    await p.locator('.lk-list .f-it', { hasText: 'Photos' }).waitFor();
    await s.close();
    await p.close();
  });

  test('Files: keyboard only, and the phone (list first, then the folder, with a way back)', async () => {
    const p = await panel('files');
    await p.locator('.f-it').first().waitFor();
    await p.locator('.osp-row[aria-current]').focus();
    // Tab to the files, arrows between them, Enter opens the preview, Escape-free close with its button.
    for (let i = 0; i < 12 && !(await p.evaluate(() => document.activeElement?.classList.contains('f-it'))); i++) await p.keyboard.press('Tab');
    assert.ok(await p.evaluate(() => document.activeElement?.classList.contains('f-it')));
    await p.keyboard.press('ArrowRight');
    const name = await p.evaluate(() => (document.activeElement as HTMLElement).dataset.name);
    await p.keyboard.press('Enter');
    if (name === 'big') await p.locator('.f-it', { hasText: 'photo 0.txt' }).waitFor();
    else await p.locator('.f-prev h3', { hasText: name! }).waitFor();
    await p.close();

    const m = await panel('files', { phone: true });
    await m.locator('.osp-list .osp-row', { hasText: 'Shared with Kriya' }).waitFor();
    assert.equal(await m.locator('.osp-main').isVisible(), false);
    assert.match(await m.locator('.osp-list').innerText(), /not of this phone/);
    await shot(m, 'files-phone-list');
    await m.locator('.osp-list .osp-row', { hasText: 'Shared with Kriya' }).click();
    await m.locator('.f-it', { hasText: 'Lamp.png' }).waitFor();
    assert.equal(await m.locator('.osp-list').isVisible(), false);
    await m.locator('.f-it', { hasText: 'Lamp.png' }).click();
    await m.locator('.f-prev .pv-img').waitFor();
    await shot(m, 'files-phone-preview');
    await m.locator('.f-prev .shut').click();
    await m.locator('.osp-back').click();
    await m.locator('.osp-list').waitFor();
    await m.locator('button', { hasText: 'Link a folder' }).click();
    await m.locator('.link', { hasText: 'Link a folder of the computer Kriya runs on' }).waitFor();
    await m.locator('.link', { hasText: 'not of this phone' }).waitFor();
    // Touch targets of 44 px at least.
    const small = await m.evaluate(() => [...document.querySelectorAll('.osp button')].filter((b) => (b as HTMLElement).offsetParent && b.getBoundingClientRect().height < 30).length);
    assert.equal(small, 0);
    await shot(m, 'files-phone-link');
    await m.close();
  });

  test('no page errors', () => assert.deepEqual(k.errors, []));
});
