import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';

// End-to-end: Kriya One's browser vault (server/onevault.ts) as the user gets it. The real image in Docker with a
// fresh volume, set up over its API; the vault entry added on the settings page in headless Chromium (Settings →
// Vault, then One-time codes → Authenticator on); a test login page served inside the container at portal.localhost;
// and the real web-browser tool, started inside the container as the master's Claude would start it (its entry in the
// master's mcp.json: command, args and env, token included, which never leave the container), driven over MCP stdio:
//   browser_list_secrets · browser_open · browser_fill_secret (username, then password: the first use asks, approved
//   in the panel) · browser_fill_otp source totp · browser_act submit → the site checks all three and logs in ·
//   browser_check_secret matches / doesn't · an HTTP Basic login answered by itself · browser_unlock_pdf · browser_handoff
//   (the panel's banner, "Done, hand back").
// The values must never appear in what the tool returns, the container's log, or any file the sessions can read.
//
//   docker/build-one.sh && node --test test/e2e/kriya-one-vault.test.ts
//   E2E_ONE_IMAGE (default kriya-one:local) · E2E_ONE_PORT (default 8877; canvas + 100) · E2E_ONE_SHOTS (screenshots)
//   E2E_ONE_KEEP=1 leaves the container and its volume

const IMAGE = process.env.E2E_ONE_IMAGE ?? 'kriya-one:local';
const PORT = Number(process.env.E2E_ONE_PORT ?? 8877);
const BASE = `http://localhost:${PORT}`;
const NAME = `kriya-one-vault-t${PORT}`;
const KEEP = process.env.E2E_ONE_KEEP === '1';
const SHOTS = process.env.E2E_ONE_SHOTS ?? '';
const MIN = 60_000;
const SITE_PORT = 18080;
const SITE = `http://portal.localhost:${SITE_PORT}`;

const USER = 'asha.kumar';
const PASS = `Pw-${Math.random().toString(36).slice(2, 10)}-e2e`;
const MESSAGE = `green mango ${Math.random().toString(36).slice(2, 7)}`;
const PDF_PASS = `pdf-${Math.random().toString(36).slice(2, 8)}`;
const TOTP_KEY = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const VALUES = [PASS, MESSAGE, PDF_PASS, TOTP_KEY];

function findChromium() {
  if (process.env.CHROMIUM_PATH && fs.existsSync(process.env.CHROMIUM_PATH)) return process.env.CHROMIUM_PATH;
  for (const dir of [path.join(os.homedir(), '.cache/ms-playwright'), '/opt/ms-playwright']) {
    if (!fs.existsSync(dir)) continue;
    for (const d of fs.readdirSync(dir).filter((x) => /^chromium-\d+$/.test(x)).sort().reverse())
      for (const sub of ['chrome-linux-arm64/chrome', 'chrome-linux/chrome']) if (fs.existsSync(path.join(dir, d, sub))) return path.join(dir, d, sub);
  }
  return null;
}
const CHROME = findChromium();
const missing: string[] = [];
if (spawnSync('docker', ['image', 'inspect', IMAGE], { stdio: 'ignore' }).status !== 0) missing.push(`the image ${IMAGE} (docker/build-one.sh)`);
if (!CHROME) missing.push('Chromium (CHROMIUM_PATH)');
const skip = missing.length ? `needs ${missing.join(', ')}` : false;

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-one-vault-e2e-'));
const docker = (...args: string[]) => spawnSync('docker', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, ms: number, every = 1000): Promise<T> {
  const end = Date.now() + ms;
  let last: unknown = null;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await sleep(every);
  }
  throw new Error(`timed out waiting for ${what}${last ? ` (${(last as Error).message})` : ''}`);
}

// ---------------------------------------------------------------- the panel's API (as web/one.js calls it)

