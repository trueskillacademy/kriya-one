import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, FrameLocator, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { chooseClassic } from './welcome.ts';

// code_run / code_state end to end (VSC2: server/vscode.ts, tools/vscode/kriya-control): a real code-server through
// the canvas origin, in a Kriya One panel. The assistant opens a folder; code_state shows the active file; code_run
// opens a file at a line, toggles a breakpoint there, starts a Node debug session that stops at it, stepOver moves the
// line, nextChange in a diff editor moves the cursor; a denied command is refused with a clear message. The Settings
// card (Code & files → VS Code) light and dark. Screenshots to $SCREENSHOT_DIR when set.
// Needs Chromium and a code-server release (KRIYA_TEST_CODE_SERVER, as test/vscode-browser.test.ts). Skips without.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const CS = process.env.KRIYA_TEST_CODE_SERVER ?? '';
const skip = !CHROME ? 'needs Chromium (CHROMIUM_PATH)' : !CS || !fs.existsSync(path.join(CS, 'out', 'node', 'entry.js')) ? 'needs a code-server release (KRIYA_TEST_CODE_SERVER)' : false;
const ROOT = tmpDir('kriya-vscode-run-browser-');
const HOME = path.join(ROOT, 'agent');
const SHARED = path.join(ROOT, 'shared');
const PROJ = path.join(SHARED, 'counter');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-vscode-run-browser-${PORT}`;
const MASTER = 'vscode-run-browser-master-token';
const SHOTS = process.env.SCREENSHOT_DIR ?? '';

let server: ChildProcess;
let out = '';
let browser: Browser;
let cookie = '';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const agent = async (verb: string, args: unknown) => {
  const r = await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${MASTER}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return { status: r.status, body: (await r.json()) as any };
};
const run = (command: string, args?: unknown[]) => agent('code_run', { command, ...(args ? { args } : {}) });
const g = (args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.test', '-c', 'user.name=T', '-c', 'commit.gpgsign=false', '-C', PROJ, ...args], { encoding: 'utf8' });
const shot = async (page: Page, name: string) => SHOTS && (await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }));
const log = (what: string, body: unknown) => console.log(`${what}: ${JSON.stringify(body)}`);

async function context(scheme: 'light' | 'dark'): Promise<BrowserContext> {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: scheme });
  const [name, value] = [cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1)];
  await ctx.addCookies([{ name, value, url: BASE }, { name, value, url: `http://127.0.0.1:${PORT + 1}` }]);
  return ctx;
}

async function openPanel(ctx: BrowserContext, at = '/') {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.goto(BASE + at);
  if (at === '/') await page.waitForSelector('#btn-more');
  await page.evaluate(() => localStorage.setItem('upa.clicker.seen', '1'));
  return page;
}

async function vscodeFrame(page: Page): Promise<FrameLocator> {
  await page.waitForSelector('iframe.frame[src*="/tools/vscode/app/"]', { timeout: 30_000 });
  const f = page.frameLocator('iframe.frame');
  await f.locator('.monaco-workbench').waitFor({ timeout: 90_000 });
  return f;
}

/** The user trusts the folder in VS Code (workspace trust is on since red team 0.4.11 M2): its trust page, Trust. */
async function trustFolder(f: FrameLocator) {
  // (Trust is kept by code-server for this folder: a second browser finds it trusted.)
  for (let i = 0; i < 20 && (await agent('code_state', {})).status !== 200; i++) await new Promise((r) => setTimeout(r, 250));
  if ((await agent('code_state', {})).body.trusted === true) return;
  await run('workbench.trust.manage');
  const btn = f.locator('.workspace-trust-editor .workspace-trust-buttons-row .monaco-button', { hasText: /^Trust$/ }).first();
  await btn.waitFor({ timeout: 20_000 });
  await btn.click();
  for (let i = 0; i < 50 && (await agent('code_state', {})).body.trusted !== true; i++) await new Promise((r) => setTimeout(r, 200));
}

