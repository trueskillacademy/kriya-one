import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { agentPorts, freePort } from './harness.ts';

// Host workers in the panel's Workers view, in headless Chromium against the real server and a fake host API
// (UPA_TEST_HOST_API): mixed with the agent's own workers, the "on this machine" badge, the top bar's count, the message
// box, Stop with its confirm, the screen tail refreshed while open, the attach command, a pending approval card. Screenshots (desktop and phone, light and dark) to $SCREENSHOT_DIR when set.
// Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-hwbrowser-'));
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SHOTS = process.env.SCREENSHOT_DIR ?? '';

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const hws: any[] = [
  {
    id: 'hwtts01', name: 'tts-service', status: 'working', model: 'opus', effort: 'high', folder: '/home/u/projects/tts', extraDirs: [], allow: ['restart-controlpanel'],
    progress: [{ ts: ago(6), text: 'model downloaded (3.2 GB)' }, { ts: ago(2), text: 'service unit written, starting it on :8172' }], result: null, awaitingAnswer: false, question: null,
    costUsd: 1.84, contextPct: 31, attach: 'tmux -L upa-host attach -t upa-hw-hwtts01', createdAt: ago(9), finishedAt: null,
  },
  {
    id: 'hwbench2', name: 'gpu-bench', status: 'done', model: 'sonnet', effort: 'medium', folder: '/home/u/projects/bench', extraDirs: [], allow: [],
    progress: [{ ts: ago(50), text: 'ran 3 benchmarks' }], result: { status: 'done', summary: 'Throughput **412 tok/s** on the GPU. HF_TOKEN=hf_hwResultLeak0123456789', verification: 'ran each benchmark twice with sk-ant-api03-hwResultLeak0123456789', outputs: ['/home/u/projects/bench/report.md'] },
    awaitingAnswer: false, question: null, costUsd: 0.62, contextPct: 18, attach: 'tmux -L upa-host attach -t upa-hw-hwbench2', createdAt: ago(60), finishedAt: ago(41),
  },
];
let down = false;
let screens = 0;
const lpCalls: { method: string; url: string; body: any }[] = [];
const lp = http.createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
  if (down) return void req.socket.destroy();
  const send = (s: number, b: unknown) => res.writeHead(s, { 'content-type': 'application/json' }).end(JSON.stringify(b));
  lpCalls.push({ method: req.method!, url: req.url!, body });
  if (req.url === '/host-workers') return send(200, { host_workers: hws });
  const m = req.url!.match(/^\/host-workers\/(\w+)(?:\/(message|stop))?(\?screen=1)?$/);
  const w = m && hws.find((x) => x.id === m[1]);
  if (!w) return send(404, { error: 'no host worker' });
  if (m[2] === 'message') return send(200, { ok: true, queued: 1 });
  if (m[2] === 'stop') return ((w.status = 'stopped'), send(200, { ok: true, status: 'stopped' }));
  const screen = m[3] ? { screen: `● Bash(systemctl --user start tts)\n  ⎿ started tts.service on :8172\n\n✻ Checking the health endpoint… (refresh ${++screens})\n\n❯ ` } : {};
  send(200, { ...w, task: 'Set up the new TTS model as a service on this machine.', approach: 'Use the existing service template.', verification: 'curl /health returns ok', ...screen });
});

const worker = (id: string, name: string, status: string, min: number, extra: Record<string, unknown> = {}) => ({
  id, name, task: `the ${name} job`, approach: '', verification: '', folder: `/agent/master/drafts/${name}`, model: 'sonnet', effort: 'medium', tools: ['file-downloader'], extraDirs: [],
  status, progress: [{ ts: ago(min - 1), text: `${name}: halfway` }], result: null, pending: [], briefSent: true, nudges: 0, costUsd: 0.31, createdAt: ago(min), finishedAt: null, ...extra,
});

