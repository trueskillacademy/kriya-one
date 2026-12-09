import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';

// EN2 + EN3 browser E2E: Settings → Devices → Machines → machine dialog → Harnesses:
// - EN2: every engine Kriya supports has an Install row, including Antigravity (agy) with native install into ~/.local/bin,
//   progress bar, failure + Retry, Uninstall.
// - EN3: engine row "Sign in" starts headless sign-in through Kriya Host, shows URL + Copy + QR + code paste (Claude,
//   Antigravity) or device code + auto-poll (Codex), flips row to "Signed in", and writes an audit line with zero secrets.
// Captures light + dark screenshots when KRIYA_EN23_SHOTS is set.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const ROOT = tmpDir('kriya-en23-ui-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-en23-${PORT}`;
const PASSWORD = 'kriya en23 machines password';
const MASTER = 'en23-machines-master-token';
const SHOTS = process.env.KRIYA_EN23_SHOTS;

let server: ChildProcess;
let out = '';
let browser: Browser;
let ctx: BrowserContext;
let page: Page;
let cookie = '';
let panelToken = '';
const errors: string[] = [];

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
  throw new Error(`timed out waiting for ${what}${last ? `: ${(last as Error).message}` : ''}\n--- server ---\n${out.slice(-2000)}`);
}

