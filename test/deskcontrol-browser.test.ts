import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// Desk control in the real panel (headless Chromium): with window.UPADesk (stubbed as the UPA Desk shell's preload
// exposes it) the panel's event stream is a desk one, the `desk` verb's action runs through UPADesk.run and the result
// (and a screenshot file) comes back to the verb; desk.pause turns off the panel's spoken replies. A plain browser
// never acts: the verb finds no desk panel. Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-deskctl-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'deskctl-test-token';
const PNG = Buffer.from('89504e470d0a1a0a0000000d494844520000000100000001', 'hex');

let server: ChildProcess;
let browser: Browser;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const agent = async (verb: string, args: unknown) => {
  const r = await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return { status: r.status, body: (await r.json()) as any };
};

async function openPanel(desk: boolean): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  if (desk)
    await ctx.addInitScript((png) => {
      const calls: unknown[] = [];
      (window as any).__deskCalls = calls;
      (window as any).UPADesk = {
        isDesk: () => true,
        run: async (action: string, args: unknown) => {
          calls.push({ action, args });
          if (action === 'screen.shot') return { ok: true, result: { w: 1, h: 1 }, file: { name: 'shot.png', bytes: Uint8Array.from(atob(png), (c) => c.charCodeAt(0)) } };
          if (action === 'bt.connect') throw new Error('no device named glasses');
          return { ok: true, result: { action, args } };
        },
      };
    }, PNG.toString('base64'));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.goto(BASE + '/');
  await page.waitForSelector('#messages .msg', { state: 'attached' });
  await sleep(500); // the event stream opens after the first load
  return page;
}

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_')));
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-deskctl-${PORT}`, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none' },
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
  await browser?.close();
  server?.kill();
  spawnSync('tmux', ['-L', `upa-deskctl-${PORT}`, 'kill-server']);
});

describe('desk control in the panel', { skip, concurrency: false }, () => {
  test('a plain browser never acts: no desk panel for the verb', { timeout: 30_000 }, async () => {
    const page = await openPanel(false);
    const r = await agent('desk', { action: 'audio.get', timeout_s: 2 });
    assert.equal(r.status, 409);
    assert.equal(r.body.error, 'no UPA Desk panel is connected');
    await page.context().close();
  });

  test('with UPADesk: the action runs in the shell, results, errors and a screenshot come back; desk.pause turns voice off', { timeout: 40_000 }, async () => {
    const plain = await openPanel(false);
    const page = await openPanel(true);
    let r = await agent('desk', { action: 'audio.set', args: { level: 35 } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body, { ok: true, action: 'audio.set', result: { action: 'audio.set', args: { level: 35 } } });
    assert.deepEqual(await page.evaluate(() => (window as any).__deskCalls), [{ action: 'audio.set', args: { level: 35 } }]);

    r = await agent('desk', { action: 'bt.connect', args: { name: 'glasses' } });
    assert.deepEqual(r.body, { ok: false, action: 'bt.connect', error: 'no device named glasses' });

    r = await agent('desk', { action: 'screen.shot' });
    assert.equal(r.body.ok, true);
    assert.equal(r.body.file.bytes, PNG.length);
    assert.ok(r.body.file.path.startsWith(path.join(HOME, 'uploads', 'desk-screen.shot-')));
    assert.deepEqual(fs.readFileSync(r.body.file.path), PNG);

    assert.equal(await page.getAttribute('#btn-speak', 'aria-pressed'), 'true');
    r = await agent('desk', { action: 'desk.pause' });
    assert.equal(r.body.ok, true);
    assert.equal(await page.getAttribute('#btn-speak', 'aria-pressed'), 'false');
    r = await agent('desk', { action: 'desk.resume' });
    assert.equal(await page.getAttribute('#btn-speak', 'aria-pressed'), 'true');
    // The plain tab heard nothing of it and kept its voice.
    assert.equal(await plain.getAttribute('#btn-speak', 'aria-pressed'), 'true');
    await plain.context().close();
    await page.context().close();
  });
});
