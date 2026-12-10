import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';

// No jitter in the panel's live views (web/kit/live.js: keyed, sync, followScroll), in headless Chromium against the
// real server and a fake host API (UPA_TEST_HOST_API) whose host workers and their screens change while the user reads, on a desktop
// (1440×900) and a phone (390×844):
//   - the Workers list: a row is the SAME node after a progress note, a status change and a new worker; the list's
//     scroll position and the focused row stay; nothing shifts
//   - a worker's detail: the screen follows new output only at the bottom; scrolled up it holds, the "Jump to latest"
//     pill shows and works, then it follows again; output is appended, not rewritten; a message being typed stays
//   - list → detail → Back (the button, Esc, the browser's Back) on the phone: the list's scroll and focus come back
//   - the chat: scrolled up while messages arrive, it holds, the pill shows and works; at the bottom it follows
//   - the top bar's chips, the canvas tabs and the frame on screen, the Terminal view: the same nodes after updates
//   - the kit's gallery (/kit): keyed and followScroll by themselves
// Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-nojitter-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-nojitter-${PORT}`;
const TOKEN = 'nojitter-agent-token';

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const hostWorker = (id: string, name: string, status: string, min: number, extra: Record<string, unknown> = {}) => ({
  id, name, status, model: 'opus', effort: 'high', folder: `/home/u/projects/${name}`, extraDirs: [], allow: [], progress: [{ ts: ago(min - 1), text: `${name}: started` }], result: null,
  awaitingAnswer: false, question: null, costUsd: 1.5, contextPct: 20, attach: `tmux -L upa-host attach -t upa-hw-${id}`, createdAt: ago(min), finishedAt: null, ...extra,
});
// What the fake launchpad serves: the tests change these while a page is open.
let hws: any[] = [];
let screen: string[] = [];
const resetLaunchpad = () => {
  hws = [hostWorker('hwtts01', 'tts-service', 'working', 9), hostWorker('hwbench2', 'gpu-bench', 'done', 60, { finishedAt: ago(41), result: { status: 'done', summary: 'Throughput **412 tok/s**.', verification: 'ran twice', outputs: [] } })];
  screen = Array.from({ length: 80 }, (_, i) => `line ${i + 1} of the screen`);
};
resetLaunchpad();
const lp = http.createServer(async (req, res) => {
  for await (const _ of req) { /* drain */ }
  const send = (s: number, b: unknown) => res.writeHead(s, { 'content-type': 'application/json' }).end(JSON.stringify(b));
  if (req.url === '/host-workers') return send(200, { host_workers: hws });
  const m = req.url!.match(/^\/host-workers\/(\w+)(\?screen=1)?$/);
  const w = m && hws.find((x) => x.id === m[1]);
  if (!w) return send(404, { error: 'no host worker' });
  send(200, { ...w, task: 'Set up the new TTS model as a service.', approach: 'Use the template.', verification: 'curl /health', ...(m[2] ? { screen: screen.join('\n') } : {}) });
});

const worker = (id: string, name: string, status: string, min: number, extra: Record<string, unknown> = {}) => ({
  id, name, task: `the ${name} job`, approach: '', verification: '', folder: `/agent/master/drafts/${name}`, model: 'sonnet', effort: 'medium', tools: [], extraDirs: [],
  status, progress: [{ ts: ago(min - 1), text: `${name}: halfway` }], result: null, pending: [], briefSent: true, nudges: 0, costUsd: 0.31, createdAt: ago(min), finishedAt: null, ...extra,
});

let server: ChildProcess;
let browser: Browser;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 15_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  let last: unknown;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v as NonNullable<T>;
    } catch (e) {
      last = e;
    }
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${(last as Error).message}` : ''}`);
}
const agent = async (verb: string, args: unknown) => {
  const r = await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return (await r.json()) as any;
};