let cookie = '';
let token = '';
function navigate(p: string): Promise<{ status: number; html: string; setCookie: string[] }> {
  return new Promise((resolve, reject) =>
    http
      .get(BASE + p, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(cookie ? { cookie } : {}) } }, (r) => {
        let s = '';
        r.setEncoding('utf8');
        r.on('data', (c) => (s += c));
        r.on('end', () => resolve({ status: r.statusCode ?? 0, html: s, setCookie: (r.headers['set-cookie'] as string[]) ?? [] }));
      })
      .on('error', reject),
  );
}
async function freshToken(p = '/setup') {
  const page = await navigate(p);
  token = page.html.match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  return token;
}
async function api(p: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') {
  const r = await fetch(BASE + p, { method, headers: { ...(cookie ? { cookie } : {}), 'x-upa-panel': token, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const set = r.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0]!;
  const j = (await r.json().catch(() => null)) as any;
  if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${j?.error ?? ''}`);
  return j;
}

// ---------------------------------------------------------------- the web-browser tool over MCP, inside the container

// Inside the container, as `agent`: start the web-browser tool exactly as the master's mcp.json says (the session's
// token stays in there), its stdio passed through.
const DRIVER = `import { spawn } from 'node:child_process';
import fs from 'node:fs';
const cfg = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const t = cfg.mcpServers['web-browser'];
const c = spawn(t.command, t.args ?? [], { cwd: '/agent', env: { PATH: process.env.PATH, HOME: '/home/agent', LANG: 'C.UTF-8', ...t.env }, stdio: 'inherit' });
c.on('exit', (code) => process.exit(code ?? 1));
`;

// A login page that checks the username, the password and the authenticator code; a page with the secure access
// message; an HTTP Basic login under /basic. Runs inside the container (portal.localhost is the loopback there).
const SITE_JS = `import http from 'node:http';
import crypto from 'node:crypto';
const [USER, PASS, MESSAGE, KEY] = JSON.parse(process.argv[2]);
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const dec = (s) => { let bits = 0, acc = 0; const out = []; for (const c of s) { acc = (acc << 5) | B32.indexOf(c); bits += 5; if (bits >= 8) { out.push((acc >>> (bits - 8)) & 255); bits -= 8; } } return Buffer.from(out); };
const totp = (t) => { const m = Buffer.alloc(8); m.writeBigUInt64BE(BigInt(Math.floor(t / 30000))); const h = crypto.createHmac('sha1', dec(KEY)).update(m).digest(); const o = h[h.length - 1] & 15; return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, '0'); };
const page = (title, body) => '<!doctype html><html><head><meta charset="utf-8"><title>' + title + '</title><style>body{font:16px system-ui;margin:40px} label{display:block;margin:12px 0} input{font:inherit;padding:6px;width:260px}</style></head><body>' + body + '</body></html>';
http.createServer((req, res) => {
  if (req.url.startsWith('/basic')) {
    if (req.headers.authorization !== 'Basic ' + Buffer.from(USER + ':' + PASS).toString('base64')) return res.writeHead(401, { 'www-authenticate': 'Basic realm="Portal reports"', 'content-type': 'text/html' }).end(page('401', 'login needed'));
    return res.writeHead(200, { 'content-type': 'text/html' }).end(page('Reports', '<h1 id="reports">Reports for ' + USER + '</h1>'));
  }
  if (req.method === 'POST' && req.url === '/login') {
    let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
      const f = new URLSearchParams(b);
      const now = Date.now();
      const ok = f.get('username') === USER && f.get('password') === PASS && [totp(now), totp(now - 30000)].includes(f.get('code'));
      const why = ok ? '' : [f.get('username') === USER ? '' : 'username', f.get('password') === PASS ? '' : 'password', [totp(now), totp(now - 30000)].includes(f.get('code')) ? '' : 'code'].filter(Boolean).join(', ');
      if (!ok) return res.writeHead(200, { 'content-type': 'text/html' }).end(page('Login failed', '<h1 id="failed">Login failed: ' + why + '</h1>'));
      res.writeHead(303, { location: '/home', 'set-cookie': 'portal=in; Path=/' }).end();
    });
    return;
  }
  if (req.url === '/home') {
    if (!/portal=in/.test(req.headers.cookie || '')) return res.writeHead(303, { location: '/' }).end();
    return res.writeHead(200, { 'content-type': 'text/html' }).end(page('Home', '<h1 id="welcome">Welcome, you are signed in</h1><p>Your secure access message: <b id="msg">' + MESSAGE.toUpperCase() + '</b></p><p>Last login: <span id="last">yesterday</span></p>'));
  }
  res.writeHead(200, { 'content-type': 'text/html' }).end(page('Portal login', '<h1>Portal</h1><form method="post" action="/login"><label>Username <input name="username" id="username" autocomplete="off" autofocus></label><label>Password <input name="password" id="password" type="password"></label><label>Authenticator code <input name="code" id="code" inputmode="numeric" autocomplete="one-time-code"></label><button type="submit">Log in</button></form>'));
}).listen(${SITE_PORT}, '127.0.0.1', () => console.log('site up'));
`;

class Mcp {
  c: ChildProcessWithoutNullStreams;
  n = 0;
  buf = '';
  waiting = new Map<number, (m: any) => void>();
  stderr = '';
  constructor(mcpJson: string) {
    this.c = spawn('docker', ['exec', '-i', '-u', 'agent', '-w', '/agent', NAME, 'node', '/tmp/kriya-e2e-tool.mjs', mcpJson]);
    this.c.stderr.on('data', (d) => (this.stderr = (this.stderr + d).slice(-4000)));
    this.c.stdout.on('data', (d) => {
      this.buf += d;
      let i;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i);
        this.buf = this.buf.slice(i + 1);
        try {
          const m = JSON.parse(line);
          if (m.id && this.waiting.has(m.id)) this.waiting.get(m.id)!(m), this.waiting.delete(m.id);
        } catch {}
      }
    });
  }
  request(method: string, params: unknown, ms = 3 * MIN): Promise<any> {
    const id = ++this.n;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`${method}: no answer (${this.stderr.slice(-500)})`)), ms);
      this.waiting.set(id, (m) => (clearTimeout(t), m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result)));
      this.c.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }
  async init() {
    await this.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'kriya-one-vault-e2e', version: '1' } });
    this.c.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    return (await this.request('tools/list', {})).tools.map((t: any) => t.name) as string[];
  }
  async call(name: string, args: Record<string, unknown> = {}) {
    const r = await this.request('tools/call', { name, arguments: args });
    const text = (r.content ?? []).filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');
    answers.push({ name, args, text, isError: !!r.isError });
    return text;
  }
}
const answers: { name: string; args: unknown; text: string; isError: boolean }[] = [];

// ---------------------------------------------------------------- the browser (the panel and the settings page)

let browser: Browser;
let ctx: BrowserContext;
let panel: Page;
const VIEWS = [
  { tag: 'desktop-light', viewport: { width: 1280, height: 900 }, colorScheme: 'light' as const, isMobile: false },
  { tag: 'desktop-dark', viewport: { width: 1280, height: 900 }, colorScheme: 'dark' as const, isMobile: false },
  { tag: 'phone-light', viewport: { width: 390, height: 844 }, colorScheme: 'light' as const, isMobile: true },
  { tag: 'phone-dark', viewport: { width: 390, height: 844 }, colorScheme: 'dark' as const, isMobile: true },
];
const cookieObj = () => ({ name: cookie.split('=')[0]!, value: cookie.slice(cookie.indexOf('=') + 1), url: BASE });

/** The vault and codes cards in all four looks. `prep` puts the page in the state to shoot. */
async function shootAll(name: string, prep?: (p: Page) => Promise<unknown>) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  for (const v of VIEWS) {
    const c = await browser.newContext({ viewport: v.viewport, colorScheme: v.colorScheme, isMobile: v.isMobile, hasTouch: v.isMobile, deviceScaleFactor: v.isMobile ? 2 : 1 });
    await c.addCookies([cookieObj()]);
    const p = await c.newPage();
    await p.goto(`${BASE}/setup#vault`);
    await p.waitForSelector('#vault h2');
    await p.waitForSelector('#vault [name=new-entry], #vault .vform', { timeout: 30_000 });
    await p.waitForSelector('#codes [name=save-otp]', { timeout: 30_000 });
    if (prep) await prep(p);
    await sleep(500);
    const box = await p.evaluate(() => {
      const a = document.getElementById('vault')!.getBoundingClientRect();
      const b = document.getElementById('codes')!.getBoundingClientRect();
      return { y: a.top + scrollY - 10, h: b.bottom - a.top + 20 };
    });
    await p.screenshot({ path: path.join(SHOTS, `${name}-${v.tag}.png`), fullPage: true, clip: { x: 0, y: Math.max(0, box.y), width: v.viewport.width, height: box.h } });
    await c.close();
  }
}

