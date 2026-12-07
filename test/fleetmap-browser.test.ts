import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { agentPorts, freePort } from './harness.ts';

// FG1: the Fleet map (⋯ → Workers → Fleet map, web/app/fleetmap.js) in headless Chromium against the real server, a
// fake host API (UPA_TEST_HOST_API: the host workers, polled every 5 s, so a change arrives as a live 'host-workers'
// event) and a routed GET /api/one/fleet with 1, 4, 8 and 14 fake machines. The button opens the map; the cards and
// groups follow the frozen design's rule; a card's popover lists its workers with their task line; Open worker opens
// that worker's detail; Back returns to the list; live changes patch the cards in place; reduced motion stops the dots.
// Screenshots (light, dark, phone; 1/4/8/14 machines) to $FLEETMAP_SHOTS when set. Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-fleetmap-'));
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SHOTS = process.env.FLEETMAP_SHOTS ?? '';

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const mach = (id: string, o: Record<string, unknown> = {}) => ({ id, name: id, os: 'linux', arch: 'arm64', hw: 'GB10', online: true, lastSeen: ago(0), hostVersion: '0.4.14', serves: [], ...o });
const MACHINES: Record<string, ReturnType<typeof mach>> = Object.fromEntries([
  mach('spark-master', { hostVersion: '0.4.11' }),
  mach('spark-c', { hostVersion: '0.4.11', serves: [{ name: 'Qwen4-35B-A3B', kind: 'LLM', engine: 'local', for: 'local workers', endpoint: ':8310' }] }),
  mach('spark-b', { hostVersion: '0.4.11', serves: [{ name: 'parakeet', kind: 'speech', for: 'voice', endpoint: ':8171' }, { name: 'bge-m3', kind: 'embed', for: 'search', endpoint: ':8180' }] }),
  mach('desk', { arch: 'amd64', hw: null, hostVersion: '0.4.12' }),
  mach('mac-laptop', { name: 'Abhi Mac Laptop', os: 'mac', hw: null, online: false, lastSeen: ago(400), hostVersion: '0.4.11' }),
  mach('gpu-01', { arch: 'amd64', hw: 'RTX 6000' }),
  mach('build-01', { arch: 'amd64', hw: null }),
  mach('studio-mini', { os: 'mac', hw: null, hostVersion: '0.4.13' }),
  mach('lab-01'), mach('lab-02'), mach('lab-03', { hostVersion: '0.4.13' }), mach('lab-04'), mach('nas-01', { arch: 'amd64', hw: null, hostVersion: '0.4.12' }),
  mach('pi-kiosk', { online: false, lastSeen: ago(1500), hostVersion: '0.4.10' }),
].map((m) => [m.id, m]));
const SCEN: Record<number, string[]> = {
  1: ['spark-master'],
  4: ['spark-master', 'spark-c', 'spark-b', 'desk'],
  8: ['spark-master', 'gpu-01', 'build-01', 'studio-mini', 'spark-c', 'spark-b', 'desk', 'mac-laptop'],
  14: ['spark-master', 'gpu-01', 'build-01', 'studio-mini', 'lab-01', 'spark-c', 'spark-b', 'desk', 'lab-02', 'lab-03', 'lab-04', 'nas-01', 'mac-laptop', 'pi-kiosk'],
};
const NODES: Record<number, number> = { 1: 1, 4: 4, 8: 8, 14: 9 };
let scen = 4;
const fleetJson = () => ({ master: { instance: 'professional', version: '0.4.15-dev.2', runsOn: 'spark-master', runsOnName: 'spark-master' }, latestHost: '0.4.14', machines: SCEN[scen]!.map((id) => MACHINES[id]) });

