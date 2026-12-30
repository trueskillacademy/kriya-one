import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';

// NAT-WSTRIP1: worker strip above the composer in headless Chromium against the real panel server + fake host API.
// Tests desktop (1440×900) and phone (390×844), light + dark themes, hover/keyboard/tap popovers, "+N" overflow,
// click-to-open in Workers, keyed() in-place patching without DOM node replacement, composer auto-grow with no
// scrollbar at rest, and clean console (0 page/console errors).

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-wstrip-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-wstrip-${PORT}`;
const TOKEN = 'wstrip-agent-token';

const ago = (sec: number) => new Date(Date.now() - sec * 1000).toISOString();

const mkWorker = (id: string, name: string, status: string, secAgo: number, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  task: `Run ${name}`,
  approach: '',
  verification: '',
  folder: `/agent/master/drafts/${name}`,
  harness: 'claude',
  model: 'opus',
  effort: 'high',
  tools: [],
  extraDirs: [],
  status,
  progress: [{ ts: ago(Math.max(5, secAgo - 20)), text: `${name}: step in progress` }],
  result: null,
  pending: [],
  briefSent: true,
  nudges: 0,
  costUsd: 0.25,
  createdAt: ago(secAgo),
  finishedAt: null,
  ...extra,
});

const mkHostWorker = (id: string, name: string, status: string, secAgo: number, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  status,
  harness: 'claude',
  model: 'opus',
  effort: 'high',
  machine: 'desk-node',
  machineLabel: 'Desk Box',
  folder: `/home/u/projects/${name}`,
  extraDirs: [],
  allow: [],
  taskLine: `Run ${name}`,
  progress: [{ ts: ago(Math.max(5, secAgo - 15)), text: `${name}: building bundle` }],
  result: null,
  awaitingAnswer: false,
  question: null,
  costUsd: 1.1,
  contextPct: 18,
  attach: `tmux -L upa-host attach -t upa-hw-${id}`,
  createdAt: ago(secAgo),
  finishedAt: null,
  ...extra,
});

let hws = [
  mkHostWorker('hw-asks', 'linux-pkg-check', 'working', 420, {
    harness: 'claude',
    model: 'Opus 4.6',
    machine: 'build-linux',
    machineLabel: 'Build Linux',
    awaitingAnswer: true,
    question: 'OK to run the package verification check?',
  }),
  mkHostWorker('hw-stalled', 'cuda-bench', 'stalled', 900, {
    harness: 'codex',
    model: 'GPT-5.3',
    machine: 'gpu-box',
    machineLabel: 'GPU Box',
    progress: [{ ts: ago(720), text: 'No output for 12m during compile' }],
  }),
  mkHostWorker('hw-mac', 'mac-bundle-check', 'working', 360, {
    harness: 'claude',
    model: 'Opus 4.6',
    machine: 'dev-mac',
    machineLabel: 'Dev MacBook',
    progress: [{ ts: ago(18), text: 'Checking signed app bundle' }],
  }),
  mkHostWorker('hw-failed', 'sign-dryrun', 'failed', 240, {
    harness: 'claude',
    model: 'Sonnet',
    machine: 'dev-mac',
    machineLabel: 'Dev MacBook',
    finishedAt: ago(180),
    result: { status: 'failed', summary: 'Signing credentials expired' },
  }),
];

const lp = http.createServer(async (req, res) => {
  for await (const _ of req) { /* drain */ }
  const send = (s: number, b: unknown) => res.writeHead(s, { 'content-type': 'application/json' }).end(JSON.stringify(b));
  if (req.url === '/host-workers') return send(200, { host_workers: hws });
  const m = req.url!.match(/^\/host-workers\/([\w-]+)(\?screen=1)?$/);
  const w = m && hws.find((x) => x.id === m[1]);
  if (!w) return send(404, { error: 'no host worker' });
  send(200, { ...w, task: `Host task ${w.name}`, approach: '', verification: '', ...(m[2] ? { screen: 'host worker output\n' } : {}) });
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

before(async () => {
  if (skip) return;
  await new Promise<void>((r) => lp.listen(0, '127.0.0.1', r));
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(
    path.join(HOME, 'state', 'state.json'),
    JSON.stringify({
      sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } },
      workers: [
        mkWorker('w-agy', 'ui-worker', 'working', 260, {
          harness: 'agy',
          model: 'Neon High',
          progress: [{ ts: ago(5), text: 'Building worker strip and popover' }],
        }),
        mkWorker('w-local', 'invoice-ocr', 'working', 320, {
          harness: 'local',
          harnessLabel: 'Local · Qwen3-32B',
          model: 'Qwen3-32B',
          progress: [{ ts: ago(9), text: 'Parsed 184 / 240 receipts' }],
        }),
        mkWorker('w-done', 'daily-scout', 'done', 200, {
          harness: 'agy',
          model: 'Flash',
          finishedAt: ago(120),
          result: { status: 'done', summary: 'Digest ready: 4 release items' },
        }),
        mkWorker('w-extra1', 'docs-changelog', 'working', 180, {
          harness: 'agy',
          model: 'Neon',
          progress: [{ ts: ago(30), text: 'Drafting release notes' }],
        }),
        mkWorker('w-extra2', 'lint-sweep', 'working', 150, {
          harness: 'codex',
          model: 'GPT-5.3',
          progress: [{ ts: ago(45), text: 'Checking 14 web/app modules' }],
        }),
      ],
    }),
  );
  fs.writeFileSync(
    path.join(HOME, 'state', 'chat.jsonl'),
    [
      JSON.stringify({ id: 'm1', ts: ago(300), role: 'user', text: 'Run all release checks in parallel.' }),
      JSON.stringify({ id: 'm2', ts: ago(290), role: 'assistant', text: 'Started the workers. You can inspect them right above the composer.' }),
    ].join('\n') + '\n',
  );

  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: {
      ...process.env,
      UPA_HOME: HOME,
      UPA_PORT: String(PORT),
      UPA_CANVAS_PORT: String(PORT + 1),
      UPA_NO_AGENTS: '1',
      UPA_PASSWORD: '',
      UPA_TMUX_SOCKET: SOCKET,
      UPA_TOOLS: 'none',
      UPA_TTS_URL: 'http://127.0.0.1:1',
      UPA_TEST_HOST_API: `http://127.0.0.1:${(lp.address() as AddressInfo).port}`,
    },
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