const api = async (p: string, body?: unknown) => {
  const r = await fetch(BASE + p, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { cookie, 'x-upa-panel': panelToken, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, set: r.headers.get('set-cookie'), body: (await r.json().catch(() => null)) as any };
};

const GUARD = { available: true, backend: 'bwrap', reason: '', hint: '', network: true, landlockAbi: 7, bwrap: '0.11.0', blocked: ['~/.ssh', '~/.gnupg', '~/.aws', '~/.kriya-host'] };

async function fakeMachine(name: string) {
  const c = await api('/api/one/machines/join-code', { label: name, base: BASE });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const info = { hostname: name, os: 'linux', arch: 'arm64', version: '0.4.17', url: BASE, root: '/home/u/.kriya-host/root' };
  const r = await fetch(`${BASE}/host/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: c.body.code, name, info }) });
  const j = (await r.json()) as any;
  assert.equal(r.status, 200, JSON.stringify(j));
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/host/connect`, { headers: { authorization: `Bearer ${j.key}` } } as any);
  await new Promise<void>((resolve, reject) => ((ws.onopen = () => resolve()), (ws.onerror = () => reject(new Error('ws refused')))));
  const send = (m: unknown) => ws.send(JSON.stringify(m));

  const state = {
    calls: [] as { op: string; args: any }[],
    installs: [] as any[],
    agyAttempts: 0,
    engines: [
      { id: 'claude', found: true, version: '2.1.340', signedIn: false, by: 'user' },
      { id: 'codex', found: true, version: '0.154.0', signedIn: false, by: 'user' },
      { id: 'agy', found: false, version: null as string | null, signedIn: false as boolean | null, by: undefined as string | undefined },
      { id: 'opencode', found: true, version: '2.4.5', by: 'kriya' },
      { id: 'pi', found: false },
      { id: 'qwen', found: false },
    ],
    signin: {} as Record<string, any>,
    codexApprove: false,
  };

  const caps = () => ({
    cpus: 8,
    docker: true,
    gpus: [{ name: 'NVIDIA GB10', memMiB: 131072 }],
    jobs: ['claude', 'codex', 'agy', 'opencode', 'pi', 'qwen', 'task'],
    tmux: true,
    guard: GUARD,
    claude: { found: true, path: '/u/.local/bin/claude', login: state.engines[0]!.signedIn ? 'credentials' : 'none', version: '2.1.340' },
    engines: state.engines.map((e) => ({ ...e })),
    harnessSetup: { node: 'v24.21.0', npm: true, prefix: '/u/.kriya-host/harnesses', native: true, gortex: '', installs: state.installs.map((x) => ({ ...x })) },
  });

  const pushCaps = () => send({ t: 'caps', caps: caps() });
  send({ t: 'hello', info, caps: caps() });

  ws.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data));
    if (m.t !== 'call') return;
    state.calls.push({ op: m.op, args: m.args });

    if (m.op === 'harness') {
      const h = m.args.harness;
      const action = m.args.action;
      if (h === 'agy' && action === 'install') {
        state.agyAttempts++;
        const row = { harness: 'agy', version: m.args.version, action: 'install', state: 'running', method: 'native', bytes: 48e6, total: 96e6, startedAt: new Date().toISOString() };
        state.installs = [...state.installs.filter((x) => x.harness !== 'agy'), row];
        send({ t: 'result', id: m.id, ok: true, result: { ok: true, state: 'running', method: 'native' } });
        pushCaps();
        return;
      }
      if (h === 'agy' && action === 'uninstall') {
        state.engines[2] = { id: 'agy', found: false, version: null, signedIn: false, by: undefined };
        state.installs = [...state.installs.filter((x) => x.harness !== 'agy'), { harness: 'agy', action: 'uninstall', state: 'done', startedAt: new Date().toISOString(), endedAt: new Date().toISOString() }];
        send({ t: 'result', id: m.id, ok: true, result: { ok: true, state: 'running' } });
        setTimeout(pushCaps, 40);
        return;
      }
      send({ t: 'result', id: m.id, ok: true, result: { ok: true, state: 'running', method: 'npm' } });
      return;
    }

    if (m.op === 'signin') {
      const eng = m.args.engine as string;
      const act = m.args.action as string;
      const eRow = state.engines.find((x) => x.id === eng)!;
      if (act === 'start') {
        if (eng === 'claude') {
          state.signin.claude = { engine: 'claude', status: 'waiting-code', url: 'https://claude.ai/oauth/authorize?z-demo-claude-signin-flow', code: null, signedIn: false, expiresAt: new Date(Date.now() + 900_000).toISOString(), screen: '' };
        } else if (eng === 'agy') {
          state.signin.agy = { engine: 'agy', status: 'waiting-code', url: 'https://accounts.google.com/o/oauth2/auth?client_id=demo&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=demo123', code: null, signedIn: false, expiresAt: new Date(Date.now() + 900_000).toISOString(), screen: '' };
        } else if (eng === 'codex') {
          state.signin.codex = { engine: 'codex', status: 'waiting-user', url: 'https://auth.openai.com/codex/device', code: 'DEV1-98765', signedIn: false, expiresAt: new Date(Date.now() + 900_000).toISOString(), screen: '' };
        }
        send({ t: 'result', id: m.id, ok: true, result: state.signin[eng] });
        return;
      }
      if (act === 'code') {
        eRow.signedIn = true;
        state.signin[eng] = { engine: eng, status: 'signed-in', url: null, code: null, signedIn: true, screen: '' };
        send({ t: 'result', id: m.id, ok: true, result: state.signin[eng] });
        setTimeout(pushCaps, 30);
        return;
      }
      if (act === 'status') {
        if (eng === 'codex' && state.codexApprove) {
          eRow.signedIn = true;
          state.signin.codex = { engine: 'codex', status: 'signed-in', url: null, code: null, signedIn: true, screen: '' };
          setTimeout(pushCaps, 30);
        }
        send({ t: 'result', id: m.id, ok: true, result: state.signin[eng] ?? { engine: eng, status: eRow.signedIn ? 'signed-in' : 'idle', url: null, code: null, signedIn: !!eRow.signedIn, screen: '' } });
        return;
      }
      if (act === 'cancel') {
        delete state.signin[eng];
        send({ t: 'result', id: m.id, ok: true, result: { engine: eng, status: 'idle', url: null, code: null, signedIn: false, screen: '' } });
        return;
      }
    }

    send({ t: 'result', id: m.id, ok: true, result: null });
  };

  return {
    id: j.machine.id as string,
    state,
    failAgyInstall: (errMsg: string) => {
      state.installs = [...state.installs.filter((x) => x.harness !== 'agy'), { harness: 'agy', version: '1.5.16', action: 'install', state: 'failed', method: 'native', error: errMsg, startedAt: new Date().toISOString(), endedAt: new Date().toISOString() }];
      pushCaps();
    },
    finishAgyInstall: () => {
      state.engines[2] = { id: 'agy', found: true, version: '1.5.16', signedIn: false, by: 'kriya' };
      state.installs = [...state.installs.filter((x) => x.harness !== 'agy'), { harness: 'agy', version: '1.5.16', action: 'install', state: 'done', method: 'native', bytes: 96e6, total: 96e6, startedAt: new Date().toISOString(), endedAt: new Date().toISOString() }];
      pushCaps();
    },
    approveCodex: () => {
      state.codexApprove = true;
    },
    close: () => ws.close(),
  };
}

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: MASTER, configHash: null, turn: null } } }));
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_') && !k.startsWith('LP_') && k !== 'KRIYA_DATA'));
  Object.assign(env, {
    KRIYA_MODE: 'one',
    UPA_HOME: HOME,
    UPA_PORT: String(PORT),
    UPA_CANVAS_PORT: String(PORT + 1),
    UPA_NO_AGENTS: '1',
    UPA_TOOLS: 'none',
    UPA_TMUX_SOCKET: SOCKET,
    UPA_ASR_URL: 'http://127.0.0.1:1',
    UPA_TTS_URL: 'http://127.0.0.1:1',
    UPA_SHARED_DIR: path.join(ROOT, 'shared'),
    KRIYA_HOST_DIST: path.join(ROOT, 'dist'),
  });
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => {
      out += d;
      if (String(d).includes('upa: http')) resolve();
    });
    server.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([A-Z0-9-]+)/)?.[1] ?? '';
  const html = await new Promise<string>((resolve, reject) =>
    http
      .get(`${BASE}/setup`, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' } }, (res) => {
        let t = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (t += c));
        res.on('end', () => resolve(t));
      })
      .on('error', reject),
  );
  panelToken = html.match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await api('/api/one/setup/password', { code, password: PASSWORD });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  cookie = r.set!.split(';')[0]!;
  assert.equal((await api('/api/one/setup/finish', {})).status, 200);

  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
  ctx = await browser.newContext({ viewport: { width: 1280, height: 920 } });
  const [name, value] = [cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1)];
  await ctx.addCookies([{ name, value, url: BASE }]);
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
});

