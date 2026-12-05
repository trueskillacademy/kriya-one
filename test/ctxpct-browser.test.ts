import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// CX1 (0.4.12): the context % in the panel's top bar, small, with a tooltip that says the level the server compacts at
// (Settings → Assistant), in headless Chromium against the real server (agents off). Amber from that level, red from
// 95 %. The compact bar (the default) and the full bar. CTX_SHOTS=<dir> saves screenshots, light and dark, with the
// tooltip drawn under the number (a native title tooltip doesn't show in a headless screenshot).

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const SHOTS = process.env.CTX_SHOTS ?? '';
const HOME = tmpDir('upa-ctxpct-browser-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const STATUS = path.join(HOME, 'state', 'sessions', 'master', 'status.json');

let server: ChildProcess;
let browser: Browser;
let page: Page;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const writeStatus = (ctx: number) =>
  fs.writeFileSync(STATUS, JSON.stringify({ model: { display_name: 'Opus 5.5' }, cost: { total_cost_usd: 1.25 }, context_window: { used_percentage: ctx }, rate_limits: { five_hour: { used_percentage: 12, resets_at: Math.floor(Date.now() / 1000) + 3600 }, seven_day: { used_percentage: 40, resets_at: Math.floor(Date.now() / 1000) + 86400 } } }));

async function load() {
  await page.reload();
  await page.locator('#master .pill').waitFor();
}
async function shots(name: string, target: string) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  // The tooltip, drawn as the browser would show it, under the number.
  await page.evaluate((sel) => {
    document.getElementById('tip-shot')?.remove();
    const el = document.querySelector(sel) as HTMLElement;
    const r = el.getBoundingClientRect();
    const tip = document.createElement('div');
    tip.id = 'tip-shot';
    tip.textContent = el.getAttribute('title');
    Object.assign(tip.style, { position: 'fixed', left: `${Math.max(8, r.left - 120)}px`, top: `${r.bottom + 6}px`, maxWidth: '360px', padding: '6px 8px', font: '12px system-ui, sans-serif', background: 'Canvas', color: 'CanvasText', border: '1px solid GrayText', borderRadius: '4px', boxShadow: '0 2px 6px rgba(0,0,0,.25)', zIndex: '9999' });
    document.body.append(tip);
  }, target);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await sleep(80);
    await page.screenshot({ path: path.join(SHOTS, `${name}-${scheme}.png`), clip: { x: 0, y: 0, width: page.viewportSize()!.width, height: 150 } });
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await page.evaluate(() => document.getElementById('tip-shot')?.remove());
}

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.dirname(STATUS), { recursive: true });
  writeStatus(74);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_')));
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-ctxpct-${PORT}`, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
  page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.goto(BASE);
  await page.locator('#master .pill').waitFor();
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.kill();
  spawnSync('tmux', ['-L', `upa-ctxpct-${PORT}`, 'kill-server']);
});

describe('the context % in the top bar', { skip }, () => {
  test('the API: the master view carries the context % and the level it compacts at', async () => {
    const st = await (await fetch(`${BASE}/api/state`)).json();
    assert.equal(st.master.contextPct, 74);
    assert.equal(st.master.autoCompactPct, 70);
    assert.equal(st.master.autoCompactWaits, null);
  });

  test('compact bar: a small number, amber over the compaction level, the tooltip says the level', async () => {
    await load();
    const ctx = page.locator('#master .chip.pcts .pct.p-ctx');
    assert.equal((await ctx.innerText()).trim(), '74%');
    assert.equal(await ctx.getAttribute('aria-label'), 'Context 74%');
    assert.equal(await ctx.getAttribute('class'), 'pct p-ctx warn', 'amber: over the 70% it compacts at');
    assert.equal(await ctx.getAttribute('title'), "Context used: 74% of the model's window. It compacts by itself at 70% (Settings → Assistant), before its next message.");
    const size = await ctx.evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
    assert.ok(size <= 14, `small (${size}px)`);
    await shots('ctx-compact-74', '#master .chip.pcts .pct.p-ctx');
    writeStatus(41);
    await load();
    assert.equal(await page.locator('#master .pct.p-ctx').getAttribute('class'), 'pct p-ctx');
    await shots('ctx-compact-41', '#master .chip.pcts .pct.p-ctx');
    writeStatus(96);
    await load();
    assert.equal(await page.locator('#master .pct.p-ctx').getAttribute('class'), 'pct p-ctx bad');
    writeStatus(74);
  });

  test('full bar (compact off): the ctx chip with its meter and the same tooltip', async () => {
    await page.evaluate(() => localStorage.setItem('upa.compactBar', '0'));
    await load();
    const chip = page.locator('#master .chip.ctx');
    assert.match(await chip.innerText(), /ctx\s*74%/);
    assert.match(await chip.getAttribute('class') ?? '', /hot/);
    assert.match(await chip.getAttribute('title') ?? '', /compacts by itself at 70%/);
    await shots('ctx-full-74', '#master .chip.ctx');
    await page.evaluate(() => localStorage.removeItem('upa.compactBar'));
  });
});