/** PANEL_SHOTS=<folder>: pictures, light and dark. */
async function shot(page: Page, name: string) {
  if (!process.env.PANEL_SHOTS) return;
  for (const mode of ['light', 'dark']) {
    await page.evaluate((m) => (document.documentElement.dataset.theme = m), mode);
    await sleep(250);
    await page.screenshot({ path: path.join(process.env.PANEL_SHOTS, `${name}-${mode}.png`) });
  }
}

async function openPanel(viewport: { width: number; height: number }, mobile = false) {
  const ctx = await browser.newContext({ viewport, ...(mobile ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}) });
  const page = await ctx.newPage();
  const errs: string[] = [];
  // Block external font requests in offline test environments.
  await page.route(/^https:\/\/fonts\./, (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  page.on('pageerror', (e) => errs.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('Failed to load resource: the server responded with a status of 404')) {
      errs.push(`console.error: ${m.text()}`);
    }
  });
  page.on('response', (r) => {
    if (r.status() >= 400 && !r.url().includes('/api/one/')) errs.push(`http ${r.status()}: ${r.url()}`);
  });
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('body:not(.booting)');
  await until('worker strip populated', () => page.locator('#worker-strip:not([hidden]) .ws-item').count().then((n) => n >= 4));
  return { ctx, page, errs };
}