after(async () => {
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server.once('exit', () => r()), server.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

const dlg = () => page.locator('dialog.mc-dialog[open]');
const shot = async (name: string) => {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.evaluate(() =>
    Promise.race([
      new Promise((r) => setTimeout(r, 1200)),
      Promise.all(document.getAnimations().filter((a) => a.timeline === document.timeline && a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))),
    ]),
  );
  await page.screenshot({ path: path.join(SHOTS, name) });
};

describe('EN2 + EN3 · Machine harness install & headless engine sign-in', { skip }, () => {
  test('Antigravity Install (progress, Retry, Uninstall) + Claude/Antigravity/Codex headless Sign in with QR + audit', { timeout: 120_000 }, async () => {
    const mc = await fakeMachine('workstation-01');
    await page.goto(`${BASE}/setup#settings/devices`);
    const row = page.locator(`#machines li.mc-row[data-machine="${mc.id}"]`);
    await row.waitFor();
    await row.locator('button.mc-row-trigger').click();
    await dlg().waitFor();
    await dlg().getByRole('tab', { name: /Harnesses/ }).click();

    const panel = dlg().locator('[role=tabpanel]:not([hidden])');
    // EN2: every supported harness has a row.
    const rowIds = await panel.locator('li.mc-harness').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.machineHarnessRow));
    assert.deepEqual(rowIds, ['claude', 'codex', 'agy', 'opencode', 'pi', 'qwen']);

    const agyRow = panel.locator('li.mc-harness[data-machine-harness-row=agy]');
    assert.match(await agyRow.innerText(), /Antigravity/);
    assert.match(await agyRow.innerText(), /Not installed/);
    assert.match(await agyRow.innerText(), /~\/\.local\/bin/);

    // Install -> progress -> capture light + dark screenshots with Antigravity progress bar clearly in frame!
    await agyRow.locator('button[name=harness-install]').click();
    await until('agy progress bar', async () => (await agyRow.locator('progress').count()) === 1);
    assert.match(await agyRow.innerText(), /48 MB of 96 MB · 50%/);
    await shot('en23-agy-install-progress-light.png');
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.evaluate(() => (window as any).TSKit?.setMode?.('dark'));
    await sleep(150);
    await shot('en23-agy-install-progress-dark.png');
    await page.emulateMedia({ colorScheme: 'light' });
    await page.evaluate(() => (window as any).TSKit?.setMode?.('light'));
    await sleep(150);

    // Screenshot (light + dark): Sign in open on Codex (device code + QR)!
    const codexRow = panel.locator('li.mc-harness[data-machine-harness-row=codex]');
    await codexRow.locator('button[name=harness-signin]').click();
    await until('codex QR rendered', async () => (await codexRow.locator('[data-signin-qr=codex] svg').count()) === 1);
    assert.equal(await codexRow.locator('[data-signin-code=codex]').innerText(), 'DEV1-98765');
    await shot('en23-install-and-codex-signin-light.png');

    // Switch to dark mode for dark screenshot of install + device-code sign-in.
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.evaluate(() => (window as any).TSKit?.setMode?.('dark'));
    await sleep(150);
    await shot('en23-install-and-codex-signin-dark.png');
    await page.emulateMedia({ colorScheme: 'light' });
    await page.evaluate(() => (window as any).TSKit?.setMode?.('light'));
    await sleep(150);

    // Complete Codex device sign-in -> row turns Signed in automatically via polling.
    mc.approveCodex();
    await until('codex signed in', async () => (await codexRow.getAttribute('data-signed-in')) === '1');
    assert.match(await codexRow.innerText(), /Signed in/);
    await codexRow.locator('button[name=signin-done]').click();

    // Fail Antigravity install -> Retry button appears -> Retry -> Installed with Sign in + Uninstall!
    mc.failAgyInstall('download interrupted (network reset)');
    await until('agy Retry button', async () => (await agyRow.locator('button[name=harness-install]').innerText()).trim() === 'Retry');
    assert.match(await agyRow.innerText(), /download interrupted/);

    await agyRow.locator('button[name=harness-install]').click();
    await until('agy retry sent', () => mc.state.agyAttempts === 2);
    mc.finishAgyInstall();
    await until('agy installed', async () => (await agyRow.getAttribute('data-state')) === 'installed');
    assert.match(await agyRow.innerText(), /Installed · 1\.5\.16/);
    assert.match(await agyRow.innerText(), /Not signed in/);
    assert.equal(await agyRow.locator('button[name=harness-uninstall]').count(), 1);
    assert.equal(await agyRow.locator('button[name=harness-signin]').count(), 1);

    // EN3: Antigravity Google OAuth sign-in -> shows URL + Copy + QR + code paste box.
    await agyRow.locator('button[name=harness-signin]').click();
    await until('agy QR rendered', async () => (await agyRow.locator('[data-signin-qr=agy] svg').count()) === 1);
    assert.match(await agyRow.locator('[data-signin-url=agy]').innerText(), /^https:\/\/accounts\.google\.com\/o\/oauth2\/auth/);
    await shot('en23-agy-oauth-signin-light.png');

    await page.emulateMedia({ colorScheme: 'dark' });
    await page.evaluate(() => (window as any).TSKit?.setMode?.('dark'));
    await sleep(150);
    await shot('en23-agy-oauth-signin-dark.png');
    await page.emulateMedia({ colorScheme: 'light' });
    await page.evaluate(() => (window as any).TSKit?.setMode?.('light'));
    await sleep(150);

    const secretAgyCode = '4/0A-super-secret-google-auth-code';
    await agyRow.locator('input[name=signin-code-agy]').fill(secretAgyCode);
    await agyRow.locator('button[name=signin-submit]').click();
    await until('agy signed in', async () => (await agyRow.getAttribute('data-signed-in')) === '1');
    assert.match(await agyRow.innerText(), /Signed in/);
    await agyRow.locator('button[name=signin-done]').click();

    // EN3: Claude Code sign-in -> shows claude.ai URL + Copy + QR + Console toggle + code paste -> Signed in!
    const claudeRow = panel.locator('li.mc-harness[data-machine-harness-row=claude]');
    await claudeRow.locator('button[name=harness-signin]').click();
    await until('claude QR rendered', async () => (await claudeRow.locator('[data-signin-qr=claude] svg').count()) === 1);
    assert.match(await claudeRow.locator('[data-signin-url=claude]').innerText(), /^https:\/\/claude\.ai\/oauth\/authorize/);
    assert.equal(await claudeRow.locator('button[name=signin-console]').count(), 1);
    const secretClaudeCode = 'CLAUDE_SECRET_CODE#STATE77';
    await claudeRow.locator('input[name=signin-code-claude]').fill(secretClaudeCode);
    await claudeRow.locator('button[name=signin-submit]').click();
    await until('claude signed in', async () => (await claudeRow.getAttribute('data-signed-in')) === '1');
    await claudeRow.locator('button[name=signin-done]').click();

    // Verify audit log recorded host.engine-signin entries WITHOUT leaking any submitted code!
    const auditFile = path.join(HOME, '.one', 'hosts', 'agents', '_launchpad', 'audit.jsonl');
    const auditText = fs.readFileSync(auditFile, 'utf8');
    const lines = auditText.trim().split('\n').map((l) => JSON.parse(l));
    const signinAudits = lines.filter((x) => x.action === 'host.engine-signin');
    assert.ok(signinAudits.length >= 5, `expected >= 5 host.engine-signin audit lines, got ${signinAudits.length}`);
    assert.ok(!auditText.includes(secretAgyCode), 'audit log must never contain submitted agy auth code');
    assert.ok(!auditText.includes(secretClaudeCode), 'audit log must never contain submitted claude auth code');

    // EN2: Uninstall Antigravity via confirm dialog -> back to Not installed.
    await agyRow.locator('button[name=harness-uninstall]').click();
    const confirmDlg = page.locator('dialog.k-dialog[data-tone=danger][open]');
    await confirmDlg.waitFor();
    await confirmDlg.getByRole('button', { name: 'Uninstall' }).click();
    await until('agy uninstalled', async () => (await agyRow.getAttribute('data-state')) === 'missing');

    // dev.5: the same engines per machine under Settings → Accounts (with GitHub), each with its sign-in state.
    await page.goto(`${BASE}/setup#settings/accounts`);
    const acc = page.locator('#engine-accounts');
    await acc.waitFor();
    await until('accounts lists the machine', async () => (await acc.locator('[data-engine-account]').count()) === 3);
    const accRow = (id: string) => acc.locator(`[data-engine-account=${id}]`);
    assert.match(await acc.innerText(), /workstation-01/);
    assert.match(await accRow('claude').innerText(), /Claude Code[\s\S]*Signed in/);
    assert.match(await accRow('codex').innerText(), /Codex[\s\S]*Signed in/);
    assert.match(await accRow('agy').innerText(), /Antigravity[\s\S]*Not installed/);
    assert.equal(await acc.locator('button[name=account-signin]').count(), 0, 'no Sign in for signed-in or missing engines');
    if (SHOTS) {
      await acc.screenshot({ path: path.join(SHOTS, 'en23-accounts-light.png') });
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.evaluate(() => (window as any).TSKit?.setMode?.('dark'));
      await sleep(150);
      await acc.screenshot({ path: path.join(SHOTS, 'en23-accounts-dark.png') });
    }

    mc.close();
    assert.deepEqual(errors, [], 'no page errors');
  });
});
