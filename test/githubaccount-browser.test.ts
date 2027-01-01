import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { CLIENT_ID, fakeGithub, USER_CODE } from './fake-github.ts';
import { freePort, tmpDir, watchPanel } from './harness.ts';
import { ownHome } from './ownhome.ts';

// GH1 · Settings → Accounts → GitHub (web/one/cards/accounts.js) on the real server (KRIYA_MODE=one, the stub master)
// with a fake GitHub (KRIYA_GITHUB_URL / KRIYA_GITHUB_API): signed out, "Sign in to GitHub" → the code and
// github.com/login/device, signed in by itself when the code is entered, the account and its repositories, Sign out
// revoking both tokens. The agent's side: the jail broker's route (/api/jail/credential) answers a session token only,
// never the panel cookie, never an untrusted worker; no MCP tool hands it out; the token is on no page, in no settings
// answer and in no log line. Light and dark screenshots of each state (KRIYA_GITHUB_SHOTS=<dir>).

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-github-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-github-${PORT}`;
const PASSWORD = 'github card password';
const SHOTS = process.env.KRIYA_GITHUB_SHOTS ?? '';
const MASTER = 'master-session-token-for-the-gh1-test-0001';
const UNTRUSTED = 'untrusted-worker-token-for-the-gh1-test-001';

let gh: Awaited<ReturnType<typeof fakeGithub>>;
let server: ChildProcess | null = null;
let out = '';
let cookie = '';
let browser: Browser;
const contexts: BrowserContext[] = [];
const errors: string[] = [];
const tokens = () => [...gh.live.keys(), ...gh.live.values(), ...gh.revoked].filter(Boolean);
const noToken = (what: string, s: string) => {
  for (const t of tokens()) assert.ok(!s.includes(t), `${what} carries a GitHub token`);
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
async function call(p: string, body?: unknown, o: { panel?: boolean; bearer?: string; cookie?: boolean } = {}) {
  const token = o.panel === false || o.bearer ? '' : ((await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '');
  const r = await fetch(BASE + p, { method: body === undefined ? 'GET' : 'POST', headers: { ...(cookie && o.cookie !== false ? { cookie } : {}), ...(token ? { 'x-upa-panel': token } : {}), ...(o.bearer ? { authorization: `Bearer ${o.bearer}` } : {}), 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), redirect: 'manual' });
  const set = r.headers.get('set-cookie');
  if (set && !o.bearer) cookie = set.split(';')[0]!;
  return { status: r.status, text: await r.text() };
}

before(async () => {
  if (skip) return;
  gh = await fakeGithub();
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  const now = new Date().toISOString();
  const worker = { id: 'gh1u', name: 'reader', task: 'read', approach: '', verification: '', folder: path.join(HOME, 'workspaces', 'gh1u'), model: 'sonnet', effort: 'low', tools: [], extraDirs: [], status: 'done', progress: [], result: { status: 'done', summary: 'x', verification: '', outputs: [] }, pending: [], briefSent: true, nudges: 0, costUsd: 0, createdAt: now, finishedAt: now, untrusted: true };
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: MASTER, configHash: null, turn: null }, 'w-gh1u': { sessionId: '00000000-0000-4000-8000-000000000001', token: UNTRUSTED, configHash: null, turn: null } }, workers: [worker] }));
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_STUB_MASTER: '1', UPA_STUB_DELAY_MS: '50', UPA_TOOLS: 'none', UPA_TMUX_SOCKET: SOCKET, KRIYA_GITHUB_URL: gh.url, KRIYA_GITHUB_API: gh.url, KRIYA_GITHUB_CLIENT_ID: CLIENT_ID, KRIYA_GITHUB_POLL_UNIT_MS: '200', KRIYA_ONE_CLI: '0' };
  for (const k of ['UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'UPA_SHARED_DIR']) delete env[k];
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

async function page(dark = false): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: dark ? 'dark' : 'light' });
  contexts.push(ctx);
  await watchPanel(ctx);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`${dark ? 'dark' : 'light'}: ${e.message}`));
  p.on('console', (m) => /Content Security Policy/i.test(m.text()) && errors.push(`CSP: ${m.text().slice(0, 160)}`));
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
  await p.addStyleTag({ content: '.k-toasts { display: none !important; } #github .qr svg { visibility: visible; }' });
  await p.waitForTimeout(150);
  await p.locator('#github').screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

test('Accounts → GitHub: signed out, the code and github.com/login/device, signed in by itself', { skip, timeout: 120_000 }, async () => {
  const p = await page();
  const dark = await page(true);
  // The category is on the settings home with its hint.
  if (SHOTS) {
    await p.goto(`${BASE}/setup#settings`);
    const tile = p.locator('a.tile[data-section=accounts]');
    await tile.waitFor();
    assert.match((await tile.textContent())!, /Accounts.*GitHub: not signed in/s);
    await p.screenshot({ path: path.join(SHOTS, 'gh1-0-settings-home-light.png') });
    await p.goto(`${BASE}/setup#settings/accounts/github`);
  }
  const card = p.locator('#github');
  await card.waitFor();
  assert.match((await card.textContent())!, /Not signed in/);
  assert.match((await card.textContent())!, /never sees the token/);
  await shot(p, 'gh1-1-signed-out-light');
  await shot(dark, 'gh1-1-signed-out-dark');

  await card.locator('[data-act=start]').click();
  await p.waitForSelector('#github [data-code]');
  assert.equal((await card.locator('[data-code]').textContent())!.trim(), USER_CODE);
  assert.equal(await card.locator('a[data-link]').getAttribute('href'), 'https://github.com/login/device');
  await p.waitForSelector('#github .qr svg');
  await shot(p, 'gh1-2-code-light');
  await dark.reload();
  await dark.waitForSelector('#github [data-code]');
  await dark.waitForSelector('#github .qr svg');
  await shot(dark, 'gh1-2-code-dark');
  // The user enters the code at GitHub: the card sees it by itself.
  gh.polls.push('token');
  await p.waitForSelector('#github .pill.ok', { timeout: 20_000 });
  const text = (await card.textContent())!;
  assert.match(text, /Asha K \(@asha-k\)/);
  assert.match(text, /2 chosen repositories of asha-k/);
  assert.match(text, /renews every 8 hours/);
  assert.match(text, /Not used yet/);
  await shot(p, 'gh1-3-signed-in-light');
  await dark.reload();
  await dark.waitForSelector('#github .pill.ok');
  await shot(dark, 'gh1-3-signed-in-dark');
  noToken('the page', await p.content());
  noToken('the dark page', await dark.content());
  assert.deepEqual(errors, []);
});