// A Node program to debug, committed; then diff.js changed in two places far apart (two changes to walk).
const APP = ['let total = 0;', 'for (let i = 1; i <= 3; i++) {', '  total += i;', '  console.log("step", i, total);', '}', 'console.log("done", total);', ''].join('\n');
const DIFF_OLD = Array.from({ length: 40 }, (_, i) => `const line${i + 1} = ${i + 1};`).join('\n') + '\n';
const DIFF_NEW = DIFF_OLD.replace('const line5 = 5;', 'const line5 = 500; // changed').replace('const line30 = 30;', 'const line30 = 3000; // changed');

before(async () => {
  if (skip) return;
  const ext = path.join(CS, 'lib', 'vscode', 'extensions', 'kriya-control');
  fs.rmSync(ext, { recursive: true, force: true });
  fs.cpSync(path.join(REPO, 'tools', 'vscode', 'kriya-control'), ext, { recursive: true });
  fs.mkdirSync(PROJ, { recursive: true });
  fs.writeFileSync(path.join(PROJ, 'app.js'), APP);
  fs.writeFileSync(path.join(PROJ, 'diff.js'), DIFF_OLD);
  g(['init', '-q', '-b', 'main']);
  g(['add', '-A']);
  g(['commit', '-qm', 'first']);
  fs.writeFileSync(path.join(PROJ, 'diff.js'), DIFF_NEW);
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: MASTER, configHash: null, turn: null } } }));
  fs.writeFileSync(path.join(HOME, 'state', 'chat.jsonl'), JSON.stringify({ id: 'm-seed', ts: new Date().toISOString(), role: 'assistant', text: 'Ready.' }) + '\n');
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_') && !k.startsWith('LP_') && k !== 'KRIYA_DATA'));
  Object.assign(env, {
    KRIYA_MODE: 'one', UPA_HOME: HOME, UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'vscode', UPA_TMUX_SOCKET: SOCKET,
    UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_SHARED_DIR: SHARED, UPA_FILE_ROOTS: SHARED, KRIYA_HOST_DIST: path.join(ROOT, 'dist'),
    KRIYA_CODE_SERVER_DIR: CS, KRIYA_VSCODE_DATA: path.join(ROOT, 'vscode-data'), HOME: path.join(ROOT, 'home'), UPA_VSCODE_WAIT_MS: '60000',
  });
  fs.mkdirSync(env.HOME!, { recursive: true });
  chooseClassic(HOME); // / is Classic, whose canvas this looks at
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
  const r = await api('/api/one/setup/password', { code, password: 'kriya vscode run browser password' });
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