describe('NAT-WSTRIP1 browser', { skip }, () => {
  test('desktop: renders above composer with logos, badges, +N overflow, hover/keyboard popover, click opens worker, composer no scrollbar, keyed stability', async () => {
    const { ctx, page, errs } = await openPanel({ width: 1440, height: 900 });
    try {
      // Positioned directly above composer inside #chat-pane
      const order = await page.evaluate(() => {
        const strip = document.getElementById('worker-strip')!.getBoundingClientRect();
        const comp = document.getElementById('composer')!.getBoundingClientRect();
        return { stripBottom: Math.round(strip.bottom), compTop: Math.round(comp.top), stripHeight: Math.round(strip.height) };
      });
      assert.ok(order.stripHeight >= 40 && order.stripHeight <= 56, `strip height ${order.stripHeight}`);
      assert.ok(Math.abs(order.stripBottom - order.compTop) <= 2, `strip sits directly above composer: ${JSON.stringify(order)}`);

      // Priority order: asks first, then stalled, then working...
      const firstStates = await page.locator('#ws-list .ws-item').evaluateAll((els) =>
        els.map((el) => ({ id: (el as HTMLElement).dataset.workerId, state: (el as HTMLElement).dataset.state, engine: (el as HTMLElement).dataset.engine })),
      );
      assert.equal(firstStates[0]?.id, 'hw-asks');
      assert.equal(firstStates[0]?.state, 'asks');
      assert.equal(firstStates[1]?.id, 'hw-stalled');
      assert.equal(firstStates[1]?.state, 'stalled');
      assert.equal(firstStates[1]?.engine, 'codex');

      // Host worker has visible top-left machine badge; sandbox worker does not
      const hostDotVisible = await page.locator('.ws-item[data-worker-id="hw-asks"] .ws-host-dot').isVisible();
      const localDotVisible = await page.locator('.ws-item[data-worker-id="w-agy"] .ws-host-dot').isVisible();
      assert.equal(hostDotVisible, true, 'host worker shows machine badge');
      assert.equal(localDotVisible, false, 'sandbox worker hides machine badge');

      // "+N" overflow pill shows because 9 workers > capacity
      await page.waitForSelector('#ws-more:not([hidden])');
      const moreText = await page.locator('#ws-more').textContent();
      assert.match(moreText ?? '', /^\+\d+$/);

      // Hover opens popover with name, engine, machine, state, elapsed, last progress, summary
      const asksTile = page.locator('.ws-item[data-worker-id="hw-asks"]');
      await asksTile.hover();
      await until('popover open', () => page.evaluate(() => document.getElementById('worker-popover')?.matches(':popover-open') ?? false));
      const popText = await page.locator('#worker-popover').innerText();
      assert.match(popText, /linux-pkg-check/);
      assert.match(popText, /Claude.*Opus 4\.6/);
      assert.match(popText, /on Build Linux/);
      assert.match(popText, /asks a question/);
      assert.match(popText, /OK to run the package verification check\?/);
      assert.match(popText, /Running .* · Last progress /);

      // Escape closes popover
      await page.keyboard.press('Escape');
      const closedAfterEsc = await page.evaluate(() => !document.getElementById('worker-popover')?.matches(':popover-open'));
      assert.equal(closedAfterEsc, true);

      // Keyboard navigation with ArrowRight moves focus and opens popover
      await asksTile.focus();
      await page.keyboard.press('ArrowRight');
      const focusedId = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset?.workerId);
      assert.equal(focusedId, 'hw-stalled');

      // "+N" overflow popover opens and clicking a row opens that worker in Workers view
      await page.locator('#ws-more').click();
      await until('overflow popover open', () => page.evaluate(() => document.getElementById('worker-overflow-popover')?.matches(':popover-open') ?? false));
      const ovCount = await page.locator('#ws-ov-list .ws-ov-row').count();
      assert.ok(ovCount >= 2, `expected overflow rows, got ${ovCount}`);
      await page.locator('#ws-ov-list .ws-ov-row').first().click();
      await until('the preview of that row', () => page.locator('#worker-popover:popover-open').count());
      assert.equal(await page.locator('#view-chip:not([hidden])').count(), 0, 'nothing opened yet');
      await page.locator('#ws-pop-open').click();
      await until('workers view opened', () => page.locator('#view-chip:not([hidden])').textContent().then((t) => !!t && t.includes('Workers')));

      // Its button opens that specific worker and marks .is-selected
      await asksTile.click();
      await page.locator('#ws-pop-open').click();
      await until('selected ring on hw-asks', () => asksTile.evaluate((el) => el.classList.contains('is-selected')));

      // Keyed in-place stability: tag DOM node before a live host-worker progress update and verify same node survives
      await page.evaluate(() => {
        const btn = document.querySelector('.ws-item[data-worker-id="hw-mac"]') as any;
        if (btn) btn.__keepTag = 'same-node';
      });
      hws = hws.map((w) => (w.id === 'hw-mac' ? { ...w, progress: [...w.progress, { ts: ago(1), text: 'Verified code signature' }] } : w));
      await until('aria-label reflects updated progress', () =>
        page.locator('.ws-item[data-worker-id="hw-mac"]').getAttribute('aria-label').then((a) => !!a && a.includes('Verified code signature')),
      );
      const stillSame = await page.evaluate(() => (document.querySelector('.ws-item[data-worker-id="hw-mac"]') as any)?.__keepTag === 'same-node');
      assert.equal(stillSame, true, 'tile button stayed the exact same DOM node after live progress update');

      // Composer auto-grow with no scrollbar at rest or for short text, scrollable only above 8 lines
      const compRest = await page.evaluate(() => {
        const ta = document.getElementById('input') as HTMLTextAreaElement;
        const cs = getComputedStyle(ta);
        return { overflowY: cs.overflowY, scrollable: ta.classList.contains('is-scrollable'), h: Math.round(ta.getBoundingClientRect().height) };
      });
      assert.equal(compRest.overflowY, 'hidden', 'composer has overflow-y: hidden at rest');
      assert.equal(compRest.scrollable, false);

      await page.locator('#input').fill('Line 1\nLine 2\nLine 3');
      const compShort = await page.evaluate(() => {
        const ta = document.getElementById('input') as HTMLTextAreaElement;
        return { scrollable: ta.classList.contains('is-scrollable'), h: Math.round(ta.getBoundingClientRect().height) };
      });
      assert.equal(compShort.scrollable, false, '3 lines do not trigger scrollbar');
      assert.ok(compShort.h > compRest.h + 20, `composer grew from ${compRest.h} to ${compShort.h}`);

      await page.locator('#input').fill(Array.from({ length: 12 }, (_, i) => `Line ${i + 1}`).join('\n'));
      const compLong = await page.evaluate(() => {
        const ta = document.getElementById('input') as HTMLTextAreaElement;
        return { scrollable: ta.classList.contains('is-scrollable'), overflowY: getComputedStyle(ta).overflowY };
      });
      assert.equal(compLong.scrollable, true, '12 lines enable scrolling');
      assert.equal(compLong.overflowY, 'auto');

      assert.deepEqual(errs, [], `expected clean console, got: ${errs.join('\n')}`);
    } finally {
      await ctx.close();
    }
  });

  test('WORKERPEEK1 desktop: a click shows the preview, the chat stays; second click, Esc and a click outside close it; keyboard; live', async () => {
    const { ctx, page, errs } = await openPanel({ width: 1440, height: 900 });
    const pop = page.locator('#worker-popover:popover-open');
    const gone = (why: string) => until(why, async () => (await pop.count()) === 0);
    const away = () => page.mouse.move(700, 200);
    try {
      const tile = page.locator('.ws-item[data-worker-id="hw-mac"]');
      const before = await page.evaluate(() => document.getElementById('messages')!.scrollTop);
      await page.locator('#input').fill('half a sentence');
      await tile.click();
      await away();
      await sleep(400);
      assert.equal(await pop.count(), 1, 'it stays when the pointer leaves');
      assert.equal(await page.locator('#view-chip:not([hidden])').count(), 0, 'the click opened nothing else');
      const text = await pop.innerText();
      assert.match(text, /mac-bundle-check[\s\S]*working[\s\S]*on Dev MacBook/);
      assert.match(text, /Run mac-bundle-check/, 'what it was asked');
      assert.equal(await pop.locator('#ws-pop-question').isVisible(), false, 'no question, no box');
      assert.equal(await tile.getAttribute('aria-expanded'), 'true');
      // Another worker under the pointer on the way does not take its place.
      await page.locator('.ws-item[data-worker-id="hw-asks"]').hover();
      await sleep(250);
      assert.match(await pop.innerText(), /mac-bundle-check/);
      // Live.
      hws = hws.map((w) => (w.id === 'hw-mac' ? { ...w, progress: [...w.progress, { ts: ago(1), text: 'Notarised the bundle' }] } : w));
      await until('the news', async () => (await pop.innerText()).includes('Notarised the bundle'));
      await shot(page, 'classic-desktop-preview');
      await tile.click();
      await gone('second click');
      await away();
      await tile.click();
      await page.keyboard.press('Escape');
      await gone('Esc');
      await away();
      await tile.click();
      await page.locator('#messages').click({ position: { x: 20, y: 20 } });
      await gone('click outside');
      assert.equal(await page.locator('#input').inputValue(), 'half a sentence');
      assert.equal(await page.evaluate(() => document.getElementById('messages')!.scrollTop), before);

      // Keyboard: Enter opens it and stands on its button; Esc goes back to the worker; Enter on the button opens the details.
      await tile.focus();
      await page.keyboard.press('Enter');
      await pop.waitFor();
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'ws-pop-open');
      assert.equal(await page.evaluate(() => document.getElementById(document.getElementById('worker-popover')!.getAttribute('aria-labelledby')!)?.textContent), 'mac-bundle-check');
      await page.keyboard.press('Escape');
      await gone('Esc from inside');
      assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.workerId), 'hw-mac');
      await page.keyboard.press('Enter');
      await pop.waitFor();
      await page.keyboard.press('Enter');
      await until('the details', () => tile.evaluate((el) => el.classList.contains('is-selected')));
      await gone('it opened');

      // A waiting question has its own box.
      await page.locator('.ws-item[data-worker-id="hw-asks"]').click();
      assert.match(await pop.locator('#ws-pop-question').innerText(), /OK to run the package verification check\?/);
      await shot(page, 'classic-desktop-preview-question');
      assert.deepEqual(errs, []);
    } finally {
      await ctx.close();
    }
  });

  test('WORKERPEEK1 phone (390×844): a tap shows a sheet at the bottom with 44 px targets; outside closes it, its button opens the worker', async () => {
    const { ctx, page, errs } = await openPanel({ width: 390, height: 844 }, true);
    try {
      assert.equal(await page.locator('#ws-all .lbl').isVisible(), false, 'Workers label hides on phone width');
      const tile = page.locator('.ws-item[data-worker-id="hw-asks"]');
      const pop = page.locator('#worker-popover:popover-open');
      await tile.tap();
      await pop.waitFor();
      await sleep(300);
      const b = (await pop.boundingBox())!;
      assert.ok(b.x <= 1 && b.width >= 388 && Math.abs(b.y + b.height - 844) <= 1, JSON.stringify(b));
      for (const id of ['#ws-pop-open', '#ws-pop-close']) {
        const t = (await page.locator(id).boundingBox())!;
        assert.ok(t.width >= 44 && t.height >= 44, `${id} ${JSON.stringify(t)}`);
      }
      assert.equal(await page.evaluate(() => document.body.dataset.mtab ?? 'chat'), 'chat');
      await shot(page, 'classic-phone-preview');
      // Right on a button of the page: the tap closes the sheet and presses nothing.
      const under = (await page.locator('#btn-clear').boundingBox())!;
      await page.touchscreen.tap(under.x + under.width / 2, under.y + under.height / 2);
      await until('a tap outside closes it', async () => (await pop.count()) === 0);
      await sleep(300);
      assert.equal(await page.locator('dialog[open]').count(), 0, 'nothing below was pressed');
      await tile.tap();
      await pop.waitFor();
      await page.locator('#ws-pop-open').tap();
      await until('canvas tab revealed', () => page.evaluate(() => document.body.dataset.mtab === 'canvas'));
      assert.deepEqual(errs, [], `expected clean console on phone, got: ${errs.join('\n')}`);
    } finally {
      await ctx.close();
    }
  });
});