test('the routes: only the settings page signs in or out; no settings answer carries the token', { skip, timeout: 30_000 }, async () => {
  const v = await call('/api/one/accounts/github');
  assert.equal(JSON.parse(v.text).state, 'signed-in');
  noToken('GET /api/one/accounts/github', v.text);
  noToken('GET /api/one/state', (await call('/api/one/state')).text);
  assert.equal((await call('/api/one/accounts/github/signout', {}, { panel: false })).status, 403);
  assert.equal((await call('/api/one/accounts/github/start', {}, { panel: false })).status, 403);
});

test('the jail broker’s route: a session token only, never the cookie, never an untrusted worker; no MCP tool hands it out', { skip, timeout: 30_000 }, async () => {
  assert.equal((await call('/api/jail/credential', { host: 'github.com' }, { panel: false })).status, 401, 'the panel cookie is not enough');
  assert.equal((await call('/api/jail/credential', { host: 'github.com' }, { bearer: 'not-a-session' })).status, 401);
  const u = await call('/api/jail/credential', { host: 'github.com', purpose: 'git' }, { bearer: UNTRUSTED });
  assert.equal(u.status, 403);
  assert.match(u.text, /untrusted/);
  assert.equal((await call('/api/jail/credential', { host: 'gitlab.com' }, { bearer: MASTER })).status, 403);
  const ok = await call('/api/jail/credential', { host: 'github.com', purpose: 'git' }, { bearer: MASTER });
  assert.equal(ok.status, 200);
  assert.equal(JSON.parse(ok.text).password, gh.access);
  // The MCP server's tools (what the engine's model can call): nothing named for credentials or GitHub tokens.
  const r = await fetch(`${BASE}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${MASTER}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) });
  const tools = { status: r.status, text: await r.text() };
  assert.equal(tools.status, 200);
  const names: string[] = JSON.parse(tools.text).result.tools.map((x: { name: string }) => x.name);
  assert.ok(names.length > 10, 'the tool list came back');
  assert.deepEqual(names.filter((n) => /credential|github|gh_/i.test(n)), []);
  noToken('the MCP tool list', tools.text);
  // Each hand-out and refusal is in the guard's audit, without the token.
  const auditFile = path.join(HOME, 'state', 'guard-audit.jsonl');
  const audit = fs.readFileSync(auditFile, 'utf8');
  assert.match(audit, /"action":"github\.credential\.git","target":"asha-k"/);
  assert.match(audit, /"result":"refused"/);
  noToken('the guard audit', audit);
  // The card shows it was used.
  assert.ok(JSON.parse((await call('/api/one/accounts/github')).text).account.lastUsedAt);
});

test('Sign out: both tokens revoked at GitHub, the card back to "Sign in"', { skip, timeout: 60_000 }, async () => {
  const [a, r] = [gh.access, gh.refresh];
  const p = await page();
  await p.locator('#github [data-act=signout]').click();
  await p.locator('.k-dialog button:has-text("Sign out"), dialog button:has-text("Sign out")').last().click();
  await p.waitForSelector('#github [data-act=start]', { timeout: 15_000 });
  assert.deepEqual([...gh.revoked].sort(), [a, r].sort());
  assert.equal((await call('/api/jail/credential', { host: 'github.com' }, { bearer: MASTER })).status, 404);
  assert.deepEqual(errors, []);
});

test('the server’s log never holds a token', { skip }, () => {
  assert.match(out, /signed in to GitHub as asha-k/);
  noToken('the server log', out);
});
