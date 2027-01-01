import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { fakeGithub } from './fake-github.ts';
import { freePort, tmpDir, watchPanel } from './harness.ts';
import { ownHome } from './ownhome.ts';

// GH2 · Settings → Accounts → GitHub with GitHub CLI (web/one/cards/accounts.js, server/githubaccount.ts) on the real
// server (KRIYA_MODE=one, the stub master) with a fake gh (test/fake-gh.sh: gh 2.45's own output) and a fake GitHub for
// the revoke call. No Client ID anywhere: the card signs in with GitHub CLI by default. Signed out → the code with Copy,
// "Open GitHub" and a QR code → signed in by itself, its permissions; the jail broker's route gets gh's token
// (server-side `gh auth token`); the token is in no page, settings answer, MCP tool list, audit or log line; Sign out
// = gh auth logout + revoked; a `gh auth login` from the Developer terminal is offered and taken on a click; the
// host-workers line (no per-machine switch: the machine's own login first, else this sign-in). Light and dark screenshots
// (KRIYA_GITHUB_SHOTS=<dir>).

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-github-gh-');
const HOME = path.join(ROOT, 'agent');
const TERM_HOME = path.join(ROOT, 'terminal-home');
const BIN = path.join(ROOT, 'bin');
const CTL = path.join(BIN, 'ctl');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-github-gh-${PORT}`;
const PASSWORD = 'github cli card password';
const SHOTS = process.env.KRIYA_GITHUB_SHOTS ?? '';
const MASTER = 'master-session-token-for-the-gh2-test-0001';
const UNTRUSTED = 'untrusted-worker-token-for-the-gh2-test-001';
const TOKEN = 'gho_FakeDeviceFlowTokenGH2Browser00000001';
const TERM_TOKEN = 'gho_FakeTerminalTokenGH2Browser000000002';

let gh: Awaited<ReturnType<typeof fakeGithub>>;
let server: ChildProcess | null = null;
let out = '';
let cookie = '';
let browser: Browser;
const contexts: BrowserContext[] = [];
const errors: string[] = [];
const noToken = (what: string, s: string) => {
  for (const t of [TOKEN, TERM_TOKEN]) assert.ok(!s.includes(t), `${what} carries a GitHub token`);
};

function navigate(p: string): Promise<string> {
  return new Promise((resolve, reject) =>
    http.get(BASE + p, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(cookie ? { cookie } : {}) } }, (r) => {
      let s = '';
      r.setEncoding('utf8');
      r.on('data', (c) => (s += c));
      r.on('end', () => resolve(s));
    }).on('error', reject));
}
async function call(p: string, body?: unknown, o: { panel?: boolean; bearer?: string } = {}) {
  const token = o.panel === false || o.bearer ? '' : ((await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '');
  const r = await fetch(BASE + p, { method: body === undefined ? 'GET' : 'POST', headers: { ...(cookie && !o.bearer ? { cookie } : {}), ...(token ? { 'x-upa-panel': token } : {}), ...(o.bearer ? { authorization: `Bearer ${o.bearer}` } : {}), 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), redirect: 'manual' });
  const set = r.headers.get('set-cookie');
  if (set && !o.bearer) cookie = set.split(';')[0]!;
  return { status: r.status, text: await r.text() };
}

before(async () => {
  if (skip) return;
  fs.mkdirSync(CTL, { recursive: true });
  fs.copyFileSync(path.join(import.meta.dirname, 'fake-gh.sh'), path.join(BIN, 'gh'));
  fs.chmodSync(path.join(BIN, 'gh'), 0o755);
  fs.writeFileSync(path.join(CTL, 'token'), TOKEN);
  fs.writeFileSync(path.join(CTL, 'logins'), `${TERM_TOKEN} dev-term\n`);
  gh = await fakeGithub();
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  const now = new Date().toISOString();
  const worker = { id: 'gh2u', name: 'reader', task: 'read', approach: '', verification: '', folder: path.join(HOME, 'workspaces', 'gh2u'), model: 'sonnet', effort: 'low', tools: [], extraDirs: [], status: 'done', progress: [], result: { status: 'done', summary: 'x', verification: '', outputs: [] }, pending: [], briefSent: true, nudges: 0, costUsd: 0, createdAt: now, finishedAt: now, untrusted: true };
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: MASTER, configHash: null, turn: null }, 'w-gh2u': { sessionId: '00000000-0000-4000-8000-000000000001', token: UNTRUSTED, configHash: null, turn: null } }, workers: [worker] }));
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_STUB_MASTER: '1', UPA_STUB_DELAY_MS: '50', UPA_TOOLS: 'none', UPA_TMUX_SOCKET: SOCKET, KRIYA_GITHUB_URL: gh.url, KRIYA_GITHUB_API: gh.url, KRIYA_GH_BIN: path.join(BIN, 'gh'), KRIYA_TERMINAL_HOME: TERM_HOME, KRIYA_ONE_CLI: '0', GH_TOKEN: 'gho_ServerEnvTokenMustNotReachGh00000003' };
  for (const k of ['UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'UPA_SHARED_DIR', 'KRIYA_GITHUB_CLIENT_ID', 'KRIYA_GITHUB_APP', 'UPA_SESSION_USER']) delete env[k];
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
    server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([\w-]+)/)?.[1];
  assert.ok(code, 'the setup code in the log');
  assert.ok((await call('/api/one/setup/password', { code, password: PASSWORD })).status < 300);
  assert.ok((await call('/api/one/brand', { name: 'Asha', org: 'Acme Bakes' })).status < 300);
  assert.ok((await call('/api/one/setup/finish', {})).status < 300);
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
});

after(async () => {
  for (const c of contexts) await c.close().catch(() => {});
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  await gh?.close();
  fs.rmSync(ROOT, { recursive: true, force: true });
});

const MACHINES = { machines: [{ id: 'm-build', label: 'build-box', online: true }, { id: 'm-mac', label: 'Asha’s Mac', online: false }] };

async function page(dark = false): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 1100 }, colorScheme: dark ? 'dark' : 'light' });
  contexts.push(ctx);
  await watchPanel(ctx);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`${dark ? 'dark' : 'light'}: ${e.message}`));
  p.on('console', (m) => /Content Security Policy/i.test(m.text()) && errors.push(`CSP: ${m.text().slice(0, 160)}`));
  // Two joined machines (the hosts module's real list is empty here): the card shows the host-workers line.
  await p.route('**/api/one/machines', (r) => (r.request().method() === 'GET' ? r.fulfill({ json: MACHINES }) : r.fallback()));
  await p.goto(`${BASE}/login`);
  await p.fill('input[type=password]', PASSWORD);
  await p.press('input[type=password]', 'Enter');
  await p.waitForURL((u) => !u.pathname.startsWith('/login'));
  await p.goto(`${BASE}/setup#settings/accounts/github`);
  await p.locator('#github').waitFor();
  return p;
}
async function shot(p: Page, name: string) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await p.addStyleTag({ content: '.k-toasts { display: none !important; }' });
  await p.waitForTimeout(200);
  await p.locator('#github').screenshot({ path: path.join(SHOTS, `${name}.png`) });
}
const card = (p: Page) => p.locator('#github');