let server: ChildProcess;
let browser: Browser;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 10_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}`);
}

before(async () => {
  if (skip) return;
  await new Promise<void>((r) => lp.listen(0, '127.0.0.1', r));
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  const spec = { name: 'vllm-upgrade', task: 'Upgrade vLLM', approach: '', verification: '', folder: '/home/u/projects/vllm', extra_dirs: [], model: 'opus', effort: 'high', allow: ['sudo'] };
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({
    workers: [worker('w-seo', 'seo-report', 'done', 30, { result: { status: 'done', summary: 'The report is ready.', verification: 'checked', outputs: [] } }), worker('w-batch', 'batch-publish', 'working', 4)],
    approvals: [{ id: 'a-vllm', title: 'Run host worker "vllm-upgrade" on this machine', details: 'Runs Claude Code directly on the host as your user.\nFolder: /home/u/projects/vllm\nModel: opus · effort high\nALSO ALLOWED: use sudo\n\nTask: Upgrade vLLM', itemId: null, version: null, status: 'pending', comment: null, createdAt: ago(1), decidedAt: null, hostWorker: spec }],
  }));
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-hwbtest-${PORT}`, UPA_TOOLS: 'none', UPA_TEST_HOST_API: `http://127.0.0.1:${(lp.address() as AddressInfo).port}` },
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
  spawnSync('tmux', ['-L', `upa-hwbtest-${PORT}`, 'kill-server']);
  fs.rmSync(HOME, { recursive: true, force: true });
});

async function openWorkers(opts: { width: number; height: number; dark?: boolean; phone?: boolean }) {
  const ctx = await browser.newContext({ viewport: { width: opts.width, height: opts.height }, colorScheme: opts.dark ? 'dark' : 'light', ...(opts.phone ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}) });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.goto(BASE);
  await page.waitForSelector('#messages .msg', { state: 'attached' });
  await page.locator('#master button.chip.link').click();
  await page.waitForSelector('.list .entry');
  return page;
}
const shot = async (p: Page, name: string, full = false) => SHOTS && (await p.screenshot({ path: path.join(SHOTS, name), fullPage: full }));