let mcpJson = '';
let tool: Mcp | null = null;

before(async () => {
  if (skip) return;
  docker('rm', '-f', NAME);
  for (const d of ['data', 'home', 'shared']) fs.mkdirSync(path.join(DIR, d), { recursive: true });
  const run = docker(
    'run', '-d', '--name', NAME, '--hostname', 'kriya-one', '--restart', 'unless-stopped', '--stop-timeout', '30',
    '--cap-add', 'NET_ADMIN', '--cap-add', 'DAC_READ_SEARCH', '--shm-size', '1g', '--add-host', 'host.docker.internal:host-gateway',
    '-p', `127.0.0.1:${PORT}:7800`, '-p', `127.0.0.1:${PORT + 100}:7900`,
    '-e', `KRIYA_ONE_URL=${BASE}`, '-e', 'TZ=Asia/Kolkata',
    '-v', `${DIR}/data:/agent`, '-v', `${DIR}/home:/home/agent`, '-v', `${DIR}/shared:/shared`,
    IMAGE,
  );
  assert.equal(run.status, 0, run.stderr);
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME!, args: ['--no-sandbox'] });
});

after(async () => {
  tool?.c.kill();
  await browser?.close();
  if (skip || KEEP) return;
  docker('rm', '-f', NAME);
  docker('run', '--rm', '-u', '0', '--entrypoint', 'rm', '-v', `${DIR}:/x`, IMAGE, '-rf', '/x/data', '/x/home', '/x/shared');
  fs.rmSync(DIR, { recursive: true, force: true });
});