test('GitHub CLI by default: signed out, the code with Copy, Open GitHub and a QR code, signed in by itself', { skip, timeout: 120_000 }, async () => {
  const p = await page();
  const dark = await page(true);
  const text = (await card(p).textContent())!;
  assert.match(text, /Not signed in/);
  assert.match(text, /Signs in with GitHub CLI \(GitHub’s own app\)\. Kriya keeps the sign-in on this computer\. The assistant can use git and gh with it; it never sees the token\./);
  assert.match(text, /Fewer permissions/);
  assert.doesNotMatch(text, /isn’t set up/, 'no “not set up yet” state');
  await shot(p, 'gh2-1-signed-out-light');
  await shot(dark, 'gh2-1-signed-out-dark');

  // NAT-GH1: while the server downloads GitHub CLI (no gh on this computer yet) the card says so, button held.
  await p.route('**/api/one/accounts/github', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const orig = await route.fetch();
    await route.fulfill({ response: orig, json: { ...(await orig.json()), preparing: true } });
  });
  await p.reload();
  await p.waitForSelector('#github [data-gh-preparing]');
  assert.equal((await card(p).locator('[data-act=start]').textContent())!.trim(), 'Preparing GitHub sign-in…');
  assert.equal(await card(p).locator('[data-act=start]').isDisabled(), true);
  await shot(p, 'gh2-0-preparing-light');
  await p.unroute('**/api/one/accounts/github');
  await p.reload();
  await p.waitForSelector('#github [data-act=start]:not([disabled])');

  await card(p).locator('[data-act=start]').click();
  await p.waitForSelector('#github [data-code]');
  assert.equal((await card(p).locator('[data-code]').textContent())!.trim(), 'WDJB-MJHT');
  assert.equal(await card(p).locator('a[data-link]').getAttribute('href'), 'https://github.com/login/device');
  assert.match((await card(p).locator('a[data-link]').textContent())!, /Open GitHub/);
  assert.ok(await card(p).locator('button:has-text("Copy")').count());
  await p.waitForSelector('#github .qr svg');
  await shot(p, 'gh2-2-code-light');
  await dark.reload();
  await dark.waitForSelector('#github [data-code]');
  await dark.waitForSelector('#github .qr svg');
  await shot(dark, 'gh2-2-code-dark');
  const run = fs.readFileSync(path.join(CTL, 'calls.log'), 'utf8').trim().split('\n').at(-1)!;
  assert.match(run, new RegExp(`^${process.getuid!()} GH_CONFIG_DIR=${HOME}/\\.one/gh HOME=\\S+ GH_TOKEN= :: auth login --hostname github\\.com --git-protocol https --web`), `gh ran as the server, in its private folder, without the server's GH_TOKEN: ${run}`);
  // The user authorises on GitHub: gh finishes, the card sees it by itself.
  fs.writeFileSync(path.join(CTL, 'approve'), '');
  await p.waitForSelector('#github .pill.ok', { timeout: 20_000 });
  const signed = (await card(p).textContent())!;
  assert.match(signed, /Asha K \(@asha-k\)/);
  assert.match(signed, /your repositories \(read and push\)/);
  assert.match(signed, /Signed in withGitHub CLI/);
  assert.match(signed, /Not used yet/);
  await shot(p, 'gh2-3-signed-in-light');
  await dark.reload();
  await dark.waitForSelector('#github .pill.ok');
  await shot(dark, 'gh2-3-signed-in-dark');
  assert.equal(fs.statSync(path.join(HOME, '.one', 'gh')).mode & 0o777, 0o700);
  noToken('the page', await p.content());
  noToken('the dark page', await dark.content());
  assert.deepEqual(errors, []);
});