const hw = (id: string, machine: string, harness: string, model: string, min: number, task: string, o: Record<string, unknown> = {}) => ({
  id, name: id, status: 'working', machine, machineLabel: machine, harness, kind: harness === 'task' ? 'task' : 'claude', model, effort: 'medium', folder: `/home/u/kriya-jobs/${id}`, extraDirs: [], allow: [],
  taskLine: task, progress: [{ ts: ago(1), text: `${id}: halfway` }], result: null, awaitingAnswer: false, question: null, costUsd: 0.4, contextPct: 20, attach: `tmux attach -t ${id}`, createdAt: ago(min), finishedAt: null, ...o,
});
const HOST_ALL = [
  hw('0415-gortex-fixes', 'spark-master', 'claude', 'opus', 78, 'Kriya 0.4.15: gortex fixes'),
  hw('0415-host-timeline', 'spark-master', 'claude', 'opus', 65, 'Kriya 0.4.15: host timeline view'),
  hw('tsv-agy-engine', 'master', 'claude', 'opus', 47, 'tsv: add the Antigravity engine'),
  hw('api-tests-sweep', 'gpu-01', 'codex', 'gpt-5.5-codex', 33, 'Sweep flaky API tests'),
  hw('docs-linkcheck', 'gpu-01', 'codex', 'gpt-5.5-codex', 12, 'Fix broken links in the docs'),
  hw('amd64-release', 'build-01', 'task', '', 9, 'Build the amd64 release bundle'),
  hw('ios-preview', 'studio-mini', 'claude', 'sonnet', 18, 'iPhone preview screenshots'),
  hw('notes-digest', 'lab-01', 'local', 'Qwen4-35B-A3B', 27, 'Summarise meeting notes'),
];
let hws: any[] = [];
const setScen = (n: number) => {
  scen = n;
  hws = HOST_ALL.filter((w) => SCEN[n]!.includes(w.machine) || w.machine === 'master').map((w) => ({ ...w }));
};
setScen(4);

const lp = http.createServer(async (req, res) => {
  for await (const _ of req);
  const send = (s: number, b: unknown) => res.writeHead(s, { 'content-type': 'application/json' }).end(JSON.stringify(b));
  if (req.url === '/host-workers') return send(200, { host_workers: hws });
  const m = req.url!.match(/^\/host-workers\/([\w-]+)(\?screen=1)?$/);
  const w = m && hws.find((x) => x.id === m[1]);
  if (!w) return send(404, { error: 'no host worker' });
  send(200, { ...w, task: `${w.taskLine}\n\nThe whole brief.`, approach: '', verification: '', ...(m[2] ? { screen: '❯ ' } : {}) });
});

const own = (id: string, task: string) => ({
  id, name: id, task, approach: '', verification: '', folder: `/agent/master/drafts/${id}`, harness: 'agy', model: 'gemini-4-hydrogen', effort: 'high', tools: [], extraDirs: [],
  status: 'working', progress: [{ ts: ago(3), text: 'scripting' }], result: null, pending: [], briefSent: true, nudges: 0, costUsd: null, createdAt: ago(41), finishedAt: null,
});

let server: ChildProcess;
let browser: Browser;
const errors: string[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 12_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await Promise.resolve().then(fn).catch(() => null);
    if (v) return v as NonNullable<T>;
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}`);
}
// The server's host-worker list follows the fake host API within its 5 s poll.
const serverHas = (ids: string[]) =>
  until('the server to list the host workers', async () => {
    const s = (await (await fetch(`${BASE}/api/state`)).json()) as any;
    const got = (s.hostWorkers?.workers ?? []).map((w: any) => w.id).sort();
    return JSON.stringify(got) === JSON.stringify([...ids].sort());
  }, 15_000);

before(async () => {
  if (skip) return;
  await new Promise<void>((r) => lp.listen(0, '127.0.0.1', r));
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ workers: [own('dtw-l03', 'TSA "Terminals to Windows": script for lesson 3'), own('dtw-l04', 'TSA "Terminals to Windows": script for lesson 4')] }));
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-fmtest-${PORT}`, UPA_TOOLS: 'none', UPA_TEST_HOST_API: `http://127.0.0.1:${(lp.address() as AddressInfo).port}` },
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
  spawnSync('tmux', ['-L', `upa-fmtest-${PORT}`, 'kill-server']);
  fs.rmSync(HOME, { recursive: true, force: true });
});