test('a fresh Kriya One, set up (password, name, voice off, finish)', { skip, timeout: 4 * MIN }, async () => {
  const code = await until('the setup code', () => docker('logs', NAME).stdout.match(/setup code: ([A-Z0-9]{4}-[A-Z0-9]{4})/)?.[1], 2 * MIN);
  await until('/healthz', async () => (await fetch(`${BASE}/healthz`)).ok, MIN);
  await freshToken(`/setup?code=${code}`);
  await api('/api/one/setup/password', { code, password: 'kriya one vault e2e' });
  assert.ok(cookie, 'signed in');
  await freshToken();
  await api('/api/one/brand', { name: 'Asha', org: 'Acme Bakes' });
  await api('/api/one/voice', { mode: 'off' });
  await api('/api/one/setup/finish', {});
  const st = await api('/api/one/state');
  assert.equal(st.setupDone, true);
  assert.ok(!st.deferred.some((d: string) => /vault/.test(d)), 'the vault is no longer "not in Kriya One yet"');
});

test('Settings → Vault: an entry added on the page (sites and fields); One-time codes → Authenticator on', { skip, timeout: 4 * MIN }, async () => {
  ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
  await ctx.addCookies([cookieObj()]);
  const p = await ctx.newPage();
  await p.goto(`${BASE}/setup#vault`);
  await p.click('#vault [name=new-entry]');
  await p.fill('#vault [name=name]', 'Test portal');
  await p.fill('#vault [name=domains]', `${SITE}/`);
  const vals = async (i: number, label: string, value: string, type?: string) => {
    const row = p.locator('#vault .vfield').nth(i);
    await row.locator('[name=field-label]').fill(label);
    if (type) await row.locator('[name=field-type]').selectOption(type);
    await p.locator('#vault .vfield').nth(i).locator('[name=field-value]').fill(value);
  };
  await vals(0, 'Username', USER);
  await vals(1, 'Password', PASS);
  for (const [label, value, type] of [['Secure access message', MESSAGE], ['2FA', TOTP_KEY, 'totp'], ['PDF password', PDF_PASS]] as [string, string, string?][]) {
    await p.click('#vault [name=add-field]');
    await vals(await p.locator('#vault .vfield').count() - 1, label, value, type);
  }
  if (SHOTS) {
    fs.mkdirSync(SHOTS, { recursive: true });
    await p.locator('#vault').screenshot({ path: path.join(SHOTS, 'vault-1-new-entry-desktop-light.png') });
  }
  await p.click('#vault [name=save-entry]');
  await p.waitForSelector('#vault li[data-entry="Test portal"]');
  assert.match((await p.textContent('#vault .msg')) ?? '', /Saved Test portal/);
  const shown = (await p.textContent('#vault')) ?? '';
  for (const v of VALUES) assert.ok(!shown.includes(v), 'no value on the page');
  assert.equal(await p.isChecked('#codes [name=totp]'), false, 'authenticator codes are off by default');
  await p.check('#codes [name=totp]');
  await p.click('#codes [name=save-otp]');
  await p.waitForSelector('#codes .msg.ok');
  assert.equal((await api('/api/one/otp')).settings.totp.on, true);
  const entries = (await api('/api/one/vault')).entries;
  assert.deepEqual(entries.map((e: any) => [e.name, e.domains, e.fields.map((f: any) => f.label)]), [['Test portal', ['portal.localhost'], ['Username', 'Password', 'Secure access message', '2FA', 'PDF password']]]);
  await shootAll('vault-2-entries');
  await shootAll('vault-3-edit', async (q) => (await q.click('#vault li[data-entry="Test portal"] [name=edit]'), q.waitForSelector('#vault .vform')));
  await p.close();
});

