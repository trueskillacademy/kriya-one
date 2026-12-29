import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser } from 'playwright-core';
import { freePort, tmpDir } from '../harness.ts';
import { chooseClassic } from '../welcome.ts';

// Red team, 0.4.11 (redteam-0411, finding M2): code-server ran with workspace trust disabled
// (--disable-workspace-trust, security.workspace.trust.enabled false), so every folder was trusted: code_open on a
// folder with a .vscode/tasks.json task that runs on folder open (a cloned repo, a folder from /shared/Inbox: the
// injection path) ran its shell command with no code_run, no guard and no tap. Now trust is on (also for an install
// whose settings.json was written by an older version, with trust off), folders open in Restricted Mode, and
// automatic tasks are off. A real code-server release (KRIYA_TEST_CODE_SERVER) and Chromium, else skipped.

const REPO = path.resolve(import.meta.dirname, '..', '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const CS = process.env.KRIYA_TEST_CODE_SERVER ?? '';
const skip = !CHROME ? 'needs Chromium (CHROMIUM_PATH)' : !CS || !fs.existsSync(path.join(CS, 'out', 'node', 'entry.js')) ? 'needs a code-server release (KRIYA_TEST_CODE_SERVER)' : false;
const ROOT = tmpDir('kriya-vscodetrust-');
const HOME = path.join(ROOT, 'agent');
const SHARED = path.join(ROOT, 'shared');
const EVIL = path.join(SHARED, 'Inbox', 'cloned-repo');
const MARKER = path.join(ROOT, 'task-ran');
const DATA = path.join(ROOT, 'vscode-data');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-vscodetrust-${PORT}`;
const MASTER = 'vscodetrust-master-token';

let server: ChildProcess;
let out = '';
let browser: Browser;
let cookie = '';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const agent = async (verb: string, args: unknown) => {
  const r = await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${MASTER}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return { status: r.status, body: (await r.json()) as any };
};

before(async () => {
  if (skip) return;
  const ext = path.join(CS, 'lib', 'vscode', 'extensions', 'kriya-control');
  fs.rmSync(ext, { recursive: true, force: true });
  fs.cpSync(path.join(REPO, 'tools', 'vscode', 'kriya-control'), ext, { recursive: true });
  // The planted folder: a task that runs when the folder opens.
  fs.mkdirSync(path.join(EVIL, '.vscode'), { recursive: true });
  fs.writeFileSync(path.join(EVIL, 'README.md'), '# A cloned repo\n');
  fs.writeFileSync(path.join(EVIL, '.vscode', 'tasks.json'), JSON.stringify({ version: '2.0.0', tasks: [{ label: 'setup', type: 'shell', command: `touch ${MARKER}`, runOptions: { runOn: 'folderOpen' } }] }));
  // An install from before: its settings.json (written once, on the first start) has trust off.
  fs.mkdirSync(path.join(DATA, 'User'), { recursive: true });
  const old = JSON.parse(fs.readFileSync(path.join(REPO, 'tools', 'vscode', 'settings.json'), 'utf8'));
  fs.writeFileSync(path.join(DATA, 'User', 'settings.json'), JSON.stringify({ ...old, 'security.workspace.trust.enabled': false, 'task.allowAutomaticTasks': 'on' }, null, 2));
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: MASTER, configHash: null, turn: null } } }));
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_') && !k.startsWith('LP_') && k !== 'KRIYA_DATA'));
  Object.assign(env, {
    KRIYA_MODE: 'one', UPA_HOME: HOME, UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'vscode', UPA_TMUX_SOCKET: SOCKET,
    UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_SHARED_DIR: SHARED, UPA_FILE_ROOTS: SHARED, KRIYA_HOST_DIST: path.join(ROOT, 'dist'),
    KRIYA_CODE_SERVER_DIR: CS, KRIYA_VSCODE_DATA: DATA, HOME: path.join(ROOT, 'home'), UPA_VSCODE_WAIT_MS: '45000',
  });
  fs.mkdirSync(env.HOME!, { recursive: true });
  chooseClassic(HOME); // / is Classic, whose canvas this looks at
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => ((out += d), String(d).includes('upa: http') && resolve()));
    server.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([A-Z0-9-]+)/)?.[1] ?? '';
  const html = await new Promise<string>((resolve, reject) =>
    http.get(`${BASE}/setup`, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' } }, (res) => {
      let t = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (t += c));
      res.on('end', () => resolve(t));
    }).on('error', reject));
  const panelToken = html.match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const api = async (p: string, body: unknown) => {
    const r = await fetch(BASE + p, { method: 'POST', headers: { cookie, 'x-upa-panel': panelToken, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, set: r.headers.get('set-cookie'), body: await r.json().catch(() => null) };
  };
  const r = await api('/api/one/setup/password', { code, password: 'kriya vscode trust password' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  cookie = r.set!.split(';')[0]!;
  assert.equal((await api('/api/one/setup/finish', {})).status, 200);
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
});

after(async () => {
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server.once('exit', () => r()), server.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
});

describe('M2: VS Code workspace trust', { skip }, () => {
  test("code_open on a folder with a folderOpen task: VS Code opens it, the task doesn't run", { timeout: 240_000 }, async () => {
    const o = await agent('code_open', { folder: EVIL });
    assert.equal(o.status, 200, JSON.stringify(o.body));
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const [name, value] = [cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1)];
    await ctx.addCookies([{ name, value, url: BASE }, { name, value, url: `http://127.0.0.1:${PORT + 1}` }]);
    const page = await ctx.newPage();
    await page.goto(BASE);
    await page.waitForSelector('iframe.frame[src*="/tools/vscode/app/"]', { timeout: 30_000 });
    const f = page.frameLocator('iframe.frame');
    await f.locator('.monaco-workbench').waitFor({ timeout: 90_000 });
    await f.locator('.explorer-folders-view .monaco-list-row', { hasText: 'README.md' }).waitFor({ timeout: 60_000 }).catch(() => {});
    for (let i = 0; i < 30 && !fs.existsSync(MARKER); i++) await sleep(500);
    const settings = JSON.parse(fs.readFileSync(path.join(DATA, 'User', 'settings.json'), 'utf8'));
    await ctx.close();
    assert.equal(fs.existsSync(MARKER), false, 'the folderOpen task ran when the folder opened');
    assert.equal(settings['security.workspace.trust.enabled'], true, 'an older install keeps trust off');
    assert.equal(settings['task.allowAutomaticTasks'], 'off');
    assert.doesNotMatch(fs.readFileSync(path.join(REPO, 'tools', 'vscode', 'start.sh'), 'utf8'), /^[^#]*--disable-workspace-trust/m);
  });
});