type Opts = { width: number; height: number; dark?: boolean; phone?: boolean; reduced?: boolean };
async function openWorkers(o: Opts): Promise<Page> {
  const ctx: BrowserContext = await browser.newContext({ viewport: { width: o.width, height: o.height }, colorScheme: o.dark ? 'dark' : 'light', reducedMotion: o.reduced ? 'reduce' : 'no-preference', ...(o.phone ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}) });
  // The machines (Kriya One's GET /api/one/fleet; this server runs as the launchpad's agent, which has none).
  await ctx.route('**/api/one/fleet', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fleetJson()) }));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
  await page.goto(BASE);
  await page.waitForSelector('#messages .msg', { state: 'attached' });
  await page.locator('#master button.chip.link').click();
  await page.waitForSelector('.list .entry');
  return page;
}
async function openMap(p: Page) {
  await p.getByRole('button', { name: /^Fleet map/ }).click();
  await p.waitForSelector('.fm-view .fm-hub');
  // The wires are drawn after layout.
  await until('the wires', async () => (await p.locator('.fm-wires path.fm-wire').count()) === (await p.locator('.fm-node').count()));
}
const shot = async (p: Page, name: string, full = true) => SHOTS && (await p.screenshot({ path: path.join(SHOTS, name), fullPage: full }));