test('the web-browser tool, as the master runs it, with the test login page inside the container', { skip, timeout: 4 * MIN }, async () => {
  const site = path.join(DIR, 'site.mjs');
  const driver = path.join(DIR, 'tool.mjs');
  fs.writeFileSync(site, SITE_JS);
  fs.writeFileSync(driver, DRIVER);
  assert.equal(docker('cp', site, `${NAME}:/tmp/kriya-e2e-site.mjs`).status, 0);
  assert.equal(docker('cp', driver, `${NAME}:/tmp/kriya-e2e-tool.mjs`).status, 0);
  docker('exec', '-u', '0', NAME, 'chmod', '644', '/tmp/kriya-e2e-site.mjs', '/tmp/kriya-e2e-tool.mjs');
  // The site gets the values on its command line inside the container (it must know them to check the login).
  assert.equal(docker('exec', '-d', '-u', 'agent', NAME, 'node', '/tmp/kriya-e2e-site.mjs', JSON.stringify([USER, PASS, MESSAGE, TOTP_KEY])).status, 0);
  await until('the test site', () => docker('exec', NAME, 'curl', '-sf', `http://127.0.0.1:${SITE_PORT}/`).status === 0, 30_000);
  // A protected PDF for browser_unlock_pdf, in the shared folder.
  assert.equal(docker('exec', '-u', 'agent', NAME, 'sh', '-c', `qpdf --empty /tmp/e.pdf && qpdf --encrypt '${PDF_PASS}' '${PDF_PASS}' 256 -- /tmp/e.pdf /shared/statement.pdf; rm -f /tmp/e.pdf; test -s /shared/statement.pdf`).status, 0, 'a locked PDF');
  // The master's MCP config (its session folder): the tool starts from it with the master's own token.
  mcpJson = await until('the master’s mcp.json', () => docker('exec', '-u', 'agent', NAME, 'sh', '-c', "grep -l '\"web-browser\"' $(find /agent -name mcp.json -not -path '*/tool-data/*' 2>/dev/null) | head -1").stdout.trim(), 2 * MIN, 2000);
  tool = new Mcp(mcpJson);
  const names = await tool.init();
  for (const n of ['browser_list_secrets', 'browser_fill_secret', 'browser_check_secret', 'browser_unlock_pdf', 'browser_fill_otp', 'browser_handoff']) assert.ok(names.includes(n), n);
  const list = await tool.call('browser_list_secrets');
  assert.equal(list, 'Test portal (portal.localhost): Username, Password, Secure access message, 2FA, PDF password [authenticator: 2FA: browser_fill_otp source totp]');
});

