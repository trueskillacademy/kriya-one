import assert from 'node:assert/strict';
import { spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { agentPorts, freePort, killTracked, spawnTracked, tmpDir } from './harness.ts';

// The provider of each worker in the panel's Workers view (item 37, docs/HARNESSES.md), in headless Chromium against
// the real server and a fake host API (UPA_TEST_HOST_API): a Codex worker and a Claude one, a Codex host worker; what Codex can't report
// (cost, context) reads "unknown", never an error or $0.00. Screenshots (desktop and phone, light and dark) to
// $SCREENSHOT_DIR when set. Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-provbrowser-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SHOTS = process.env.SCREENSHOT_DIR ?? '';

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const hws = [
  {
    id: 'hwcx01', name: 'gpu-probe', status: 'working', harness: 'codex', harnessLabel: 'Codex', model: '', effort: 'medium', folder: '/home/u/projects/probe', extraDirs: [], allow: [],
    progress: [{ ts: ago(2), text: 'nvidia-smi read, writing the report' }], result: null, awaitingAnswer: false, question: null,
    costUsd: null, contextPct: null, tokens: { input_tokens: 46213, output_tokens: 249 }, attach: 'tmux -L kriya-host attach -t upa-hw-hwcx01', createdAt: ago(5), finishedAt: null,
  },
];
const lp = http.createServer(async (req, res) => {
  for await (const _ of req);
  const send = (s: number, b: unknown) => res.writeHead(s, { 'content-type': 'application/json' }).end(JSON.stringify(b));
  if (req.url === '/host-workers') return send(200, { host_workers: hws });
  const m = req.url!.match(/^\/host-workers\/(\w+)(\?screen=1)?$/);
  const w = m && hws.find((x) => x.id === m[1]);
  if (!w) return send(404, { error: 'no host worker' });
  send(200, { ...w, task: 'Read the GPU state and write a report.', approach: '', verification: 'the report exists', ...(m![2] ? { screen: '● Reading the GPU state.\n  ⎿ $ nvidia-smi\n  ⎿ Progress: nvidia-smi read, writing the report' } : {}) });
});

const worker = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id, name, task: `the ${name} job`, approach: '', verification: '', folder: `/agent/workspaces/${name}`, model: 'sonnet', effort: 'medium', tools: [], extraDirs: [],
  status: 'working', progress: [{ ts: ago(1), text: `${name}: halfway` }], result: null, pending: [], briefSent: true, nudges: 0, costUsd: 0.31, createdAt: ago(3), finishedAt: null, ...extra,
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
  fs.mkdirSync(path.join(HOME, 'state', 'sessions', 'w-w-cx'), { recursive: true });
  // The Codex worker's status.json, as codex.ts writes it: tokens, no context or cost.
  fs.writeFileSync(path.join(HOME, 'state', 'sessions', 'w-w-cx', 'status.json'), JSON.stringify({ harness: 'codex', model: { id: 'gpt-5.5', display_name: 'gpt-5.5' }, usage: { input_tokens: 1200, output_tokens: 34 } }));
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ workers: [worker('w-cl', 'seo-report'), worker('w-cx', 'refactor-api', { harness: 'codex', model: 'gpt-5.5', costUsd: 0 })] }));
  server = spawnTracked('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-provbtest-${PORT}`, UPA_TOOLS: 'none', UPA_TEST_HOST_API: `http://127.0.0.1:${(lp.address() as AddressInfo).port}` },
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
  await killTracked(server);
  lp.close();
  spawnSync('tmux', ['-L', `upa-provbtest-${PORT}`, 'kill-server']);
});

async function openWorkers(opts: { width: number; height: number; dark?: boolean; phone?: boolean }) {
  const ctx = await browser.newContext({ viewport: { width: opts.width, height: opts.height }, colorScheme: opts.dark ? 'dark' : 'light', ...(opts.phone ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}) });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE);
  await page.waitForSelector('#messages .msg', { state: 'attached' });
  await page.locator('#master button.chip.link').click();
  await page.waitForSelector('.list .entry[data-id="hwcx01"]');
  return Object.assign(page, { errors });
}
const shot = async (p: Page, name: string) => SHOTS && (await p.screenshot({ path: path.join(SHOTS, name) }));

describe('the provider per worker in the Workers view', { skip }, () => {
  test('list: Codex and Claude Code named on each row; Codex cost reads "unknown"', { timeout: 30_000 }, async () => {
    const page = await openWorkers({ width: 1440, height: 900 });
    const sub = async (id: string) => (await page.locator(`.list .entry[data-id="${id}"] .sub`).first().innerText()).replace(/\s+/g, ' ');
    assert.equal(await sub('w-cx'), 'Codex · gpt-5.5 · medium · cost unknown');
    assert.equal(await sub('w-cl'), 'Claude Code · sonnet · medium · $0.31');
    assert.match(await sub('hwcx01'), /Codex · default model · medium · cost unknown$/);
    assert.equal(await page.locator('.list .entry[data-id="w-cx"]').getAttribute('data-harness'), 'codex');
    assert.deepEqual(page.errors, []);
    await page.context().close();
  });

  test('details: Provider, and the unknown cost and context with the token counts', { timeout: 30_000 }, async () => {
    const page = await openWorkers({ width: 1440, height: 900 });
    await page.locator('.list .entry[data-id="w-cx"]').click();
    const d = page.locator('.detail');
    await until('the detail', async () => (await d.locator('dd.provider').count()) > 0);
    assert.equal(await d.locator('dd.provider').innerText(), 'Codex');
    assert.equal(await d.locator('dd.usage').innerText(), 'cost unknown · context unknown · 1,200 in / 34 out tokens');
    await page.locator('.list .entry[data-id="w-cl"]').click();
    await until('the Claude worker', async () => (await d.locator('h3').first().innerText()) === 'seo-report');
    assert.equal(await d.locator('dd.provider').innerText(), 'Claude Code');
    assert.equal(await d.locator('dd.usage').innerText(), '$0.31', 'a Claude worker reads as before');
    await page.locator('.list .entry[data-id="hwcx01"]').click();
    await until('the host worker detail', async () => /Read the GPU state/.test(await page.locator('.detail').innerText()));
    assert.equal(await page.locator('.detail dd.provider').innerText(), 'Codex');
    assert.equal(await page.locator('.detail dd.usage').innerText(), 'cost unknown · context unknown · 46,213 in / 249 out tokens');
    assert.deepEqual(page.errors, []);
    await page.context().close();
  });

  test('screenshots: desktop and phone, light and dark', { timeout: 60_000 }, async () => {
    for (const dark of [false, true]) {
      const mode = dark ? 'dark' : 'light';
      const desk = await openWorkers({ width: 1440, height: 900, dark });
      await desk.locator('.list .entry[data-id="w-cx"]').click();
      await until('detail', async () => (await desk.locator('.detail dd.provider').count()) > 0);
      await shot(desk, `panel-codex-worker-desktop-${mode}.png`);
      await desk.locator('.list .entry[data-id="hwcx01"]').click();
      await until('host detail', async () => /Read the GPU state/.test(await desk.locator('.detail').innerText()));
      await shot(desk, `panel-codex-host-worker-desktop-${mode}.png`);
      await desk.context().close();
      const phone = await openWorkers({ width: 390, height: 844, dark, phone: true });
      await shot(phone, `panel-workers-phone-${mode}.png`);
      const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(overflow <= 1, `no sideways scroll on a phone (${overflow}px)`);
      await phone.context().close();
    }
  });
});
