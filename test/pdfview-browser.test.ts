import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Frame } from 'playwright-core';
import { agentPorts, freePort, tmpDir } from './harness.ts';
import { makePdf } from './pdf-fixture.ts';

// A PDF on the canvas (canvas_show file=*.pdf) shows in the bundled pdf.js viewer (web/pdfview/), not the browser's
// own PDF plugin, which Kriya Desktop (Electron) and headless Chromium don't have: every page drawn, its text
// selectable, a Download button for the file itself; nothing from a CDN. The file is still served inline and
// frameable. Light and dark (screenshots to $SCREENSHOT_DIR when set). Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-pdfview-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'pdfview-test-token';
const SHOTS = process.env.SCREENSHOT_DIR ?? '';
const PDF = path.join(HOME, 'Form 26AS.pdf');

let server: ChildProcess;
let browser: Browser;

const agent = async (verb: string, args: unknown) => {
  const r = await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return (await r.json()) as any;
};

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  fs.writeFileSync(PDF, makePdf(['Annual Tax Statement', 'Part B: details of tax deducted']));
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-pdftest-${PORT}`, UPA_TOOLS: 'none' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.kill();
  spawnSync('tmux', ['-L', `upa-pdftest-${PORT}`, 'kill-server']);
});

/** The canvas iframe's frame once the viewer has laid out its pages. */
async function viewer(page: import('playwright-core').Page): Promise<Frame> {
  const el = await page.locator('iframe.frame').elementHandle();
  const f = (await el!.contentFrame())!;
  await f.waitForSelector('body[data-ready="true"]', { timeout: 20_000 });
  return f;
}

describe('a PDF on the canvas', { skip }, () => {
  test('the bundled viewer draws every page with selectable text and offers the file, in light and dark', { timeout: 90_000 }, async () => {
    const shown = await agent('canvas_show', { title: 'Form 26AS', file: PDF });
    assert.match(decodeURI(shown.url), /\/canvas\/[\w-]+\/v1\/Form 26AS\.pdf$/);
    // The file itself: inline, frameable.
    const raw = await fetch(new URL(encodeURI(decodeURI(shown.url)), BASE));
    assert.equal(raw.status, 200);
    assert.equal(raw.headers.get('content-type'), 'application/pdf');
    assert.ok(!/attachment/.test(raw.headers.get('content-disposition') ?? ''), 'inline');
    assert.equal(raw.headers.get('x-frame-options'), null);
    assert.ok(!/frame-ancestors/.test(raw.headers.get('content-security-policy') ?? ''));

    for (const scheme of ['light', 'dark'] as const) {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: scheme });
      const page = await ctx.newPage();
      const errors: string[] = [];
      const external: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      // The brand's web fonts aside (the panel's own), nothing comes from another site; the agent's own canvas origin
      // (its port + 100, server/canvasorigin.ts: the panel checks it answers) is this server.
      const own = `http://127.0.0.1:${PORT + 1}`; // this server's canvas origin (agentPorts)
      page.on('request', (r) => !/^(data:|blob:|https:\/\/fonts\.(googleapis|gstatic)\.com\/)/.test(r.url()) && !r.url().startsWith(BASE) && !r.url().startsWith(`${own}/`) && external.push(r.url()));
      await page.goto(BASE);
      await page.locator('.item-bar').waitFor();
      const src = await page.locator('iframe.frame').getAttribute('src');
      assert.match(src!, /^\/ui\/pdfview\/index\.html\?src=/);
      const f = await viewer(page);
      assert.equal(await f.locator('#msg').textContent(), '2 pages');
      assert.equal(await f.locator('#name').textContent(), 'Form 26AS.pdf');
      await f.waitForSelector('.page[data-n="1"][data-drawn="true"]');
      // Drawn: the canvas has dark (text) pixels on its white page.
      const ink = await f.evaluate(() => {
        const c = document.querySelector('.page[data-n="1"] canvas') as HTMLCanvasElement;
        const d = c.getContext('2d')!.getImageData(0, 0, c.width, Math.floor(c.height / 4)).data;
        let dark = 0;
        for (let i = 0; i < d.length; i += 4) if (d[i]! < 100) dark++;
        return { dark, w: c.getBoundingClientRect().width, room: Math.min(document.getElementById('pages')!.clientWidth - 28, 1100) };
      });
      assert.ok(ink.dark > 200, `text drawn on page 1 (${ink.dark} dark pixels)`);
      assert.ok(Math.abs(ink.w - ink.room) < 2 && ink.w > 300, `fit to the width (${ink.w} of ${ink.room})`);
      assert.match(await f.locator('.page[data-n="1"] .textLayer').innerText(), /Annual Tax Statement/);
      await f.locator('.page[data-n="2"]').scrollIntoViewIfNeeded();
      await f.waitForSelector('.page[data-n="2"][data-drawn="true"]');
      assert.match(await f.locator('.page[data-n="2"] .textLayer').innerText(), /Part B/);
      const dl = f.locator('a#download');
      assert.equal(await dl.getAttribute('download'), 'Form 26AS.pdf');
      assert.equal(decodeURI(new URL((await dl.getAttribute('href'))!, BASE).pathname), decodeURI(new URL(shown.url, BASE).pathname));
      await f.evaluate(() => scrollTo(0, 0));
      if (SHOTS) {
        fs.mkdirSync(SHOTS, { recursive: true });
        await page.screenshot({ path: path.join(SHOTS, `canvas-pdf-${scheme}.png`) });
      }
      assert.deepEqual(external, [], 'nothing from another site (no CDN)');
      assert.deepEqual(errors, []);
      await ctx.close();
    }
  });

  test('the viewer opens only PDFs of its own site', { timeout: 30_000 }, async () => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto(`${BASE}/ui/pdfview/index.html?src=${encodeURIComponent('https://example.com/a.pdf')}`);
    await page.waitForFunction(() => document.getElementById('msg')?.textContent === 'No PDF to show');
    assert.equal(await page.locator('a#download').isHidden(), true);
    await ctx.close();
  });
});