test('the jail broker gets gh’s token server-side; no answer, tool list, audit or log carries it', { skip, timeout: 30_000 }, async () => {
  const v = await call('/api/one/accounts/github');
  assert.equal(JSON.parse(v.text).state, 'signed-in');
  noToken('GET /api/one/accounts/github', v.text);
  noToken('GET /api/one/state', (await call('/api/one/state')).text);
  assert.equal((await call('/api/one/accounts/github/start', {}, { panel: false })).status, 403, 'only the settings page');
  assert.equal((await call('/api/one/accounts/github/import', {}, { panel: false })).status, 403);
  assert.equal((await call('/api/jail/credential', { host: 'github.com' }, { panel: false })).status, 401, 'the panel cookie is not enough');
  const u = await call('/api/jail/credential', { host: 'github.com', purpose: 'git' }, { bearer: UNTRUSTED });
  assert.equal(u.status, 403);
  assert.equal((await call('/api/jail/credential', { host: 'gitlab.com' }, { bearer: MASTER })).status, 403);
  const ok = await call('/api/jail/credential', { host: 'github.com', purpose: 'git' }, { bearer: MASTER });
  assert.equal(ok.status, 200);
  assert.equal(JSON.parse(ok.text).password, TOKEN, 'gh auth token, from the server’s private folder');
  assert.match(fs.readFileSync(path.join(CTL, 'calls.log'), 'utf8'), /GH_CONFIG_DIR=\S+\/\.one\/gh .*:: auth token --hostname github\.com$/m);
  const r = await fetch(`${BASE}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${MASTER}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) });
  const tools = await r.text();
  const names: string[] = JSON.parse(tools).result.tools.map((x: { name: string }) => x.name);
  assert.deepEqual(names.filter((n) => /credential|github|gh_/i.test(n)), []);
  noToken('the MCP tool list', tools);
  const audit = fs.readFileSync(path.join(HOME, 'state', 'guard-audit.jsonl'), 'utf8');
  assert.match(audit, /"action":"github\.credential\.git","target":"asha-k"/);
  noToken('the guard audit', audit);
  noToken('gh’s command lines', fs.readFileSync(path.join(CTL, 'calls.log'), 'utf8'));
  assert.ok(!fs.readFileSync(path.join(CTL, 'calls.log'), 'utf8').includes('GH_TOKEN=set'), 'no gh run got the server’s GH_TOKEN');
  // The per-machine switch is gone (GH2b): its route doesn't exist.
  assert.notEqual((await call('/api/one/machines/m-build/github-own-login', { on: true })).status, 200);
});

test('Sign out: gh auth logout, revoked at GitHub, the private folder gone', { skip, timeout: 60_000 }, async () => {
  const p = await page();
  await card(p).locator('[data-act=signout]').click();
  await p.locator('.k-dialog button:has-text("Sign out"), dialog button:has-text("Sign out")').last().click();
  await p.waitForSelector('#github [data-act=start]', { timeout: 15_000 });
  assert.match((await card(p).textContent())!, /GitHub → Settings → Applications/);
  assert.ok(gh.revoked.includes(TOKEN), 'revoked at GitHub');
  assert.match(fs.readFileSync(path.join(CTL, 'calls.log'), 'utf8'), /:: auth logout --hostname github\.com$/m);
  assert.ok(!fs.existsSync(path.join(HOME, '.one', 'gh')));
  assert.equal((await call('/api/jail/credential', { host: 'github.com' }, { bearer: MASTER })).status, 404);
  assert.deepEqual(errors, []);
});

test('a gh sign-in from the Developer terminal: offered, taken on a click; the host-workers line, no switch', { skip, timeout: 60_000 }, async () => {
  fs.mkdirSync(path.join(TERM_HOME, '.config', 'gh'), { recursive: true });
  fs.writeFileSync(path.join(TERM_HOME, '.config', 'gh', 'hosts.yml'), `github.com:\n    oauth_token: ${TERM_TOKEN}\n    user: dev-term\n    git_protocol: https\n    scopes: 'gist', 'read:org', 'repo'\n`, { mode: 0o600 });
  await new Promise((r) => setTimeout(r, 3_500)); // the server looks again after 3 s
  const p = await page();
  const dark = await page(true);
  await p.waitForSelector('#github [data-act=import]');
  await dark.waitForSelector('#github [data-act=import]');
  await p.waitForSelector('#github [data-key=hosts]');
  await dark.waitForSelector('#github [data-key=hosts]');
  assert.match((await card(p).textContent())!, /GitHub CLI is signed in as @dev-term in the Developer terminal/);
  noToken('the offer', await p.content());
  await shot(p, 'gh2-4-import-offer-light');
  await shot(dark, 'gh2-4-import-offer-dark');
  await card(p).locator('[data-act=import]').click();
  await p.waitForSelector('#github .pill.ok', { timeout: 15_000 });
  assert.match((await card(p).textContent())!, /@dev-term/);
  assert.match((await card(p).textContent())!, /GitHub CLI, from the Developer terminal/);
  const ok = await call('/api/jail/credential', { host: 'github.com', purpose: 'git' }, { bearer: MASTER });
  assert.equal(JSON.parse(ok.text).password, TERM_TOKEN, 'workers now use the terminal’s sign-in');
  // No switch (GH2b): one line says which login host workers use.
  assert.equal(await card(p).locator('[data-key=hosts] [role=switch]').count(), 0);
  assert.match((await card(p).locator('[data-key=hosts]').textContent())!, /use the machine’s own GitHub login if it has one, otherwise this sign-in/);
  await shot(p, 'gh2-5-machine-switch-light');
  await dark.reload();
  await dark.waitForSelector('#github [data-key=hosts]');
  await shot(dark, 'gh2-5-machine-switch-dark');
  noToken('the page', await p.content());
  assert.deepEqual(errors, []);
});

test('the server’s log never holds a token', { skip }, () => {
  assert.match(out, /signed in to GitHub as asha-k \(GitHub CLI\)/);
  assert.match(out, /signed in to GitHub as dev-term \(GitHub CLI, from the Developer terminal\)/);
  noToken('the server log', out);
});