describe('code_run and code_state in a real VS Code', { skip }, () => {
  test('state, open at a line, breakpoint, a Node debug session stops there, stepOver, diff nextChange, a denied command', { timeout: 400_000 }, async () => {
    const appJs = path.join(fs.realpathSync(PROJ), 'app.js');
    const diffJs = path.join(fs.realpathSync(PROJ), 'diff.js');
    // Before VS Code is on the canvas: said plainly.
    const none = await agent('code_state', {});
    log('code_state before code_open', none);
    assert.equal(none.status, 409);
    assert.match(none.body.error, /not open on the canvas: code_open/);

    const ctx = await context('light');
    const page = await openPanel(ctx);
    const o = await agent('code_open', { file: appJs, line: 2 });
    assert.equal(o.status, 200, JSON.stringify(o.body));
    const f = await vscodeFrame(page);
    assert.equal(o.body.delivery, 'done', JSON.stringify(o.body));

    // code_state: the folder and the active file.
    const s1 = await agent('code_state', {});
    log('code_state', { ...s1.body, tabs: s1.body.tabs?.length });
    assert.equal(s1.status, 200, JSON.stringify(s1.body));
    assert.equal(s1.body.running, true);
    assert.deepEqual(s1.body.folders, [fs.realpathSync(PROJ)]);
    assert.equal(s1.body.active_editor.file, appJs);
    assert.equal(s1.body.active_editor.language, 'javascript');
    assert.equal(s1.body.active_editor.line, 2);
    assert.equal(s1.body.diff_editor, null);
    assert.equal(s1.body.debug, null);

    // code_run: open at line 3, toggle a breakpoint at the cursor.
    const rv = await run('kriya.reveal', [{ file: appJs, line: 3 }]);
    log('kriya.reveal', rv.body);
    assert.equal(rv.status, 200, JSON.stringify(rv.body));
    assert.equal(rv.body.now.editor, `${appJs}:3`);
    await f.locator('.statusbar', { hasText: 'Ln 3' }).waitFor({ timeout: 15_000 });
    const tb = await run('editor.debug.action.toggleBreakpoint');
    log('toggleBreakpoint', tb.body);
    assert.equal(tb.status, 200, JSON.stringify(tb.body));
    const s2 = await agent('code_state', {});
    assert.deepEqual(s2.body.breakpoints, [{ file: appJs, line: 3, enabled: true }]);
    await f.locator('.codicon-debug-breakpoint').first().waitFor({ timeout: 15_000 });

    // Restricted Mode (an untrusted folder): no debugging, and the trust page opens for the user.
    assert.equal(s1.body.trusted, false, 'a folder opens untrusted');
    const nd = await run('kriya.debug', [{ program: appJs }]);
    assert.equal(nd.status >= 400, true, JSON.stringify(nd.body));
    assert.match(JSON.stringify(nd.body), /Restricted Mode/);
    await trustFolder(f);

    // A Node debug session stops at the breakpoint.
    const d = await run('kriya.debug', [{ program: appJs }]);
    log('kriya.debug', d.body);
    assert.equal(d.status, 200, JSON.stringify(d.body));
    assert.equal(d.body.result.started, true);
    assert.equal(d.body.result.debug.stopped, true, JSON.stringify(d.body));
    assert.equal(d.body.result.debug.frame.file, appJs);
    assert.equal(d.body.result.debug.frame.line, 3);
    assert.match(d.body.now.debug, new RegExp(`stopped at ${appJs.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}:3 \\(breakpoint\\)`));
    await sleep(1500);
    await shot(page, 'vscode-run-debug-stopped-light');

    // stepOver: line 3 → 4.
    const st = await run('workbench.action.debug.stepOver');
    log('stepOver', st.body);
    assert.equal(st.status, 200, JSON.stringify(st.body));
    assert.match(st.body.now.debug, /app\.js:4 \(step\)/);
    const s3 = await agent('code_state', {});
    log('code_state while stopped', s3.body.debug);
    assert.equal(s3.body.debug.stopped, true);
    assert.equal(s3.body.debug.frame.line, 4);
    // continue: back at the breakpoint (the next iteration).
    const c = await run('workbench.action.debug.continue');
    log('continue', c.body);
    assert.match(c.body.now.debug, /app\.js:3 \(breakpoint\)/);
    const stop = await run('workbench.action.debug.stop');
    log('stop', stop.body);
    assert.equal(stop.status, 200);
    await run('kriya.breakpoint', [{ file: appJs, line: 3, on: false }]);
    for (let i = 0; i < 25 && (await agent('code_state', {})).body.debug; i++) await sleep(200);
    assert.equal((await agent('code_state', {})).body.debug, null, 'the session ended');

    // A diff: code_diff on diff.js, then nextChange walks its two changes (lines 5 and 30).
    const df = await agent('code_diff', { file: diffJs });
    assert.equal(df.body.delivery, 'done', JSON.stringify(df.body));
    await f.locator('.monaco-diff-editor').first().waitFor({ timeout: 30_000 });
    await sleep(1500);
    const s4 = await agent('code_state', {});
    log('code_state with the diff', { diff_editor: s4.body.diff_editor, active_editor: s4.body.active_editor });
    assert.equal(s4.body.diff_editor.kind, 'diff');
    assert.equal(s4.body.diff_editor.file, diffJs);
    // VS Code opens a diff at its first change (line 5); nextChange moves to the second, previousChange back.
    assert.equal(s4.body.active_editor.file, diffJs);
    assert.equal(s4.body.active_editor.line, 5);
    const lineOf = (b: any) => Number(String(b.now.editor).split(':').pop());
    const n1 = await run('workbench.action.compareEditor.nextChange');
    log('nextChange', n1.body);
    assert.equal(n1.status, 200, JSON.stringify(n1.body));
    assert.equal(lineOf(n1.body), 30);
    await f.locator('.statusbar', { hasText: 'Ln 30' }).waitFor({ timeout: 15_000 });
    const p1 = await run('workbench.action.compareEditor.previousChange');
    log('previousChange', p1.body);
    assert.equal(lineOf(p1.body), 5);
    const n2 = await run('workbench.action.compareEditor.nextChange');
    log('nextChange', n2.body);
    assert.equal(lineOf(n2.body), 30);
    assert.equal((await agent('code_state', {})).body.active_editor.line, 30);
    await shot(page, 'vscode-run-diff-light');

    // Denied: typing into the terminal (setting off), installing an extension; an unknown command says so.
    const den = await run('workbench.action.terminal.sendSequence', [{ text: 'echo hi\r' }]);
    log('denied sendSequence', den);
    assert.equal(den.status, 403);
    assert.match(den.body.error, /types into VS Code's terminal: refused while the setting "Let the assistant type into VS Code's terminal" is off/);
    const den2 = await run('workbench.extensions.installExtension', ['some.extension']);
    log('denied installExtension', den2);
    assert.equal(den2.status, 403);
    assert.match(den2.body.error, /is refused: installing, removing/);
    const unk = await run('no.such.command');
    log('unknown command', unk);
    assert.equal(unk.status, 422);
    assert.match(unk.body.error, /there is no command "no\.such\.command"/);
    // A terminal opens without the setting.
    const tn = await run('workbench.action.terminal.new');
    assert.equal(tn.status, 200, JSON.stringify(tn.body));
    await ctx.close();
  });

  test('Settings → Code & files → VS Code: the terminal switch (light and dark); on, the assistant types into VS Code’s terminal', { timeout: 200_000 }, async () => {
    const typed = path.join(PROJ, 'typed.txt');
    for (const scheme of ['light', 'dark'] as const) {
      const ctx = await context(scheme);
      const panel = scheme === 'light' ? await openPanel(ctx) : null;
      const vf = panel ? await vscodeFrame(panel) : null;
      const page = await openPanel(ctx, '/setup#settings/code/vscode');
      const card = page.locator('#vscode-bridge');
      await card.locator('input[name=vscode-terminal-typing]').waitFor({ timeout: 30_000 });
      assert.equal(await card.locator('input[name=vscode-terminal-typing]').isChecked(), false, 'off by default');
      await card.scrollIntoViewIfNeeded();
      await sleep(500);
      if (SHOTS) await card.screenshot({ path: path.join(SHOTS, `vscode-run-settings-${scheme}.png`) });
      if (scheme === 'light') {
        assert.equal((await run('workbench.action.terminal.sendSequence', [{ text: 'echo no > typed.txt\r' }])).status, 403);
        await card.locator('input[name=vscode-terminal-typing]').check();
        await card.locator('.msg', { hasText: 'On: the assistant may type' }).waitFor();
        if (SHOTS) await card.screenshot({ path: path.join(SHOTS, 'vscode-run-settings-on-light.png') });
        // Now the assistant may type into the terminal: a new one, then a command in it.
        const tn = await run('workbench.action.terminal.new');
        log('terminal.new', tn.body);
        assert.equal(tn.status, 200, JSON.stringify(tn.body));
        // Restricted Mode (red team 0.4.11 M2): a terminal runs code, so VS Code asks the user to trust the folder first.
        const trust = vf!.locator('.monaco-dialog-box .monaco-button', { hasText: 'Trust Folder & Continue' });
        await trust.waitFor({ timeout: 20_000 });
        await trust.click();
        await sleep(2500); // the shell starts
        const ok = await run('workbench.action.terminal.sendSequence', [{ text: 'echo typed-by-kriya > typed.txt\r' }]);
        log('sendSequence with the setting on', ok);
        assert.equal(ok.status, 200, JSON.stringify(ok.body));
        for (let i = 0; i < 50 && !fs.existsSync(typed); i++) await sleep(200);
        assert.equal(fs.readFileSync(typed, 'utf8').trim(), 'typed-by-kriya');
        await card.locator('input[name=vscode-terminal-typing]').uncheck();
        await card.locator('.msg', { hasText: 'Off' }).waitFor();
        assert.equal((await run('workbench.action.terminal.sendSequence', [{ text: 'echo again > typed.txt\r' }])).status, 403, 'off again');
      }
      await ctx.close();
    }
  });
});