describe('host workers in the Workers view', { skip }, () => {
  let page: Page;

  test('mixed list: own workers and host workers with the badge, the pending approval first; counted in the top bar', { timeout: 30_000 }, async () => {
    page = await openWorkers({ width: 1440, height: 900 });
    const chip = page.locator('#master button.chip.link');
    // 1 own worker working + 1 host worker working: the compact bar (the default, item 71) shows one number for both.
    assert.equal((await chip.innerText()).trim(), '2');
    assert.match((await chip.getAttribute('title')) ?? '', /1 in this agent, 1 on the host/);
    const ids = await page.locator('.list .entry').evaluateAll((els) => els.map((e) => e.getAttribute('data-id')));
    assert.deepEqual(ids, ['a-vllm', 'w-batch', 'hwtts01', 'w-seo', 'hwbench2']);
    assert.equal(await page.locator('.list .entry.host').count(), 3);
    assert.equal(await page.locator('.list .entry[data-id="hwtts01"] .host-badge').innerText(), 'on this machine');
    assert.equal(await page.locator('.list .entry[data-id="w-batch"] .host-badge').count(), 0);
    assert.match(await page.locator('.list .entry[data-id="a-vllm"]').innerText(), /waiting for your approval/);
    assert.equal(await page.locator('#view-chip .badge').innerText(), '2');
    // The ⋯ menu's Workers count says which are on the host.
    await page.locator('#btn-more').click();
    const item = page.locator('[data-view="workers"]');
    assert.equal(await item.locator('.badge').innerText(), '2');
    assert.equal(await item.locator('.lp-tag').innerText(), '1 host');
    await shot(page, 'menu-workers-count.png');
    await page.keyboard.press('Escape');
  });

  test('a host worker: details, attach with copy, the screen tail refreshed while open, a message', { timeout: 30_000 }, async () => {
    await page.locator('.list .entry[data-id="hwtts01"]').click();
    const detail = page.locator('.detail');
    await until('the full view (the brief)', async () => /Set up the new TTS model/.test(await detail.innerText()));
    assert.equal(await detail.locator('h3').first().innerText(), 'tts-service');
    assert.equal(await detail.locator('.section .host-badge').first().innerText(), 'on this machine');
    assert.equal(await detail.locator('dd.attach-cmd code').innerText(), 'tmux -L upa-host attach -t upa-hw-hwtts01');
    assert.equal(await detail.locator('dd.attach-cmd button.copy').count(), 1);
    assert.match(await detail.innerText(), /restart-controlpanel/);
    const term = detail.locator('pre.term');
    await until('the screen', async () => /refresh \d+/.test(await term.innerText()));
    const n = Number((await term.innerText()).match(/refresh (\d+)/)![1]);
    await until('the screen refreshed', async () => Number((await term.innerText()).match(/refresh (\d+)/)?.[1]) > n, 6000);
    await shot(page, 'host-worker-desktop-light.png');

    lpCalls.length = 0;
    await detail.locator('form.msg-form input').fill('Use port 8172, please');
    await detail.locator('form.msg-form button').click();
    const sent = await until('the message at the host API', () => lpCalls.find((c) => c.url === '/host-workers/hwtts01/message'));
    assert.deepEqual(sent.body, { text: 'Use port 8172, please', from: 'user' });
    await until('the box cleared', async () => (await detail.locator('form.msg-form input').inputValue()) === '');
  });

  test('Stop asks first: cancel keeps it running, OK stops it', { timeout: 30_000 }, async () => {
    // The kit's confirm (web/kit/kit.js).
    const dlg = page.locator('dialog.k-dialog[open]');
    lpCalls.length = 0;
    await page.locator('.detail button.danger').click();
    await dlg.waitFor();
    assert.equal(await dlg.locator('h2').innerText(), 'Stop tts-service on this machine?');
    await dlg.locator('button', { hasText: 'Cancel' }).click();
    await sleep(300);
    assert.ok(!lpCalls.some((c) => c.url.endsWith('/stop')));
    await page.locator('.detail button.danger').click();
    await dlg.locator('button', { hasText: 'Stop' }).click();
    await until('the stop at the host API', () => lpCalls.find((c) => c.method === 'POST' && c.url === '/host-workers/hwtts01/stop'));
    await until('shown stopped', async () => (await page.locator('.list .entry[data-id="hwtts01"] .status-chip').innerText()) === 'stopped');
    await until('no Stop button any more', async () => (await page.locator('.detail button.danger').count()) === 0);
    hws[0].status = 'working'; // for the screenshots below
  });

  test('the pending approval as a card, with Approve / Request changes', { timeout: 30_000 }, async () => {
    await page.locator('.list .entry[data-id="a-vllm"]').click();
    const detail = page.locator('.detail');
    assert.match(await detail.innerText(), /waiting for your approval/);
    assert.match(await detail.innerText(), /ALSO ALLOWED: use sudo/);
    assert.equal(await detail.locator('button.primary').innerText(), 'Approve');
    assert.equal(await detail.locator('button', { hasText: 'Request changes' }).count(), 1);
    await page.close();
  });

  test('screenshots: desktop and phone, light and dark', { timeout: 60_000 }, async () => {
    for (const dark of [false, true]) {
      const d = await openWorkers({ width: 1440, height: 900, dark });
      await d.locator('.list .entry[data-id="hwtts01"]').click();
      await until('the screen', async () => /refresh/.test(await d.locator('pre.term').innerText()));
      if (dark) await shot(d, 'host-worker-desktop-dark.png');
      await d.locator('.list .entry[data-id="hwbench2"]').click();
      await until('the result', async () => /412 tok\/s/.test(await d.locator('.detail').innerText()));
      // 0.4.15-dev.3: a finished host worker has no Stop, and its Result is redacted (list and full view).
      await sleep(2500);
      assert.ok(!(await d.locator('.detail').innerText()).includes('hwResultLeak'), 'the Result shows a secret');
      assert.equal(await d.locator('.detail .wk-head button', { hasText: 'Stop' }).count(), 0, 'a done host worker has no Stop');
      await shot(d, `host-worker-done-desktop-${dark ? 'dark' : 'light'}.png`);
      await d.context().close();
      const p = await openWorkers({ width: 390, height: 844, dark, phone: true });
      await shot(p, `workers-phone-${dark ? 'dark' : 'light'}.png`);
      await p.locator('.list .entry[data-id="hwtts01"]').click();
      await until('the screen', async () => /refresh/.test(await p.locator('pre.term').innerText()));
      await p.locator('.detail').scrollIntoViewIfNeeded();
      await shot(p, `host-worker-phone-${dark ? 'dark' : 'light'}.png`, true);
      await p.context().close();
    }
  });
});
