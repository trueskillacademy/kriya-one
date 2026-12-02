import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { tmpDir } from './harness.ts';

// Kriya One's vault (KRIYA_MODE=one, server/onevault.ts) end to end in-process, against a real headless Chromium as
// the web-browser tool runs it, with NO launchpad: the entries saved through onevault (as Settings → Vault does), and
// the verbs the tool calls (vault_list, vault_fill, vault_check, vault_http_auth, otp_fill source totp) answered by
// the same agent-side code as under the launchpad. The value lands in the page and nowhere else: not in the verbs'
// answers, any file under the agent's home (the vault itself is sealed), the server's log, or the audit.

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;

const HOME = tmpDir('kriya-onevault-b-');
const STATE = path.join(HOME, 'tool-data', 'web-browser');
const USER = 'asha.k';
const SECRET = `S3cret-${Math.random().toString(36).slice(2, 10)}-fake`;
const MESSAGE = `blue lotus ${Math.random().toString(36).slice(2, 8)}`;
const TOTP_KEY = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

// A login page (form), a page that shows the secure access message, and an HTTP Basic login under /basic.
const site = http.createServer((req, res) => {
  if (req.url?.startsWith('/basic')) {
    const want = `Basic ${Buffer.from(`${USER}:${SECRET}`).toString('base64')}`;
    if (req.headers.authorization !== want) return void res.writeHead(401, { 'www-authenticate': 'Basic realm="portal"', 'content-type': 'text/html' }).end('<!doctype html><title>401</title>login needed');
    return void res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>In</title><p id="in">welcome</p>');
  }
  res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><title>Portal</title><form><input id="user" name="user"><input id="pw" type="password" name="password"><input id="otp" name="otp" inputmode="numeric"></form>
    <p>Your secure access message: <b id="msg">${MESSAGE.toUpperCase()}</b></p><p id="other">Something else</p>`);
});

let chrome: ChildProcess | null = null;
let port = 0;
let sitePort = 0;
let verbs: typeof import('../server/verbs.ts');
let canvas: typeof import('../server/canvas.ts');
let store: typeof import('../server/store.ts').store;
let vault: typeof import('../server/onevault.ts');
const logs: string[] = [];
const master = { session: 'master', role: 'master' as const, workerId: null };

async function onPage(id: string, method: string, params: Record<string, unknown> = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/devtools/page/${id}`);
  await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
  const out = await new Promise<any>((r) => {
    ws.onmessage = (e) => r(JSON.parse(String(e.data)));
    ws.send(JSON.stringify({ id: 1, method, params }));
  });
  ws.close();
  return out.result;
}
const evalIn = async (id: string, expression: string) => (await onPage(id, 'Runtime.evaluate', { expression, returnByValue: true })).result.value;

async function newTab(url: string) {
  const t = (await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json()) as { id: string };
  await onPage(t.id, 'Page.navigate', { url });
  for (let i = 0; i < 50 && (await evalIn(t.id, 'document.readyState')) !== 'complete'; i++) await new Promise((x) => setTimeout(x, 100));
  await onPage(t.id, 'Page.bringToFront');
  return t.id;
}