before(async () => {
  if (skip) return;
  await new Promise<void>((r) => lp.listen(0, '127.0.0.1', r));
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({
    sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } },
    // Enough rows for the list to scroll, 12 of them finished (so there is an "older" group).
    workers: [worker('w-batch', 'batch-publish', 'working', 4), worker('w-crawl', 'site-crawl', 'failed', 25),
      ...Array.from({ length: 12 }, (_, i) => worker(`w-d${i}`, `job-${i}`, 'done', 100 + i * 10, { finishedAt: ago(95 + i * 10), result: { status: 'done', summary: `Job ${i} is ready.`, verification: 'checked', outputs: [] } }))],
  }));
  // A chat long enough to scroll.
  fs.writeFileSync(path.join(HOME, 'state', 'chat.jsonl'), Array.from({ length: 40 }, (_, i) =>
    JSON.stringify({ id: `m-seed-${i}`, ts: ago(60 - i), role: i % 2 ? 'assistant' : 'user', text: i % 2 ? `Answer ${i}: a line or two of text, long enough to take some room in the list of messages.` : `Question ${i}?`, meta: {} })).join('\n') + '\n');
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: SOCKET, UPA_TOOLS: 'none', UPA_TTS_URL: 'http://127.0.0.1:1',
      UPA_TEST_HOST_API: `http://127.0.0.1:${(lp.address() as AddressInfo).port}` },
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
  lp.close();
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
});

type View = { name: string; width: number; height: number; phone: boolean };
const VIEWS: View[] = [{ name: 'desktop', width: 1440, height: 900, phone: false }, { name: 'phone', width: 390, height: 844, phone: true }];

async function openPanel(v: View) {
  const ctx = await browser.newContext({ viewport: { width: v.width, height: v.height }, ...(v.phone ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}) });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE);
  await page.waitForSelector('#messages .msg', { state: 'attached' });
  await page.locator('#master .pill').waitFor();
  return { page, errors };
}
async function openWorkers(v: View) {
  const o = await openPanel(v);
  await o.page.locator('#master button.chip.link').click();
  await o.page.waitForSelector('.wk-list .entry');
  await until('the host workers in the list', () => o.page.locator('.wk-list .entry[data-id="hwtts01"]').count());
  return o;
}

// In the page: remember nodes under a name, and say later whether they are still the very same nodes, in the page.
const mark = (page: Page, name: string, selector: string) =>
  page.evaluate(([n, s]) => {
    const w = window as any;
    (w.__marks ??= {})[n] = [...document.querySelectorAll(s)];
    return w.__marks[n].length as number;
  }, [name, selector] as const);
const sameNodes = (page: Page, name: string, selector: string) =>
  page.evaluate(([n, s]) => {
    const now = new Set(document.querySelectorAll(s));
    return ((window as any).__marks[n] as Element[]).every((el) => el.isConnected && now.has(el));
  }, [name, selector] as const);
/** A row that is fully in view in the scrolled list (so pressing it scrolls nothing): its data-id. */
const rowInView = (page: Page) =>
  page.locator('.wk-list').evaluate((l) => {
    const box = l.getBoundingClientRect();
    const rows = [...l.querySelectorAll('.entry')].filter((e) => e.getBoundingClientRect().top >= box.top + 4 && e.getBoundingClientRect().bottom <= box.bottom - 4);
    return rows[Math.floor(rows.length / 2)]!.getAttribute('data-id')!;
  });
const scrollGap = (page: Page, selector: string) => page.locator(selector).evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight);