describe('the Fleet map', { skip }, () => {
  test('4 machines: the button opens the map; Kriya One in the centre, the cards, badges, update hints and wires', { timeout: 60_000 }, async () => {
    setScen(4);
    await serverHas(hws.map((w) => w.id));
    const p = await openWorkers({ width: 1440, height: 900 });
    // The Workers view's line: what is live where.
    const btn = p.getByRole('button', { name: /^Fleet map/ });
    await until('the summary line', async () => /5 workers live · 4\/4 machines online/.test(await btn.innerText()));
    await shot(p, 'workers-entry-light.png', false);
    await openMap(p);
    const hub = p.locator('.fm-hub');
    assert.match(await hub.innerText(), /Kriya One/);
    assert.match(await hub.innerText(), /professional/);
    assert.match(await hub.innerText(), /Container on spark-master · v0\.4\.15-dev\.2/);
    assert.equal(await hub.locator('.fm-stat b').first().innerText(), '5');
    assert.equal(await hub.locator('.fm-stat b').nth(1).innerText(), '4/4');
    assert.equal(await hub.locator('.fm-eb[data-eng="agy"]').innerText(), '×2');
    // Two above, two below; the busy one first (the top row).
    assert.equal(await p.locator('.fm-row.fm-top .fm-node').count(), 2);
    assert.equal(await p.locator('.fm-row.fm-bottom .fm-node').count(), 2);
    assert.equal(await p.locator('.fm-node').first().getAttribute('data-node'), 'spark-master');
    const sm = p.locator('.fm-node[data-node="spark-master"]');
    assert.equal(await sm.locator('.fm-cnt b').innerText(), '3');
    assert.equal(await sm.locator('.fm-eb[data-eng="claude"]').innerText(), '×3');
    assert.match(await sm.locator('.fm-upd').innerText(), /↑ 0\.4\.14/);
    assert.equal(await p.locator('.fm-node[data-node="desk"] .fm-upd').count(), 1);
    assert.equal(await p.locator('.fm-node[data-node="desk"] .fm-idle').innerText(), 'idle');
    // Model servers: dashed card, what they serve; spark-c feeds the local engine (a dashed green wire).
    assert.match(await p.locator('.fm-node[data-node="spark-c"]').getAttribute('class') ?? '', /fm-server/);
    assert.match(await p.locator('.fm-node[data-node="spark-c"]').innerText(), /serves LLM/);
    assert.match(await p.locator('.fm-node[data-node="spark-b"]').innerText(), /speech · embed/);
    assert.equal(await p.locator('.fm-wires path.fm-wire.fm-serving').count(), 1);
    // Live wires carry dots in the engine's colour, one stream per engine on that machine.
    assert.equal(await p.locator('.fm-wires path.fm-flow[data-eng="claude"]').count(), 1);
    assert.equal(await p.locator('.fm-node .fm-n-hit[aria-label="spark-master: 3 live workers"]').count(), 1);
    assert.equal(await p.getByRole('button', { name: '3 Claude workers' }).count(), 1);
    await shot(p, 'fleet-4-desktop-light.png');

    // A card opens its popover: each live worker, its task line, harness · model · effort · running time.
    await sm.locator('.fm-n-hit').click();
    const pop = p.locator('.fm-pop:popover-open');
    await pop.waitFor();
    assert.equal(await pop.getAttribute('role'), 'dialog');
    assert.equal(await pop.locator('h2').innerText(), 'spark-master');
    assert.equal(await pop.locator('.fm-w').count(), 3);
    assert.match(await pop.innerText(), /0415-gortex-fixes/);
    assert.match(await pop.innerText(), /Kriya 0\.4\.15: gortex fixes/);
    assert.match(await pop.innerText(), /Claude Code · opus · medium · running 1 h 18 m/);
    assert.match(await pop.innerText(), /↑ 0\.4\.14 available/);
    assert.ok(await pop.evaluate((el) => el.contains(document.activeElement)), 'the focus is in the popover');
    await shot(p, 'fleet-4-popover-light.png', false);
    await p.keyboard.press('Escape');
    await until('closed', async () => (await p.locator('.fm-pop:popover-open').count()) === 0);

    // An engine badge: the same popover with that engine's workers outlined.
    await p.locator('.fm-hub .fm-eb[data-eng="agy"]').click();
    await pop.waitFor();
    assert.equal(await pop.locator('.fm-w.fm-hl').count(), 2);
    assert.match(await pop.innerText(), /lesson 3/);

    // Open worker: that worker's detail in the Workers view, the popover closed.
    await p.locator('.fm-node[data-node="spark-master"] .fm-n-hit').click();
    await pop.locator('.fm-w', { hasText: '0415-host-timeline' }).locator('.fm-open').click();
    await until('the detail', async () => (await p.locator('.wk-detail[data-id="0415-host-timeline"]').count()) === 1);
    assert.equal(await p.locator('.fm-pop:popover-open').count(), 0);
    assert.equal(await p.locator('.fm-view').count(), 0);
    assert.equal(await p.locator('.wk-detail h3').first().innerText(), '0415-host-timeline');

    // Back from the map returns to the Workers list.
    await openMap(p);
    await p.locator('.fm-back').click();
    await p.waitForSelector('.wk-list .entry');
    assert.equal(await p.locator('.fm-view').count(), 0);
    await p.context().close();
  });

  test('live: a new host worker shows on its card in place, the card keeps its node; reduced motion stops the dots', { timeout: 60_000 }, async () => {
    setScen(4);
    await serverHas(hws.map((w) => w.id));
    const p = await openWorkers({ width: 1280, height: 860, reduced: true });
    await openMap(p);
    await p.locator('.fm-node[data-node="desk"]').evaluate((el: any) => (el.fmMark = 1));
    hws.push(hw('desk-build', 'desk', 'codex', 'gpt-5.5-codex', 2, 'Build on the desk'));
    await until('the desk card live', async () => (await p.locator('.fm-node[data-node="desk"] .fm-cnt b').innerText()) === '1', 15_000);
    assert.equal(await p.locator('.fm-node[data-node="desk"]').evaluate((el: any) => el.fmMark), 1, 'patched in place, not rebuilt');
    assert.equal(await p.locator('.fm-node[data-node="desk"] .fm-eb[data-eng="codex"]').innerText(), '×1');
    assert.equal(await p.locator('.fm-hub .fm-stat b').first().innerText(), '6');
    await until('a codex flow', async () => (await p.locator('.fm-wires path.fm-flow[data-eng="codex"]').count()) === 1);
    const anim = await p.locator('.fm-wires path.fm-flow').first().evaluate((el) => getComputedStyle(el).animationName);
    assert.equal(anim, 'none');
    hws.pop();
    await p.context().close();
  });

  for (const n of [1, 8, 14]) {
    test(`${n} machine${n > 1 ? 's' : ''}: ${NODES[n]} node${NODES[n]! > 1 ? 's' : ''}`, { timeout: 60_000 }, async () => {
      setScen(n);
      await serverHas(hws.map((w) => w.id));
      const p = await openWorkers({ width: 1440, height: 900 });
      await openMap(p);
      assert.equal(await p.locator('.fm-node').count(), NODES[n]);
      if (n === 1) {
        assert.equal(await p.locator('.fm-row.fm-top .fm-node').count(), 0, 'one machine sits below');
        assert.equal(await p.locator('.fm-row.fm-top').isVisible(), false);
        assert.equal(await p.locator('.fm-row.fm-bottom .fm-node').count(), 1);
      }
      if (n === 14) {
        const idle = p.locator('.fm-node[data-node="g-idle"]');
        assert.match(await idle.innerText(), /\+5 idle/);
        assert.match(await idle.innerText(), /3 ↑/);
        assert.match(await p.locator('.fm-node[data-node="g-off"]').innerText(), /2 offline/);
        await idle.locator('.fm-n-hit').click();
        const pop = p.locator('.fm-pop:popover-open');
        await pop.waitFor();
        assert.equal(await pop.locator('.fm-gm').count(), 5);
        await pop.locator('.fm-gm', { hasText: 'lab-03' }).click();
        await until('the machine popover', async () => (await p.locator('.fm-pop:popover-open h2').innerText()) === 'lab-03');
        assert.match(await p.locator('.fm-pop:popover-open').innerText(), /No live workers/);
        await p.keyboard.press('Escape');
      }
      await shot(p, `fleet-${n}-desktop-light.png`);
      if (n === 8) {
        // High contrast (the panel's theme switch sets these on <html>, web/kit/theme.js).
        await p.evaluate(() => Object.assign(document.documentElement.dataset, { theme: 'dark', contrast: 'more' }));
        await sleep(800); // the panel's theme change eases in
        await shot(p, 'fleet-8-desktop-hc-dark.png');
      }
      await p.context().close();
      const d = await openWorkers({ width: 1440, height: 900, dark: true });
      await openMap(d);
      await shot(d, `fleet-${n}-desktop-dark.png`);
      await d.context().close();
    });
  }

  test('phone and dark: two cards a row, the popover is a bottom sheet; screenshots', { timeout: 90_000 }, async () => {
    for (const n of [4, 14]) {
      setScen(n);
      await serverHas(hws.map((w) => w.id));
      for (const dark of [false, true]) {
        const p = await openWorkers({ width: 390, height: 844, dark, phone: true });
        await openMap(p);
        const w = await p.locator('.fm-node').first().evaluate((el) => el.getBoundingClientRect().width);
        assert.ok(w < 190 && w > 120, `a phone card is about half the width: ${w}`);
        await shot(p, `fleet-${n}-phone-${dark ? 'dark' : 'light'}.png`);
        if (n === 4 && dark) {
          await p.locator('.fm-node[data-node="spark-master"] .fm-n-hit').click();
          const pop = p.locator('.fm-pop:popover-open');
          await pop.waitFor();
          const r = await pop.evaluate((el) => el.getBoundingClientRect().bottom);
          assert.ok(Math.abs(r - 844) < 2, `the sheet sits at the bottom: ${r}`);
          await shot(p, 'fleet-4-phone-dark-popover.png', false);
        }
        await p.context().close();
      }
    }
    setScen(4);
    await serverHas(hws.map((w) => w.id));
    const d = await openWorkers({ width: 1440, height: 900, dark: true });
    await openMap(d);
    await shot(d, 'fleet-4-desktop-dark.png');
    await d.context().close();
    assert.deepEqual(errors, []);
  });
});