before(async () => {
  if (skip) return;
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', r));
  sitePort = (site.address() as AddressInfo).port;
  fs.mkdirSync(path.join(STATE, 'profile'), { recursive: true });
  // --password-store=basic: else Chromium asks the desktop's keyring over D-Bus on the first navigation, and where
  // a session bus is there but no keyring answers (a dev machine over ssh) that takes D-Bus's 25 s timeout.
  chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', '--password-store=basic', `--user-data-dir=${path.join(STATE, 'profile')}`, '--host-resolver-rules=MAP *.example.test 127.0.0.1', '--no-first-run', '--no-default-browser-check', '--no-sandbox', 'about:blank'], { stdio: 'ignore' });
  const f = path.join(STATE, 'profile', 'DevToolsActivePort');
  for (let i = 0; i < 100 && !fs.existsSync(f); i++) await new Promise((r) => setTimeout(r, 100));
  port = Number(fs.readFileSync(f, 'utf8').split('\n')[0]);
  for (const k of ['UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN']) delete process.env[k];
  Object.assign(process.env, { KRIYA_MODE: 'one', UPA_HOME: HOME, UPA_VAULT_APPROVAL_WAIT_MS: '5000' });
  for (const k of ['log', 'error', 'warn'] as const) {
    const orig = console[k];
    console[k] = (...a: unknown[]) => (logs.push(a.map(String).join(' ')), orig(...a));
  }
  const one = await import('../server/one.ts');
  one.init();
  verbs = await import('../server/verbs.ts');
  canvas = await import('../server/canvas.ts');
  store = (await import('../server/store.ts')).store;
  vault = await import('../server/onevault.ts');
  const bus = (await import('../server/bus.ts')).bus;
  store.load();
  // The user approves whatever is asked, a moment later.
  bus.on('event', (e) => {
    const a = e.type === 'approval' ? (e.approval as { id: string; status: string }) : null;
    if (a?.status === 'pending') setTimeout(() => canvas.decide(a.id, 'approve', null), 200);
  });
  // As Settings → Vault saves them.
  vault.create({ name: 'Portal', domains: 'portal.example.test', fields: [{ label: 'Username', value: USER }, { label: 'Password', value: SECRET }, { label: 'Message', value: MESSAGE }, { label: '2FA', type: 'totp', value: TOTP_KEY }] });
});

after(() => {
  chrome?.kill('SIGKILL');
  site.close();
});

/** Every file under the agent's home (the sealed vault included), minus Chromium's own profile, as one string. */
function agentFiles() {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (p.startsWith(path.join(STATE, 'profile'))) continue;
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out.push(fs.readFileSync(p, 'latin1'));
    }
  };
  walk(HOME);
  return out.join('\n');
}
const results: unknown[] = [];
const call = async (verb: string, args: Record<string, unknown>, who = master) => {
  const r = await verbs.callVerb(verb, args, who, 'rest');
  results.push(r);
  return r as any;
};

test('the tool sees names and labels only', { skip }, async () => {
  const r = await call('vault_list', {});
  assert.deepEqual(r.entries, [{ name: 'Portal', fields: ['Username', 'Password', 'Message', '2FA'], sites: ['portal.example.test'], scope: 'personal', totp: ['2FA'] }]);
});

test('browser_fill_secret logs in: typed into the page; the first use asks once per session', { skip }, async () => {
  const tab = await newTab(`http://portal.example.test:${sitePort}/`);
  await evalIn(tab, "document.getElementById('user').focus()");
  assert.equal((await call('vault_fill', { entry: 'Portal', field: 'Username', target_id: tab })).text, 'filled Username of Portal (masked on screen)');
  await evalIn(tab, "document.getElementById('pw').focus()");
  assert.deepEqual(await call('vault_fill', { entry: 'portal', field: 'password', target_id: tab }), { ok: true, text: 'filled Password of Portal' });
  assert.equal(await evalIn(tab, "document.getElementById('user').value"), USER);
  assert.equal(await evalIn(tab, "document.getElementById('pw').value"), SECRET);
  assert.equal(store.state.approvals.filter((a) => a.title.startsWith('Use Portal')).length, 1, 'one approval for the session and entry');
  assert.deepEqual(vault.auditLog().filter((r) => r.result === 'typed').map((r) => [r.field, r.host]), [['Password', 'portal.example.test'], ['Username', 'portal.example.test']]);
});

test('another site is refused before anything is asked or typed', { skip }, async () => {
  const tab = await newTab(`http://evil.example.test:${sitePort}/`);
  await evalIn(tab, "document.getElementById('pw').focus()");
  const asked = store.state.approvals.length;
  await assert.rejects(verbs.callVerb('vault_fill', { entry: 'Portal', field: 'Password', target_id: tab }, master, 'rest'), (e: any) => e.status === 403 && /not one of/.test(e.message));
  assert.equal(await evalIn(tab, "document.getElementById('pw').value"), '');
  assert.equal(store.state.approvals.length, asked);
  assert.equal(vault.auditLog()[0]!.result, 'refused: wrong site');
});