for (const v of VIEWS) {
  describe(`no jitter, ${v.name} (${v.width}×${v.height})`, { skip, concurrency: false }, () => {
    test('the Workers list: rows stay the same nodes, the scroll and the focus stay, while workers change', { timeout: 90_000 }, async () => {
      resetLaunchpad();
      const { page, errors } = await openWorkers(v);
      const list = page.locator('.wk-list');
      // The filters with their counts; the older finished workers behind "Show older".
      assert.equal(await page.locator('.wk-filter [data-value="all"] .wk-n').innerText(), '16');
      assert.equal(await page.locator('.wk-filter [data-value="running"] .wk-n').innerText(), '2');
      assert.equal(await page.locator('.wk-filter [data-value="done"] .wk-n').innerText(), '13');
      assert.equal(await page.locator('.wk-filter [data-value="failed"] .wk-n').innerText(), '1');
      assert.equal(await page.locator('.wk-list .entry').count(), 7, 'two running and the five latest finished (one of them failed)');
      assert.equal((await page.locator('.wk-older').innerText()).replace(/\s+/g, ' ').trim(), '▸ Show older 9');
      await page.locator('.wk-older').click();
      assert.equal(await page.locator('.wk-list .entry').count(), 16);
      assert.equal(await page.locator('.wk-older').getAttribute('aria-expanded'), 'true');
      // Newest first.
      const ids = await page.locator('.wk-list .entry').evaluateAll((els) => els.map((e) => e.getAttribute('data-id')));
      assert.deepEqual(ids.slice(0, 4), ['w-batch', 'hwtts01', 'w-crawl', 'hwbench2']);
      // Every row has the same height, whatever it holds.
      // To 1/100 px: on a slow machine a row measured 79.99994 or 80.00006 (a transform not quite settled), the same row.
      const heights = await page.locator('.wk-list .entry').evaluateAll((els) => [...new Set(els.map((e) => Math.round(e.getBoundingClientRect().height * 100) / 100))]);
      assert.deepEqual(heights, [80]);

      // Scrolled down, with the focus on a row in view.
      await mark(page, 'rows', '.wk-list .entry');
      await sleep(400); // the older rows have come in
      await list.evaluate((e) => (e.scrollTop = 260));
      const focused = await rowInView(page);
      await page.locator(`.wk-list .entry[data-id="${focused}"]`).focus();
      const top = await list.evaluate((e) => e.scrollTop);
      assert.equal(top, 260, 'the list scrolls');
      await page.evaluate(() => ((window as any).__focused = document.activeElement));
      const place = () => page.locator(`.wk-list .entry[data-id="${focused}"]`).evaluate((e) => e.getBoundingClientRect().top);
      const was = await place();

      // 1. A progress note and a new cost arrive for a row above.
      hws[0].progress.push({ ts: new Date().toISOString(), text: 'model downloaded (3.2 GB)' });
      hws[0].costUsd = 2.25;
      await until('the note in its row', async () => /model downloaded/.test(await page.locator('.wk-list .entry[data-id="hwtts01"] .wk-latest').innerText()));
      assert.match(await page.locator('.wk-list .entry[data-id="hwtts01"] .sub').first().innerText(), /\$2\.25$/);
      assert.ok(await sameNodes(page, 'rows', '.wk-list .entry'), 'the rows are the same nodes');
      assert.equal(await list.evaluate((e) => e.scrollTop), top, 'the scroll position');
      assert.ok(await page.evaluate(() => document.activeElement === (window as any).__focused), 'the focused row');
      assert.equal(await place(), was, 'nothing moved');

      // 2. Its status changes: the chip, the counts, a polite announcement; still the same row.
      hws[0].status = 'done';
      hws[0].result = { status: 'done', summary: 'The service runs.', verification: 'curl /health', outputs: [] };
      await until('the status in its row', async () => (await page.locator('.wk-list .entry[data-id="hwtts01"] .status-chip').innerText()) === 'done');
      assert.equal(await page.locator('.wk-filter [data-value="running"] .wk-n').innerText(), '1');
      assert.equal(await page.locator('.wk-filter [data-value="done"] .wk-n').innerText(), '14');
      assert.equal(await page.locator('.wk-view > [aria-live="polite"]').textContent(), 'tts-service: done');
      assert.equal(await page.locator('#master .workers-n b').innerText(), '1', 'the top bar counts the same');
      assert.ok(await sameNodes(page, 'rows', '.wk-list .entry'), 'the rows are the same nodes');
      assert.equal(await list.evaluate((e) => e.scrollTop), top);
      assert.ok(await page.evaluate(() => document.activeElement === (window as any).__focused));

      // 3. A new worker: one row more, the others are the nodes they were, the focus and the scroll stay.
      hws.unshift(hostWorker('hwnew03', 'fresh-job', 'working', 0));
      await until('the new row', () => page.locator('.wk-list .entry[data-id="hwnew03"]').count());
      assert.equal(await page.locator('.wk-list .entry').first().getAttribute('data-id'), 'hwnew03', 'newest first');
      assert.ok(await sameNodes(page, 'rows', '.wk-list .entry'));
      assert.equal(await list.evaluate((e) => e.scrollTop), top);
      assert.ok(await page.evaluate(() => document.activeElement === (window as any).__focused));

      // The filter narrows the same list; keys: ↓ moves over the rows.
      await mark(page, 'all-rows', '.wk-list .entry');
      await page.locator('.wk-filter [data-value="running"]').click();
      assert.deepEqual(await page.locator('.wk-list .entry').evaluateAll((els) => els.map((e) => e.getAttribute('data-id'))), ['hwnew03', 'w-batch']);
      await page.locator('.wk-filter [data-value="waiting"]').click();
      assert.equal(await page.locator('.wk-list .entry').count(), 0);
      assert.equal(await page.locator('.wk-none').innerText(), 'Nothing is waiting.');
      await page.locator('.wk-filter [data-value="all"]').click();
      assert.equal(await page.locator('.wk-list .entry').count(), 17, 'back on All: every worker again');
      assert.ok(await sameNodes(page, 'all-rows', '.wk-list .entry'), 'the rows that come back are the nodes they were (not drawn again)');
      await page.locator('.wk-list .entry').first().focus();
      await page.keyboard.press('ArrowDown');
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-id')), 'w-batch');
      await page.keyboard.press('End');
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-id')), 'w-d11');
      assert.deepEqual(errors, []);
      await page.context().close();
    });

    test('a worker\'s detail: the screen follows only at the bottom, the pill, appended output; a typed message, the sections and the focus stay', { timeout: 90_000 }, async () => {
      resetLaunchpad();
      const { page, errors } = await openWorkers(v);
      await page.locator('.wk-list .entry[data-id="hwtts01"]').click();
      const term = page.locator('.wk-detail pre.term');
      const pill = page.locator('.wk-detail .k-follow-pill');
      await until('the screen', async () => /line 80 of the screen/.test(await term.innerText()));
      await until('the brief', () => page.locator('.wk-detail .wk-brief:not(.loading)').count());
      assert.match(await page.locator('.wk-detail .wk-brief').innerText(), /Set up the new TTS model/);
      assert.ok(await pill.isHidden(), 'at the bottom: no pill');
      assert.ok((await scrollGap(page, '.wk-detail pre.term')) < 2, 'it starts at the newest output');
      const box = await page.locator('.wk-detail .term-box').evaluate((e) => e.getBoundingClientRect().height);

      // At the bottom: new output is appended (the text already there is not rewritten) and the box follows it.
      await page.evaluate(() => ((window as any).__text = document.querySelector('.wk-detail pre.term')!.firstChild));
      screen.push('line 81 of the screen', 'line 82 of the screen');
      await until('the new output', async () => /line 82 of the screen/.test(await term.innerText()));
      assert.ok(await page.evaluate(() => {
        const t = document.querySelector('.wk-detail pre.term')!;
        return t.firstChild === (window as any).__text && t.childNodes.length === 2 && /line 80 of the screen$/.test((t.firstChild as Text).data);
      }), 'appended as a new text node');
      assert.ok((await scrollGap(page, '.wk-detail pre.term')) < 2, 'followed to the bottom');
      assert.ok(await pill.isHidden());

      // Scrolled up, typing a message: output and a progress note arrive.
      await term.evaluate((e) => (e.scrollTop = 120));
      await pill.waitFor({ state: 'visible' });
      assert.equal(await pill.getAttribute('data-new'), null, 'nothing new yet');
      await mark(page, 'sections', '.wk-detail .section, .wk-detail .kv-row, .wk-detail .wk-timeline li, .wk-detail form, .wk-detail pre.term');
      const input = page.locator('.wk-detail form.msg-form input');
      await input.fill('half a mess');
      await page.evaluate(() => ((window as any).__focused = document.activeElement));
      screen.push('line 83 of the screen', 'line 84 of the screen');
      hws[0].progress.push({ ts: new Date().toISOString(), text: 'service unit written' });
      hws[0].costUsd = 3.5;
      await until('the output', async () => /line 84 of the screen/.test(await term.innerText()));
      await until('the note on the timeline', async () => (await page.locator('.wk-detail .wk-timeline li').count()) === 2);
      await until('the cost', async () => /^\$3\.50/.test(await page.locator('.wk-detail dd.usage').innerText()));
      assert.equal(await term.evaluate((e) => e.scrollTop), 120, 'the screen stays where the reader is');
      assert.ok(await pill.isVisible());
      assert.equal(await pill.getAttribute('data-new'), '', 'the pill says there is more');
      assert.ok(await sameNodes(page, 'sections', '.wk-detail .section, .wk-detail .kv-row, .wk-detail .wk-timeline li, .wk-detail form, .wk-detail pre.term'), 'the sections, the facts, the first note, the form and the screen are the same nodes');
      assert.ok(await page.evaluate(() => document.activeElement === (window as any).__focused), 'the message box keeps the focus');
      assert.equal(await input.inputValue(), 'half a mess', 'and what was typed');
      await page.keyboard.type('age');
      assert.equal(await input.inputValue(), 'half a message');
      assert.equal(await page.locator('.wk-detail .term-box').evaluate((e) => e.getBoundingClientRect().height), box, 'the screen box keeps its height');

      // "Jump to latest": at the bottom, the pill goes; then it follows again.
      await pill.click();
      await until('at the bottom', async () => (await scrollGap(page, '.wk-detail pre.term')) < 2);
      assert.ok(await pill.isHidden());
      screen.push('line 85 of the screen');
      await until('the next output', async () => /line 85 of the screen/.test(await term.innerText()));
      assert.ok((await scrollGap(page, '.wk-detail pre.term')) < 2, 'follows again');
      assert.ok(await pill.isHidden());

      // A screen that was redrawn (not a continuation) is shown as it is, still without moving a reader who scrolled up.
      await term.evaluate((e) => (e.scrollTop = 60));
      screen = screen.map((l) => l.replace('line', 'LINE'));
      await until('the redrawn screen', async () => /LINE 85 of the screen/.test(await term.innerText()));
      assert.equal(await term.evaluate((e) => e.scrollTop), 60);

      // The result arrives: a section with a copy button; the head is the node it was.
      hws[0].status = 'done';
      hws[0].result = { status: 'done', summary: 'The service runs.', verification: 'curl /health', outputs: ['/home/u/projects/tts/unit.service'] };
      await until('the result', () => page.locator('.wk-detail .wk-result').count());
      assert.equal(await page.locator('.wk-detail .wk-head .status-chip').innerText(), 'done');
      assert.ok(await sameNodes(page, 'sections', '.wk-detail .section, .wk-detail .kv-row, .wk-detail .wk-timeline li, .wk-detail form, .wk-detail pre.term'));
      assert.equal(await page.locator('.wk-detail .wk-result button.k-copy').count(), 1);
      assert.deepEqual(errors, []);
      await page.context().close();
    });

    test(v.phone ? 'list → detail → Back (the button, Esc, the browser\'s Back): the list\'s scroll and focus come back' : 'list | detail side by side: picking a row keeps the list where it is', { timeout: 60_000 }, async () => {
      resetLaunchpad();
      const { page, errors } = await openWorkers(v);
      const list = page.locator('.wk-list');
      await page.locator('.wk-older').click();
      await mark(page, 'rows', '.wk-list .entry');
      await sleep(400); // the older rows have come in
      await list.evaluate((e) => (e.scrollTop = 300));
      const top = await list.evaluate((e) => e.scrollTop);
      assert.equal(top, 300);
      const id = await rowInView(page);
      assert.match(id, /^w-d\d+$/, 'a finished worker of this agent');
      const name = `job-${id.slice(3)}`;
      const row = page.locator(`.wk-list .entry[data-id="${id}"]`);
      if (!v.phone) {
        await row.click();
        await page.locator(`.wk-detail[data-id="${id}"]`).waitFor();
        assert.ok(await list.isVisible(), 'the list stays next to the detail');
        assert.ok(await page.locator('.wk-back').isHidden(), 'no Back when both show');
        assert.equal(await list.evaluate((e) => e.scrollTop), top);
        assert.equal(await row.getAttribute('aria-current'), 'true');
        assert.ok(await sameNodes(page, 'rows', '.wk-list .entry'));
        assert.match(await page.locator('.wk-detail .wk-result').innerText(), new RegExp(`Job ${id.slice(3)} is ready`));
        assert.deepEqual(errors, []);
        return void (await page.context().close());
      }
      const back = [
        () => page.locator('.wk-back').click(),
        () => page.keyboard.press('Escape'),
        () => page.goBack(),
      ];
      for (const [i, goBack] of back.entries()) {
        await sleep(300); // the list has slid back in (a click on a moving row would make Playwright scroll to it)
        await row.click();
        await page.locator(`.wk-detail[data-id="${id}"]`).waitFor();
        assert.ok(await list.isHidden(), 'the detail is the screen');
        assert.equal(await page.locator('.wk-detail h3').innerText(), name);
        assert.ok(await page.evaluate(() => document.activeElement?.classList.contains('wk-back')), 'the focus is on Back');
        // Touch targets.
        assert.ok((await page.locator('.wk-back').boundingBox())!.height >= 44);
        await goBack();
        await list.waitFor({ state: 'visible' });
        assert.ok(await page.locator('.wk-detail').isHidden(), `back ${i}: the list is the screen`);
        assert.equal(await list.evaluate((e) => e.scrollTop), top, `back ${i}: the list is where it was`);
        assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-id')), id, `back ${i}: the focus is on the row that was opened`);
        assert.ok(await sameNodes(page, 'rows', '.wk-list .entry'), `back ${i}: the same rows`);
      }
      assert.equal(new URL(page.url()).pathname, '/', 'still the panel');
      assert.deepEqual(errors, []);
      await page.context().close();
    });

    test('the chat: scrolled up it holds while messages arrive, the pill jumps to the latest, at the bottom it follows', { timeout: 60_000 }, async () => {
      const { page, errors } = await openPanel(v);
      if (v.phone) await page.click('#mtab-chat');
      const pill = page.locator('.messages-wrap .k-follow-pill');
      const count = () => page.locator('#messages .msg').count();
      await until('the chat at the bottom', async () => (await scrollGap(page, '#messages')) < 2);
      assert.ok(await pill.isHidden());
      const n = await count();
      await mark(page, 'msgs', '#messages .msg');

      // Reading further up, the cursor in the message box.
      await page.locator('#messages').evaluate((e) => (e.scrollTop = 200));
      await pill.waitFor({ state: 'visible' });
      await page.locator('#input').focus();
      await page.keyboard.type('a draft');
      const seen = () => page.locator('#messages .msg[data-id="m-seed-5"]').evaluate((e) => e.getBoundingClientRect().top);
      const was = await seen();
      for (let i = 0; i < 3; i++) await agent('say', { text: `Streamed ${v.name} ${i}: a reply that arrives while the user reads further up.` });
      await until('the three messages', async () => (await count()) === n + 3);
      await sleep(300);
      assert.equal(await page.locator('#messages').evaluate((e) => e.scrollTop), 200, 'the chat stays where the reader is');
      assert.equal(await seen(), was, 'the message being read did not move');
      assert.ok(await sameNodes(page, 'msgs', '#messages .msg'), 'the messages are the same nodes');
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'input', 'the message box keeps the focus');
      assert.equal(await page.locator('#input').inputValue(), 'a draft');
      assert.ok(await pill.isVisible());
      assert.equal(await pill.getAttribute('data-new'), '');

      // "Jump to latest", then it follows again.
      await pill.click();
      await until('at the latest', async () => (await scrollGap(page, '#messages')) < 2);
      assert.ok(await pill.isHidden());
      await agent('say', { text: `Streamed ${v.name}: one more, read at the bottom.` });
      await until('the next message', async () => (await count()) === n + 4);
      await until('followed to the bottom', async () => (await scrollGap(page, '#messages')) < 2);
      assert.ok(await pill.isHidden());
      assert.deepEqual(errors, []);
      await page.context().close();
    });

    test('the top bar\'s chips, the canvas tabs and the frame on screen, the Terminal view: the same nodes after updates', { timeout: 90_000 }, async () => {
      resetLaunchpad();
      const { page, errors } = await openPanel(v);
      const item = (await agent('canvas_show', { title: `Report ${v.name}`, html: '<h1>Report</h1>' })).item_id;
      if (v.phone) await page.click('#mtab-canvas');
      await page.locator('#item-tabs button', { hasText: `Report ${v.name}` }).waitFor();
      await page.locator('#canvas-body iframe.frame').waitFor();
      await until('the host workers counted', async () => (await page.locator('#master .workers-n b').innerText()) === '2');
      await mark(page, 'bar', '#master .pill, #master .workers-n');
      await mark(page, 'tabs', '#item-tabs > button');
      await mark(page, 'frame', '#canvas-body iframe.frame');
      await page.locator('#master .workers-n').focus();

      // A worker finishes (the count), an approval is asked on the item (its tab gets the dot, the bar under the frame).
      hws[0].status = 'done';
      await until('the count', async () => (await page.locator('#master .workers-n b').innerText()) === '1');
      assert.ok(await sameNodes(page, 'bar', '#master .pill, #master .workers-n'), 'the status pill and the workers chip are the same nodes');
      assert.ok(await page.evaluate(() => document.activeElement?.classList.contains('workers-n')), 'the focused chip keeps the focus');
      await agent('request_approval', { title: 'Publish the report', item_id: item });
      // (Its own tab: the desktop pass's item, still waiting on the same server, has the dot too.)
      await page.locator('#item-tabs button', { hasText: `Report ${v.name}` }).locator('.pending').waitFor();
      await page.locator('#canvas-body .approval-bar').waitFor();
      assert.ok(await sameNodes(page, 'tabs', '#item-tabs > button'), 'the tabs are the same nodes');
      assert.ok(await sameNodes(page, 'frame', '#canvas-body iframe.frame'), 'the frame on screen is the same node (not reloaded)');
      // A comment being typed in the approval bar survives other events repainting the canvas.
      await page.locator('#canvas-body .approval-bar input').fill('Looks fine, but');
      await mark(page, 'approval', '#canvas-body .approval-bar, #canvas-body .item-bar');
      await agent('canvas_show', { title: `Another one ${v.name}`, html: '<h1>Other</h1>', focus: false });
      await page.locator('#item-tabs button', { hasText: `Another one ${v.name}` }).waitFor();
      assert.ok(await sameNodes(page, 'tabs', '#item-tabs > button'), 'a new tab: the others are the nodes they were');
      assert.ok(await sameNodes(page, 'frame', '#canvas-body iframe.frame'));
      assert.ok(await sameNodes(page, 'approval', '#canvas-body .approval-bar, #canvas-body .item-bar'), 'the item\'s bar and its approval bar are the same nodes');
      assert.equal(await page.locator('#canvas-body .approval-bar input').inputValue(), 'Looks fine, but', 'the comment being typed is still there');

      // The Agent console view stays mounted over a repaint of the canvas (a new item arriving): the same box.
      await page.click('#btn-more');
      await page.locator('.lp-menu [data-view="console"]').click();
      await page.locator('.term-wrap pre.term').waitFor();
      assert.equal(await page.locator('.term-wrap .k-follow-pill').count(), 1, 'its own follow-scroll box and pill');
      await until('the first poll', async () => (await page.locator('.term-wrap pre.term').innerText()).trim() !== '…');
      await mark(page, 'term', '.term-wrap pre.term');
      hws[0].status = 'working';
      await until('the count again', async () => (await page.locator('#master .workers-n b').innerText()) === '2');
      await page.evaluate(() => new Promise((r) => setTimeout(r, 1700))); // one more poll of the screen
      assert.ok(await sameNodes(page, 'term', '.term-wrap pre.term'), 'the terminal box is the same node');
      assert.deepEqual(errors, []);
      await page.context().close();
    });
  });
}

