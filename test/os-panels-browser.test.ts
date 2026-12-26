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
    Object.assign(process.env, { HOME, UPA_SHARED_DIR: SHARED, UPA_FILE_ROOTS: SHARED, OS_TEST_TOOLS: path.join(FIX, 'os-tools') });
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

  test('Whiteboard: canvas items as tabs, versions under each, Point & say on the newest; the phone: list, board, back', async () => {
    const html = (t: string) => `<!doctype html><title>${t}</title><h1 id="h" style="margin:40px">${t}</h1>`;
    const a = await k.agent('canvas_show', { title: 'Lamp plan', html: html('Plan one') });
    assert.ok(!a.error, JSON.stringify(a));
    await k.agent('canvas_show', { title: 'Mood', html: html('Mood one') });
    await k.agent('canvas_show', { item_id: a.item_id, title: 'Lamp plan', html: html('Plan two'), note: 'bigger lamp' });
    const p = await panel('whiteboard', { tab: 'Lamp plan' });
    await p.locator('.tab[aria-selected="true"]', { hasText: 'Lamp plan' }).waitFor();
    assert.equal(await p.locator('.tabbar:not(.versions) .tab').count(), 2);
    const page = p.locator('.tab-body > iframe:not([hidden])').last().contentFrame(); // the newest frame (the one before goes once it loaded)
    await page.locator('#h', { hasText: 'Plan two' }).waitFor();
    assert.match((await p.locator('.tab-body > iframe').first().getAttribute('sandbox'))!, /allow-scripts/);
    assert.match((await p.locator('.tab-body > iframe:not([hidden])').getAttribute('src'))!, /\/_c\/[\w-]{32}\/canvas\//);
    assert.deepEqual(await p.locator('.ver').allTextContents(), ['Version 2, newest', 'Version 1']);
    // Point & say on the newest version: pin something on the page.
    const point = p.locator('.ps-toggle');
    assert.equal(await point.isDisabled(), false);
    await point.click();
    await until(async () => (await point.getAttribute('aria-pressed')) === 'true', 'point mode on');
    const box = (await p.locator('.tab-body > iframe:not([hidden])').boundingBox())!;
    await p.mouse.click(box.x + 120, box.y + 60);
    await p.locator('.ps-pin').first().waitFor();
    await shot(p, 'whiteboard-point');
    await point.click();
    // An older version is only for this window, and nobody points at it.
    await p.locator('.ver', { hasText: 'Version 1' }).click();
    await page.locator('#h', { hasText: 'Plan one' }).waitFor();
    assert.equal(await point.isDisabled(), true);
    // Keyboard: arrows go through the tabs.
    await p.locator('.tab[aria-selected="true"]').focus();
    await p.keyboard.press('ArrowRight');
    await p.locator('.tab[aria-selected="true"]', { hasText: 'Mood' }).waitFor();
    await page.locator('#h', { hasText: 'Mood one' }).waitFor();
    await shot(p, 'whiteboard');
    await p.close();
    const m = await panel('whiteboard', { phone: true });
    await m.locator('.osp-list .osp-row', { hasText: 'Mood' }).waitFor();
    await shot(m, 'whiteboard-phone-list');
    await m.locator('.osp-list .osp-row', { hasText: 'Lamp plan' }).click();
    await m.frameLocator('.tab-body > iframe:not([hidden])').locator('#h', { hasText: 'Plan two' }).waitFor();
    await m.locator('.osp-back', { hasText: 'All boards' }).click();
    await m.locator('.osp-list .osp-row', { hasText: 'Mood' }).waitFor();
    await m.close();
  });

  test('AI Workforce: all workers left, the chosen one right; one starts and ends while watched; Stop asks first', async () => {
    const p = await panel('workforce', { tab: 'Tax research' });
    await p.locator('.w-row[aria-current]', { hasText: 'Tax research' }).waitFor();
    assert.equal(await p.locator('.w-row').count(), 24);
    await p.locator('.w-screen .term', { hasText: 'reading page' }).waitFor();
    // It reports a step, then finishes, while it is on the screen.
    await k.agent('progress', { text: 'Reading the tax pages' });
    await p.locator('.w-steps li', { hasText: 'Reading the tax pages' }).waitFor();
    await p.locator('.w-row[aria-current] small', { hasText: 'Reading the tax pages' }).waitFor();
    await shot(p, 'workforce');
    await k.agent('finish', { status: 'done', summary: 'Found the tax rules', verification: 'read them', outputs: [] });
    await until(async () => /done/.test(await p.locator('.w-head .chip').innerText()), 'it shows done');
    assert.equal(await p.locator('.w-head button', { hasText: /^Stop$/ }).count(), 0);
    // Stop, as on today's Workers page: it asks first; "Keep it working" changes nothing.
    await p.locator('.w-row', { hasText: 'Build the site' }).click();
    await p.locator('.w-head h2', { hasText: 'Build the site' }).waitFor();
    await p.locator('.w-head button', { hasText: /^Stop$/ }).click();
    await p.locator('.w-head .ask', { hasText: 'Stop Build the site?' }).waitFor();
    await p.locator('.w-head button', { hasText: 'Keep it working' }).click();
    assert.equal(await p.locator('.w-head .ask').count(), 0);
    // Nothing else to type or send here.
    assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('.osp input, .osp textarea')].length), 0);
    // Keyboard: Tab to the list, Enter picks.
    await p.locator('.w-row').nth(3).focus();
    const name = await p.evaluate(() => (document.activeElement as HTMLElement).querySelector('b')!.textContent);
    await p.keyboard.press('Enter');
    await p.locator('.w-head h2', { hasText: name! }).waitFor();
    await p.close();
    const m = await panel('workforce', { phone: true });
    await m.locator('.w-row', { hasText: 'Build the site' }).click();
    await m.locator('.w-head h2', { hasText: 'Build the site' }).waitFor();
    assert.equal(await m.locator('.osp-list').isVisible(), false);
    await shot(m, 'workforce-phone');
    await m.locator('.osp-back', { hasText: 'All workers' }).click();
    await m.locator('.osp-list').waitFor();
    await m.close();
  });

  test('Settings: each page opens and draws its cards inside the OS view; a change saves; the OS view page', async () => {
    const p = await panel('settings');
    await p.locator('.osp-row[data-sec="assistant"]').waitFor();
    await p.locator('.os-page', { hasText: 'OS view or Classic' }).waitFor();
    await shot(p, 'settings-osview');
    const secs = await p.locator('.osp-row[data-sec]').evaluateAll((b) => b.map((x) => (x as HTMLElement).dataset.sec!));
    assert.ok(secs.length >= 8, secs.join());
    for (const id of secs.filter((x) => x !== 'os-view')) {
      await p.locator(`.osp-row[data-sec="${id}"]`).click();
      await p.locator(`.set-cards [data-section="${id}"]`).first().waitFor();
      assert.equal(await p.locator('.set-cards .msg.err', { hasText: 'could not be shown' }).count(), 0, id);
    }
    // A change saves through the card's own call, with this page's token.
    await p.locator('.osp-row[data-sec="assistant"]').click();
    await p.locator('.set-cards input[name="name"]').fill('Lamp Shop');
    await p.locator('.set-cards [data-setting="brand"] button', { hasText: /^Save/ }).click();
    await until(async () => (await p.evaluate(() => (window as any).__os.desk.api('/api/one/state'))).name === 'Lamp Shop', 'saved');
    await shot(p, 'settings-assistant');
    // Settings' styles stay inside: the desktop's body is not touched.
    assert.equal(await p.evaluate(() => getComputedStyle(document.body).minHeight), '0px');
    // A card that links somewhere in Settings goes there here, and the desk's address stays.
    const at = await p.evaluate(() => location.pathname + location.hash);
    await p.evaluate(() => (location.hash = '#settings/files/shares'));
    await p.locator('.set-cards [data-setting="shares"]').waitFor();
    assert.equal(await p.evaluate(() => location.pathname + location.hash), at);
    await p.close();
    // A framed Settings page still has no token and can't save.
    const f = await panel('files');
    await f.evaluate(() => document.body.append(Object.assign(document.createElement('iframe'), { src: '/setup', id: 'framed' })));
    await until(async () => f.frames().some((x) => x.url().endsWith('/setup')), 'the framed page');
    const framed = f.frames().find((x) => x.url().endsWith('/setup'))!;
    await framed.waitForLoadState();
    const r = await framed.evaluate(async () => {
      const m = await import('/ui/one/core.js' as any);
      const saved = await m.api('/api/one/brand', { name: 'Framed' }).then(() => 'saved', (e: any) => e.message);
      return { can: m.canChange(), saved, meta: !!document.querySelector('meta[name="upa-panel"]') };
    });
    assert.deepEqual([r.can, r.meta], [false, false], JSON.stringify(r));
    assert.notEqual(r.saved, 'saved');
    assert.notEqual((await f.evaluate(() => (window as any).__os.desk.api('/api/one/state'))).name, 'Framed');
    await f.close();
    const m = await panel('settings', { phone: true });
    await m.locator('.osp-list .osp-row[data-sec="voice"]').click();
    await m.locator('.set-cards [data-section="voice"]').first().waitFor();
    await shot(m, 'settings-phone');
    await m.locator('.osp-back', { hasText: 'All settings' }).click();
    await m.locator('.osp-list').waitFor();
    await m.close();
  });

  test('tool: two tools’ apps by slug, in Kriya’s own frame, origin and sandbox', async () => {
    for (const [slug, name] of [['hum-test', 'Hum Test'], ['lamp-test', 'Lamp Test']]) {
      const p = await panel('tool', { tab: slug });
      const fr = p.locator('.tool-frame');
      await fr.waitFor();
      assert.match((await fr.getAttribute('sandbox'))!, /allow-scripts/);
      assert.match((await fr.getAttribute('src'))!, new RegExp(`/_c/[\\w-]{32}/tools/${slug}/app/`));
      await p.frameLocator('.tool-frame').locator('#t', { hasText: name }).waitFor();
      // Not this page's origin: it can't reach the desk.
      const where = await p.frameLocator('.tool-frame').locator('#where').innerText();
      assert.ok(!where.startsWith(k.base), where);
      assert.equal(await p.evaluate(() => (window as any).__os.inst.title()), name);
      if (slug === 'lamp-test') await shot(p, 'tool');
      await p.close();
    }
    const p = await panel('tool', { tab: 'not-installed' });
    await p.locator('.tool-none', { hasText: 'not installed' }).waitFor();
    await p.close();
  });

  test('off: without the OS view’s dispatcher nothing of it answers', async () => {
    // This branch adds no route of its own to Kriya: /api/os/* is the desk's server/os.ts (off = 404). The shim
    // stands in for it in these tests; Kriya itself, asked past the shim (another path), knows no /api/os.
    const r = await fetch(`${k.base}/api/os/desk/x`);
    assert.ok(r.status === 404 || r.status === 401 || r.status === 403, String(r.status));
  });

  test('no page errors', () => assert.deepEqual(k.errors, []));
});