/** Approve the next vault approval in the panel (the chat's card), with a screenshot of it. */
async function approveInPanel(title: RegExp, shotName: string) {
  const card = panel.locator('button.primary:has-text("Approve")').first();
  await card.waitFor({ timeout: 50_000 });
  const txt = (await panel.textContent('body')) ?? '';
  assert.match(txt, title);
  if (SHOTS) await panel.screenshot({ path: path.join(SHOTS, `${shotName}.png`) });
  await card.click();
}

test('browser_fill_secret logs in (the first use asks in the panel), with the authenticator code from browser_fill_otp', { skip, timeout: 6 * MIN }, async () => {
  panel = await ctx.newPage();
  await panel.goto(`${BASE}/`);
  await panel.waitForLoadState('networkidle').catch(() => {});
  const opened = await tool!.call('browser_open', { url: `${SITE}/` });
  assert.match(opened, /opened/);
  // The username field has the focus (autofocus): no target. The first use of the entry in the session asks.
  const [user] = await Promise.all([tool!.call('browser_fill_secret', { entry: 'Test portal', field: 'Username' }), approveInPanel(/Use Test portal username/, 'vault-4-approval-panel')]);
  assert.match(user, /^filled Username of Test portal \(masked on screen\)/);
  const pw = await tool!.call('browser_fill_secret', { entry: 'Test portal', field: 'Password', target: 'the Password box' });
  assert.match(pw, /^filled Password of Test portal/, 'no second approval in this session');
  const otp = await tool!.call('browser_fill_otp', { source: 'totp', entry: 'Test portal', target: 'the Authenticator code box' });
  assert.match(otp, /^filled the authenticator code of Test portal/);
  const submitted = await tool!.call('browser_act', { instruction: 'click the Log in button' });
  assert.ok(!/Login failed/.test(submitted), submitted);
  const page = await tool!.call('browser_read', {}).catch(() => tool!.call('browser_snapshot', {}));
  assert.match(page, /Welcome, you are signed in/, 'the site accepted the username, the password and the code');
});