test('browser_check_secret: matches / doesn\'t match, nothing else', { skip }, async () => {
  const tab = await newTab(`http://portal.example.test:${sitePort}/`);
  const at = async (id: string) => evalIn(tab, `(() => { const r = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  assert.deepEqual(await call('vault_check', { entry: 'Portal', field: 'Message', target_id: tab, at: await at('msg') }), { ok: true, matches: true, text: 'matches' });
  assert.deepEqual(await call('vault_check', { entry: 'Portal', field: 'Message', target_id: tab, at: await at('other') }), { ok: true, matches: false, text: "doesn't match" });
  assert.equal((await call('vault_check', { entry: 'Portal', field: 'Message', target_id: tab, text: `${MESSAGE}x` })).text, "doesn't match");
  // An authenticator secret is never compared (while codes are off, that is the first answer).
  await assert.rejects(verbs.callVerb('vault_check', { entry: 'Portal', field: '2FA', target_id: tab, text: '123456' }, master, 'rest'), /only be typed as a code|authenticator codes are off/);
});

test('browser_fill_otp source totp: the current code, only once the user turns authenticator codes on', { skip }, async () => {
  const tab = await newTab(`http://portal.example.test:${sitePort}/`);
  await evalIn(tab, "document.getElementById('otp').focus()");
  await assert.rejects(verbs.callVerb('otp_fill', { source: 'totp', entry: 'Portal', target_id: tab }, master, 'rest'), (e: any) => e.status === 403 && /Kriya One settings → One-time codes/.test(e.message));
  vault.saveOtp({ totp: { on: true } });
  const r = await call('otp_fill', { source: 'totp', entry: 'Portal', target_id: tab });
  assert.equal(r.text, 'filled the authenticator code of Portal (masked on screen)');
  const { totpNow, parseTotp } = await import('../server/totp.ts');
  const typed = await evalIn(tab, "document.getElementById('otp').value");
  const t = parseTotp(TOTP_KEY);
  assert.ok([totpNow(t).code, totpNow(t, Date.now() - 30_000).code].includes(typed), 'the current code (or the one just before it)');
  assert.ok(!agentFiles().includes(TOTP_KEY));
  await assert.rejects(verbs.callVerb('vault_check', { entry: 'Portal', field: '2FA', target_id: tab, text: typed }, master, 'rest'), /only be typed as a code/);
  // Email codes stay off until the user names a sender; SMS isn't in Kriya One.
  await assert.rejects(verbs.callVerb('otp_fill', { source: 'email', target_id: tab, wait_s: 0 }, master, 'rest'), /email is off/);
  await assert.rejects(verbs.callVerb('otp_fill', { source: 'sms', target_id: tab, wait_s: 0 }, master, 'rest'), /not in Kriya One/);
});

test('an HTTP login (401 Basic) is answered from the site\'s entry', { skip }, async () => {
  const url = `http://portal.example.test:${sitePort}/basic`;
  const tab = await newTab(url);
  assert.notEqual(await evalIn(tab, "document.getElementById('in')?.textContent ?? ''"), 'welcome', 'not logged in yet');
  const r = await call('vault_http_auth', { entry: 'Portal', target_id: tab, url });
  assert.deepEqual(r, { ok: true, text: `logged in to portal.example.test (HTTP login) with “Portal”` });
  assert.equal(await evalIn(tab, "document.getElementById('in')?.textContent"), 'welcome');
});

test('the values appear nowhere but the page', { skip }, async () => {
  const all = agentFiles();
  for (const s of [SECRET, USER, MESSAGE, MESSAGE.toUpperCase(), TOTP_KEY]) {
    assert.ok(!JSON.stringify(results).includes(s), `${s}: not in a verb's answer`);
    assert.ok(!all.includes(s), `${s}: not in any file under the agent's home, the sealed vault and its audit included`);
    assert.ok(!logs.join('\n').includes(s), `${s}: not in the server log`);
    assert.ok(!JSON.stringify(store.state).includes(s), `${s}: not in the agent's state (chat, approvals)`);
  }
});