describe('web/kit/live.js in the gallery (/kit)', { skip, concurrency: false }, () => {
  test('keyed: rows are updated, moved, added and removed in place; the focus and the scroll stay', { timeout: 60_000 }, async () => {
    const ctx = await browser.newContext({ viewport: { width: 1000, height: 800 } });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${BASE}/kit`);
    const list = page.locator('[data-live="list"]');
    await list.locator('li').first().waitFor();
    const order = () => list.locator('li button').evaluateAll((els) => els.map((e) => e.getAttribute('data-job')));
    assert.deepEqual(await order(), ['tts', 'seo', 'crawl', 'batch']);
    await mark(page, 'jobs', '[data-live="list"] li');
    await mark(page, 'chips', '[data-live="list"] li .k-chip');
    await list.locator('[data-job="crawl"]').focus();
    await list.evaluate((e) => (e.scrollTop = 30));

    await page.click('[data-act="live-update"]');
    assert.equal(await list.locator('li').first().locator('.n').innerText(), '4 steps', 'updated in place');
    assert.ok(await sameNodes(page, 'jobs', '[data-live="list"] li'));
    await page.click('[data-act="live-update"]');
    assert.equal(await list.locator('li').first().locator('.k-chip').innerText(), 'done', 'sync() changed the chip');
    assert.ok(await sameNodes(page, 'chips', '[data-live="list"] li .k-chip'), 'and kept the chip nodes');
    assert.equal(await page.locator('#log').innerText(), 'Rows made so far: 4', 'no row was made again');

    await list.locator('[data-job="crawl"]').focus();
    await list.evaluate((e) => (e.scrollTop = 30));
    await page.evaluate(() => ((window as any).__focused = document.activeElement));
    await page.evaluate(() => (document.querySelector('[data-act="live-reverse"]') as HTMLElement).click());
    assert.deepEqual(await order(), ['batch', 'crawl', 'seo', 'tts'], 'moved');
    assert.ok(await sameNodes(page, 'jobs', '[data-live="list"] li'), 'the same nodes, in another order');
    assert.ok(await page.evaluate(() => document.activeElement === (window as any).__focused), 'the focused row keeps the focus through the move');
    assert.equal(await list.evaluate((e) => e.scrollTop), 30, 'the scroll position stays');

    await page.evaluate(() => (document.querySelector('[data-act="live-add"]') as HTMLElement).click());
    assert.equal((await order()).length, 5);
    assert.equal((await order())[0], 'job4', 'a new key gets a new row, first');
    assert.ok(await sameNodes(page, 'jobs', '[data-live="list"] li'));
    assert.ok(await page.evaluate(() => document.activeElement === (window as any).__focused));
    await page.evaluate(() => (document.querySelector('[data-act="live-remove"]') as HTMLElement).click());
    assert.deepEqual(await order(), ['job4', 'batch', 'crawl', 'seo'], 'the row of a key that left is removed');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('followScroll: follows at the bottom; scrolled up it holds and shows the pill; the pill jumps and follows again', { timeout: 60_000 }, async () => {
    const ctx = await browser.newContext({ viewport: { width: 1000, height: 800 } });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${BASE}/kit`);
    const box = page.locator('[data-live="log"]');
    const pill = page.locator('[data-demo="follow"] .k-follow-pill');
    await box.waitFor();
    await until('at the bottom from the start', async () => (await scrollGap(page, '[data-live="log"]')) < 2);
    assert.ok(await pill.isHidden());
    await page.click('[data-act="live-lines"]');
    assert.match(await box.innerText(), /\[17\] line of output$/);
    assert.ok((await scrollGap(page, '[data-live="log"]')) < 2, 'followed');
    assert.ok(await pill.isHidden());

    await box.evaluate((e) => (e.scrollTop = 20));
    await pill.waitFor({ state: 'visible' });
    assert.equal((await pill.innerText()).replace(/\s+/g, ' ').trim(), '↓ Jump to latest');
    assert.equal(await pill.getAttribute('data-new'), null);
    const h = await box.evaluate((e) => e.getBoundingClientRect().height);
    await page.click('[data-act="live-lines"]');
    await page.click('[data-act="live-lines"]');
    assert.equal(await box.evaluate((e) => e.scrollTop), 20, 'held');
    assert.equal(await pill.getAttribute('data-new'), '');
    assert.equal(await box.evaluate((e) => e.getBoundingClientRect().height), h, 'the pill takes no room');

    // The pill by the keyboard: it follows again, and the focus goes to the box, not to nowhere.
    await pill.focus();
    await page.keyboard.press('Enter');
    await until('at the bottom', async () => (await scrollGap(page, '[data-live="log"]')) < 2);
    assert.ok(await pill.isHidden());
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-live')), 'log');
    await page.click('[data-act="live-lines"]');
    assert.ok((await scrollGap(page, '[data-live="log"]')) < 2, 'follows again');
    // Scrolling back down by hand follows again too.
    await box.evaluate((e) => (e.scrollTop = 0));
    await pill.waitFor({ state: 'visible' });
    await box.evaluate((e) => (e.scrollTop = e.scrollHeight));
    await pill.waitFor({ state: 'hidden' });
    assert.deepEqual(errors, []);
    await ctx.close();
  });
});