test('browser_check_secret: the secure access message matches; another text does not', { skip, timeout: 3 * MIN }, async () => {
  // A new entry use in the session? No: the same entry, already approved.
  // The place on the page, as the assistant describes it by its visible text (the server reads the text there).
  const yes = await tool!.call('browser_check_secret', { entry: 'Test portal', field: 'Secure access message', target: `the bold text "${MESSAGE.toUpperCase()}"` });
  assert.match(yes, /^matches/);
  // Or the text it read there: case and spaces don't count.
  assert.match(await tool!.call('browser_check_secret', { entry: 'Test portal', field: 'Secure access message', text: MESSAGE.toUpperCase().replace(' ', '\n  ') }), /^matches/);
  const no = await tool!.call('browser_check_secret', { entry: 'Test portal', field: 'Secure access message', target: 'the last login date' });
  assert.match(no, /^doesn't match/);
  const said = await tool!.call('browser_check_secret', { entry: 'Test portal', field: 'Secure access message', text: 'GREEN  MANGO nope' });
  assert.match(said, /^doesn't match/);
});

test('an HTTP login (401) is answered from the site\'s entry by itself; a protected PDF opens with a vault field', { skip, timeout: 4 * MIN }, async () => {
  const basic = await tool!.call('browser_open', { url: `${SITE}/basic` });
  assert.match(basic, /Reports for|logged in|HTTP login/i, basic);
  const page = await tool!.call('browser_read', {}).catch(() => tool!.call('browser_snapshot', {}));
  assert.match(page, /Reports for asha\.kumar/);
  const pdf = await tool!.call('browser_unlock_pdf', { path: '/shared/statement.pdf', entry: 'Test portal', field: 'PDF password' });
  assert.match(pdf, /unlocked “statement\.pdf” with the PDF password of “Test portal” → \/shared\/statement \(unlocked\)\.pdf/, pdf);
  assert.equal(docker('exec', '-u', 'agent', NAME, 'qpdf', '--requires-password', '/shared/statement (unlocked).pdf').status, 2, 'the copy has no password');
  // Another site: refused, nothing typed.
  await tool!.call('browser_open', { url: `http://other.localhost:${SITE_PORT}/` });
  const refused = await tool!.call('browser_fill_secret', { entry: 'Test portal', field: 'Password', target: 'the Password box' });
  assert.match(refused, /refused: this page \(other\.localhost\) is not one of “Test portal”'s sites/);
});

test('browser_handoff: the panel shows it; "Done, hand back" ends it', { skip, timeout: 3 * MIN }, async () => {
  const r = await tool!.call('browser_handoff', { reason: 'Solve the picture puzzle (e2e)' });
  assert.match(r, /hand|user/i);
  // 0.4.10 W3: the one banner is the live view's (no card in the panel).
  const view = (await (await panel.waitForSelector('iframe[src*="/tools/web-browser/app/"]', { timeout: 30_000 })).contentFrame())!;
  await view.waitForSelector('#handoff:not([hidden])', { timeout: 30_000 });
  assert.match((await view.textContent('#handoff')) ?? '', /Solve the picture puzzle/);
  if (SHOTS) await panel.screenshot({ path: path.join(SHOTS, 'vault-6-handoff-panel.png') });
  await view.click('#hdone');
  await until('the handoff done', async () => (await api('/api/browser-handoffs')).handoffs?.every((h: any) => h.status !== 'waiting'), 30_000);
});

test('the audit log on the page, and the values nowhere else: not in the answers, the log, or any file the sessions can read', { skip, timeout: 3 * MIN }, async () => {
  const audit = (await api('/api/one/vault/audit')).entries;
  const results = audit.map((r: any) => r.result);
  for (const want of ['typed', 'released an authenticator code', 'checked: matches', "checked: doesn't match", 'HTTP login: logged in', 'unlocked a PDF', 'refused: wrong site']) assert.ok(results.includes(want), `audit: ${want}`);
  await shootAll('vault-5-recent-uses', async (q) => (await q.click('#vault details.uses summary'), q.waitForSelector('#vault details.uses[open] li')));
  const said = JSON.stringify(answers);
  // What the tool answered (checked below to hold no value), for the report.
  if (SHOTS) fs.writeFileSync(path.join(SHOTS, 'tool-answers.json'), JSON.stringify(answers.map((a) => ({ tool: a.name, args: a.args, answer: a.text.slice(0, 600) })), null, 2));
  const logs = docker('logs', NAME);
  // Every file under the sessions' folders (the agent home, its home folder, /shared) but the browser profile
  // (Chromium's own) and Kriya One's folder (the server's own, unreadable to the sessions: checked separately).
  const scan = (v: string) => docker('exec', '-u', '0', NAME, 'grep', '-rlF', '--exclude-dir=profile', '--exclude-dir=.one', '--', v, '/agent', '/home/agent', '/shared', '/tmp').stdout.trim().split('\n').filter((f) => f && !f.startsWith('/tmp/kriya-e2e-site.mjs'));
  for (const v of VALUES) {
    assert.ok(!said.includes(v), 'not in what the tool returned');
    assert.ok(!logs.stdout.includes(v) && !logs.stderr.includes(v), 'not in the container log');
    assert.deepEqual(scan(v), [], 'not in any file the sessions can read');
  }
  // Kriya One's folder: sealed values only, and the sessions (user agent) can't read it at all.
  assert.deepEqual(docker('exec', '-u', '0', NAME, 'grep', '-rlF', '--', PASS, '/agent/.one').stdout.trim(), '');
  const denied = docker('exec', '-u', 'agent', NAME, 'cat', '/agent/.one/vault.key');
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr, /Permission denied/);
});
