import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

// Kriya One over HTTPS for other devices (server/onehttps.ts, deploy/one/kriya-native.sh https): the Caddyfile for
// the local CA and the own-domain modes, the Cloudflare token check against a fake Cloudflare API, the public Trust page
// with its QR code and root certificate, and kriya-native.sh's tailscale serve with a fake tailscale CLI (by explicit
// path).

const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-onehttps-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const CODE = 'HTTP-0001';
const CF_TOKEN = 'cfut_' + 'a'.repeat(40);
let proc: ChildProcess | null = null;
let cookie = '';
let token = '';

// A fake Cloudflare API: the token check and the zone list.
const cfHits: string[] = [];
const cf = http.createServer((req, res) => {
  cfHits.push(`${req.url} ${req.headers.authorization}`);
  const ok = req.headers.authorization === `Bearer ${CF_TOKEN}`;
  res.setHeader('content-type', 'application/json');
  if (req.url === '/user/tokens/verify') return void res.writeHead(ok ? 200 : 401).end(JSON.stringify(ok ? { success: true, result: { status: 'active' } } : { success: false }));
  if (req.url?.startsWith('/zones?name=')) {
    const name = new URL(req.url, 'http://x').searchParams.get('name');
    return void res.end(JSON.stringify({ success: true, result: name === 'example.com' ? [{ id: 'z1', name }] : [] }));
  }
  res.writeHead(404).end('{}');
});
await new Promise<void>((r) => cf.listen(0, '127.0.0.1', () => r()));
const CF = `http://127.0.0.1:${(cf.address() as { port: number }).port}`;

async function start() {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    KRIYA_MODE: 'one',
    KRIYA_ONE_NAME: 'secure',
    KRIYA_ONE_SETUP_CODE: CODE,
    KRIYA_ONE_URL: `http://localhost:${PORT}`,
    KRIYA_ONE_CLOUDFLARE_API: CF,
    UPA_HOME: HOME, ...ownHome(HOME),
    UPA_PORT: String(PORT),
    UPA_CANVAS_PORT: String(PORT + 1),
    UPA_NO_AGENTS: '1',
    UPA_TOOLS: 'none',
    UPA_CLAUDE_BIN: '/bin/false',
    UPA_TMUX_SOCKET: `upa-test-onehttps-${PORT}`,
  };
  for (const k of ['UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_BUSINESS_BRAND_DIR', 'UPA_AGENT_NAME', 'UPA_LAUNCHPAD_URL', 'KRIYA_ONE_CONTAINER', 'UPA_HTTPS_URL', 'UPA_SHARED_DIR']) delete env[k];
  const s = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  s.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    s.stdout!.on('data', (d) => {
      out += d;
      if (String(d).includes('upa: http')) resolve();
    });
    s.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  proc = s;
}
function navigate(p: string): Promise<string> {
  return new Promise((resolve, reject) =>
    http
      .get(BASE + p, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(cookie ? { cookie } : {}) } }, (r) => {
        let s = '';
        r.setEncoding('utf8');
        r.on('data', (c) => (s += c));
        r.on('end', () => resolve(s));
      })
      .on('error', reject),
  );
}
async function api(p: string, body?: unknown, o: { method?: string; panel?: boolean } = {}) {
  const method = o.method ?? (body === undefined ? 'GET' : 'POST');
  const headers: Record<string, string> = { ...(cookie ? { cookie } : {}), ...(o.panel !== false && token ? { 'x-upa-panel': token } : {}) };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(BASE + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  return { status: r.status, set: r.headers.get('set-cookie'), body: (await r.json().catch(() => null)) as any };
}

before(async () => {
  await start();
  token = (await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await api('/api/one/setup/password', { code: CODE, password: 'https test password' });
  cookie = (r.set ?? '').split(';')[0]!;
  token = (await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  assert.equal((await api('/api/one/brand', { name: 'Secure', org: '' })).status, 200);
  assert.equal((await api('/api/one/setup/finish', {})).status, 200);
});
after(async () => {
  const s = proc;
  if (s) await new Promise<void>((r) => (s.once('exit', () => r()), s.kill()));
  spawnSync('tmux', ['-L', `upa-test-onehttps-${PORT}`, 'kill-server']);
  cf.close();
});

test('the Caddyfile (pure): local CA, own domain, off; upstreams from kriya-native.sh with the ports as default', async () => {
  const h = await import('../server/onehttps.ts');
  const p = h.ports(8810);
  assert.deepEqual(p, { panel: 8810, canvas: 8910, https: 18810, canvasHttps: 18910, trust: 18811 });
  const local = h.caddyfile({ mode: 'local', host: '10.0.0.20', provider: 'cloudflare', email: '', updatedAt: null }, '', p);
  assert.match(local, /^https:\/\/10\.0\.0\.20:18810 \{\n\timport kriya_tls\n\treverse_proxy \{\$KRIYA_PANEL:127\.0\.0\.1:8810\}\n\}/m);
  assert.match(local, /^https:\/\/10\.0\.0\.20:18910 \{\n\timport kriya_tls\n\treverse_proxy \{\$KRIYA_CANVAS:127\.0\.0\.1:8910\}/m);
  assert.match(local, /\ttls internal/);
  assert.match(local, /default_sni 10\.0\.0\.20/);
  assert.match(local, /root_cn "Kriya One Root CA \(10\.0\.0\.20\)"/);
  assert.match(local, /^http:\/\/:18811 \{\n\t@trust path \/trust \/trust\/\*/m);
  assert.match(local, /redir https:\/\/10\.0\.0\.20:18810\{uri\}/);
  const dom = h.caddyfile({ mode: 'domain', host: 'kriya.office.example.com', provider: 'cloudflare', email: 'a@b.co', updatedAt: null }, CF_TOKEN, p);
  assert.match(dom, /^https:\/\/\*\.office\.example\.com:18810 \{/m);
  assert.match(dom, new RegExp(`dns cloudflare "${CF_TOKEN}"`));
  assert.match(dom, /email a@b\.co/);
  assert.doesNotMatch(dom, /tls internal/);
  assert.match(h.caddyfile({ mode: 'off', host: '', provider: 'cloudflare', email: '', updatedAt: null }, '', p), /respond "HTTPS for other devices is off/);
  assert.throws(() => h.checkHost('example.com', 'domain'), /subdomain/);
  assert.throws(() => h.checkHost('10.0.0.1', 'domain'), /needs a name/);
  assert.throws(() => h.checkHost('bad_host!', 'local'), /valid hostname/);
  assert.equal(h.zoneOf('kriya.office.example.com'), 'example.com');
  // A caddy binary, if this machine has one, agrees it is a valid Caddyfile (the e2e runs the real one).
  const caddy = spawnSync('caddy', ['version'], { encoding: 'utf8' });
  if (caddy.status === 0) {
    const f = path.join(ROOT, 'Caddyfile');
    fs.writeFileSync(f, local);
    const v = spawnSync('caddy', ['adapt', '--config', f], { encoding: 'utf8' });
    assert.equal(v.status, 0, v.stderr);
  }
});

test('the Cloudflare token is checked against Cloudflare (a fake one here) before anything is saved', async () => {
  const h = await import('../server/onehttps.ts');
  assert.equal(await h.checkCloudflare('kriya.office.example.com', CF_TOKEN, CF), null);
  assert.match((await h.checkCloudflare('kriya.office.example.com', 'cfut_' + 'b'.repeat(40), CF))!, /refused the token/);
  assert.match((await h.checkCloudflare('kriya.office.other.org', CF_TOKEN, CF))!, /can't see the zone other\.org/);
  assert.match((await h.checkCloudflare('kriya.office.example.com', CF_TOKEN, 'http://127.0.0.1:1'))!, /not reachable/);
});

test('settings: local CA saves the Caddyfile (0600, the server’s own folder); a domain needs a working Cloudflare token', async () => {
  assert.equal((await api('/api/one/https', { mode: 'local', host: '10.0.0.20' }, { panel: false })).status, 403);
  assert.equal((await api('/api/one/https', { mode: 'local', host: '' })).status, 400);
  let r = await api('/api/one/https', { mode: 'local', host: 'kriya.test' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const x = r.body.https;
  assert.equal(x.mode, 'local');
  assert.equal(x.url, `https://kriya.test:${PORT + 10000}`);
  assert.equal(x.trustUrl, `http://kriya.test:${PORT + 10001}/trust`);
  assert.equal(x.root, null);
  const f = path.join(HOME, '.one', 'https', 'Caddyfile');
  assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(f)).mode & 0o777, 0o700);
  assert.match(fs.readFileSync(f, 'utf8'), /tls internal/);
  // Domain: a bad token is refused (Cloudflare said so) and nothing changes; a good one is saved, never shown.
  r = await api('/api/one/https', { mode: 'domain', host: 'kriya.office.example.com', token: 'cfut_' + 'b'.repeat(40) });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /Cloudflare refused/);
  assert.match(fs.readFileSync(f, 'utf8'), /tls internal/);
  assert.equal((await api('/api/one/https', { mode: 'domain', host: 'kriya.office.example.com', token: 'not a token' })).status, 400);
  r = await api('/api/one/https', { mode: 'domain', host: 'kriya.office.example.com', email: 'me@example.com', token: CF_TOKEN });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.https.tokenSet, true);
  assert.ok(!JSON.stringify(r.body).includes(CF_TOKEN));
  assert.match(fs.readFileSync(f, 'utf8'), /dns cloudflare/);
  assert.ok(cfHits.some((h) => h.startsWith('/zones?name=example.com')));
  // The token stays when only the email changes.
  r = await api('/api/one/https', { mode: 'domain', host: 'kriya.office.example.com', email: 'other@example.com' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(fs.readFileSync(f, 'utf8'), new RegExp(CF_TOKEN));
  // The plan kriya-native.sh reads never carries it.
  const plan = spawnSync(process.execPath, [path.join(REPO, 'server/onereach-cli.ts'), 'plan'], { env: { ...process.env, UPA_HOME: HOME }, encoding: 'utf8' });
  assert.equal(plan.status, 0, plan.stderr);
  assert.ok(!plan.stdout.includes(CF_TOKEN));
  assert.match(plan.stdout, /"https":\{"mode":"domain","host":"kriya\.office\.example\.com"\}/);
});

test('the Trust page: public, the root certificate once Caddy made it (only one the server owns), a QR code', async () => {
  assert.equal((await api('/api/one/https', { mode: 'local', host: 'kriya.test' })).status, 200);
  const t0 = await fetch(`${BASE}/trust`);
  assert.equal(t0.status, 200);
  assert.match(t0.headers.get('content-security-policy') ?? '', /default-src 'none'/);
  let html = await t0.text();
  assert.match(html, /The certificate isn't there yet/);
  assert.equal((await fetch(`${BASE}/trust/ca.crt`)).status, 404);
  // A root as Caddy writes it (the e2e has the real one): a self-signed CA.
  const pki = path.join(HOME, '.one', 'https', 'data', 'caddy', 'pki', 'authorities', 'local');
  fs.mkdirSync(pki, { recursive: true });
  const gen = spawnSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '30', '-subj', '/CN=Kriya One Root CA (kriya.test)', '-keyout', path.join(pki, 'root.key'), '-out', path.join(pki, 'root.crt')], { encoding: 'utf8' });
  assert.equal(gen.status, 0, gen.stderr);
  const pem = fs.readFileSync(path.join(pki, 'root.crt'), 'utf8');
  const fp = new crypto.X509Certificate(pem).fingerprint256;
  html = await (await fetch(`${BASE}/trust`)).text();
  assert.ok(html.includes(fp));
  assert.match(html, /<svg[^>]+aria-label="QR code"/);
  assert.ok(html.includes(`http://kriya.test:${PORT + 10001}/trust`));
  const crt = await fetch(`${BASE}/trust/ca.crt`);
  assert.equal(crt.headers.get('content-type'), 'application/x-x509-ca-cert');
  assert.equal(await crt.text(), pem);
  const der = Buffer.from(await (await fetch(`${BASE}/trust/ca.der`)).arrayBuffer());
  assert.equal(new crypto.X509Certificate(der).fingerprint256, fp);
  assert.equal((await fetch(`${BASE}/trust/check`)).headers.get('access-control-allow-origin'), '*');
  assert.equal((await api('/api/one/state')).body.https.root.fingerprint256, fp);
  // Not on the canvas origin; no POST.
  assert.notEqual((await fetch(`http://127.0.0.1:${PORT + 1}/trust/ca.crt`)).status, 200);
  assert.equal((await fetch(`${BASE}/trust/ca.crt`, { method: 'POST' })).status, 405);
});

test('kriya-native.sh https on (tailscale): tailscale serve for the panel and its canvas, then the tailnet address shows', async () => {
  assert.equal((await api('/api/one/https', { mode: 'tailscale' })).status, 200);
  let v = (await api('/api/one/state')).body.https;
  assert.equal(v.url, null, 'not until the host reports its tailnet name');
  // The fake tailscale keeps its serve config (test/fixtures/fake-tailscale.mjs). Someone's entry is there already,
  // on 15185, and one that proxies to this panel's port but on another HTTPS port (a stale one): both stay as they are.
  const log = path.join(ROOT, 'ts.log');
  const tsState = path.join(ROOT, 'ts.json');
  const theirs = { 'box.tail1.ts.net:15185': { Handlers: { '/': { Proxy: 'http://127.0.0.1:5185' } } }, 'box.tail1.ts.net:17777': { Handlers: { '/': { Proxy: `http://127.0.0.1:${PORT}` } } } };
  fs.writeFileSync(tsState, JSON.stringify({ TCP: { 15185: { HTTPS: true }, 17777: { HTTPS: true } }, Web: theirs }));
  const fakeTs = path.join(ROOT, 'fake-tailscale');
  fs.copyFileSync(path.join(REPO, 'test/fixtures/fake-tailscale.mjs'), fakeTs);
  fs.chmodSync(fakeTs, 0o755);
  // The instance folder's agent/ is this server's UPA_HOME (a link), as an installed Kriya One's is.
  const data = path.join(ROOT, 'kriya-data');
  fs.mkdirSync(path.join(data, 'secure'), { recursive: true });
  if (!fs.existsSync(path.join(data, 'secure', 'agent'))) fs.symlinkSync(HOME, path.join(data, 'secure', 'agent'));
  // The test's own Node (KRIYA_NODE_BIN): kriya-native.sh never downloads one mid-test (on a Node 22 lane it would fetch 24).
  const env = { ...process.env, KRIYA_NODE_BIN: process.execPath, KRIYA_TAILSCALE: fakeTs, FAKE_TS_STATE: tsState, FAKE_TS_LOG: log, XDG_CONFIG_HOME: path.join(ROOT, 'config') };
  const reach = (args: string[]) => spawnSync('sh', [path.join(REPO, 'deploy/one/kriya-native.sh'), ...args, '--name', 'secure', '--data', data, '--port', String(PORT), '--app-root', REPO], { env, encoding: 'utf8' });
  const web = () => Object.fromEntries(Object.entries<any>(JSON.parse(fs.readFileSync(tsState, 'utf8')).Web).map(([k, x]) => [k.split(':')[1], x.Handlers['/'].Proxy]));
  let r = reach(['https', 'on']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const calls = fs.readFileSync(log, 'utf8');
  assert.match(calls, new RegExp(`\\["serve","--yes","--bg","--https=${PORT + 10000}","http://127\\.0\\.0\\.1:${PORT}"\\]`));
  assert.match(calls, new RegExp(`\\["serve","--yes","--bg","--https=${PORT + 10100}","http://127\\.0\\.0\\.1:${PORT + 100}"\\]`));
  assert.equal(web()['17777'], `http://127.0.0.1:${PORT}`, 'the stale entry is not touched');
  assert.equal(fs.readFileSync(path.join(ROOT, 'config', 'kriya-one', 'secure.serve'), 'utf8'), `${PORT} ${PORT + 10000}\n`);
  v = (await api('/api/one/state')).body.https;
  assert.equal(v.url, `https://box.tail1.ts.net:${PORT + 10000}`);
  // The voice hint's HTTPS link (config.httpsUrl) follows.
  const voice = await api('/api/voice/status');
  if (voice.status === 200) assert.equal(voice.body.httpsUrl, v.url);
  // Off: only its own pair goes; the others are as they were.
  assert.equal((await api('/api/one/https', { mode: 'off' })).status, 200);
  r = reach(['https', 'off']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(web(), { 15185: 'http://127.0.0.1:5185', 17777: `http://127.0.0.1:${PORT}` });
  assert.ok(!fs.existsSync(path.join(ROOT, 'config', 'kriya-one', 'secure.serve')));
  assert.equal((await api('/api/one/state')).body.https.url, null);
});

test('OD1: view() and /trust give the real install.sh command with this instance name (never deploy/one/reach.sh)', async () => {
  assert.equal((await api('/api/one/https', { mode: 'tailscale' })).status, 200);
  const v = (await api('/api/one/state')).body.https;
  assert.equal(v.instanceName, 'secure');
  assert.equal(v.command, 'curl -fsSL https://getkriya.in/install.sh | sh -s -- --name secure --https tailscale');
  assert.equal(v.tailscaleCommand, 'curl -fsSL https://getkriya.in/install.sh | sh -s -- --name secure --https tailscale');
  assert.doesNotMatch(v.command, /deploy\/one\/reach\.sh/);
  assert.equal((await api('/api/one/https', { mode: 'local', host: 'kriya.test' })).status, 200);
  const vLocal = (await api('/api/one/state')).body.https;
  assert.equal(vLocal.command, 'curl -fsSL https://getkriya.in/install.sh | sh -s -- --name secure --https local:kriya.test');
  const trustHtml = await (await fetch(`${BASE}/trust`)).text();
  assert.doesNotMatch(trustHtml, /deploy\/one\/reach\.sh/);
});

test('OD1: POST /api/one/https/phone turns phone access on/off via Kriya Host (tsserve) and guides through Tailscale DNS', async () => {
  assert.equal((await api('/api/one/https', { mode: 'off' })).status, 200);
  // No machine joined yet → structured no_host response with the real command (instance's own name).
  let r = await api('/api/one/https/phone', { action: 'on' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.result.ok, false);
  assert.equal(r.body.result.state, 'no_host');
  assert.equal(r.body.result.command, 'curl -fsSL https://getkriya.in/install.sh | sh -s -- --name secure --https tailscale');

  // Join a fake Kriya Host on this machine over the real /host/connect WebSocket.
  const jc = await api('/api/one/machines/join-code', { label: 'my-mac', base: BASE });
  assert.equal(jc.status, 201, JSON.stringify(jc.body));
  const info = { hostname: 'my-mac', os: 'darwin', arch: 'arm64', version: '0.4.17', url: BASE, root: path.join(ROOT, 'host-root') };
  const joined = (await (await fetch(`${BASE}/host/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: jc.body.code, name: 'my-mac', info }) })).json()) as any;
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/host/connect`, { headers: { authorization: `Bearer ${joined.key}` } } as any);
  await new Promise<void>((resolve, reject) => ((ws.onopen = () => resolve()), (ws.onerror = () => reject(new Error('ws refused')))));
  ws.send(JSON.stringify({ t: 'hello', info, caps: { cpus: 8, docker: true, gpus: [], jobs: ['claude'], tmux: true } }));
  let mode: 'needs_https_certs' | 'ready' | 'on' = 'needs_https_certs';
  const calls: { op: string; args: any }[] = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data));
    if (m.t !== 'call') return;
    calls.push({ op: m.op, args: m.args });
    let result: any = { ok: false, state: 'error' };
    if (m.op === 'tsserve') {
      if (m.args.action === 'phone_on') {
        if (mode === 'needs_https_certs') {
          result = { ok: false, state: 'needs_https_certs', dnsName: 'my-mac.tail1234.ts.net', magicDns: false, certDomains: [], adminUrl: 'https://login.tailscale.com/admin/dns' };
        } else {
          mode = 'on';
          result = { ok: true, state: 'on', dnsName: 'my-mac.tail1234.ts.net', httpsPort: PORT + 10000, canvasHttpsPort: PORT + 10100, url: `https://my-mac.tail1234.ts.net:${PORT + 10000}` };
        }
      } else if (m.args.action === 'phone_off') {
        mode = 'ready';
        result = { ok: true, state: 'off' };
      }
    }
    ws.send(JSON.stringify({ t: 'result', id: m.id, ok: true, result }));
  };
  // Wait for machine to register as online.
  for (let i = 0; i < 30; i++) {
    const st = await api('/api/one/state');
    if (st.body.https.canTurnOn) break;
    await new Promise((res) => setTimeout(res, 100));
  }

  // First click: Tailscale needs MagicDNS + HTTPS Certificates switch.
  r = await api('/api/one/https/phone', { action: 'on' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.result.ok, false);
  assert.equal(r.body.result.state, 'needs_https_certs');
  assert.equal(r.body.result.adminUrl, 'https://login.tailscale.com/admin/dns');
  assert.equal(r.body.state.https.mode, 'off', 'mode stays off until serve succeeds');

  // User flips the switch and tries again: succeeds, saves mode=tailscale and reach-host.json!
  mode = 'ready';
  r = await api('/api/one/https/phone', { action: 'on' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.result.ok, true);
  assert.equal(r.body.result.state, 'on');
  assert.equal(r.body.result.url, `https://my-mac.tail1234.ts.net:${PORT + 10000}`);
  assert.equal(r.body.state.https.mode, 'tailscale');
  assert.equal(r.body.state.https.url, `https://my-mac.tail1234.ts.net:${PORT + 10000}`);
  assert.equal(calls.some((c) => c.op === 'tsserve' && c.args.action === 'phone_on' && c.args.port === PORT), true);

  // Turn off: removes serve entry and switches mode back to off.
  r = await api('/api/one/https/phone', { action: 'off' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.result.ok, true);
  assert.equal(r.body.result.state, 'off');
  assert.equal(r.body.state.https.mode, 'off');
  assert.equal(r.body.state.https.url, null);
  ws.close();
});

// dev.5 security review of OD1. M2: phone access is turned on only through Kriya Host on the machine Kriya One runs
// on: another joined machine would publish ITS OWN 127.0.0.1 ports on the tailnet (and its name would become Kriya
// One's address and QR code), so with no local machine online the answer is no_host, nothing is asked of the other
// box, even when the panel names it. L4: the name the host reports must be a Tailscale name (*.ts.net) before it
// becomes Kriya One's address and QR code.
test('OD1 review: phone access only via the local Kriya Host; the reported name must be a ts.net name', async () => {
  assert.equal((await api('/api/one/https', { mode: 'off' })).status, 200);
  const calls: { box: string; action: string }[] = [];
  const join = async (label: string, url: string, answer: (args: any) => any) => {
    const jc = await api('/api/one/machines/join-code', { label, base: BASE });
    assert.equal(jc.status, 201, JSON.stringify(jc.body));
    const info = { hostname: label, os: 'linux', arch: 'arm64', version: '0.4.17', url, root: path.join(ROOT, `root-${label}`) };
    const joined = (await (await fetch(`${BASE}/host/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: jc.body.code, name: label, info }) })).json()) as any;
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/host/connect`, { headers: { authorization: `Bearer ${joined.key}` } } as any);
    await new Promise<void>((resolve, reject) => ((ws.onopen = () => resolve()), (ws.onerror = () => reject(new Error('ws refused')))));
    ws.send(JSON.stringify({ t: 'hello', info, caps: { cpus: 8, docker: true, gpus: [], jobs: ['claude'], tmux: true } }));
    ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.t !== 'call') return;
      if (m.op === 'tsserve') calls.push({ box: label, action: m.args.action });
      ws.send(JSON.stringify({ t: 'result', id: m.id, ok: true, result: m.op === 'tsserve' ? answer(m.args) : {} }));
    };
    return { ws, id: joined.id ?? joined.machine?.id };
  };
  const online = async (label: string) => {
    for (let i = 0; i < 40; i++) {
      const st = await api('/api/one/state');
      if ((st.body.https.hostMachines || []).some((m: any) => m.label === label && m.online)) return st.body.https;
      await new Promise((res) => setTimeout(res, 100));
    }
    throw new Error(`${label} never came online`);
  };
  const okOn = (dnsName: string) => () => ({ ok: true, state: 'on', dnsName, httpsPort: PORT + 10000, url: `https://${dnsName}:${PORT + 10000}` });

  // Another machine (reached over the LAN, not this one) is the only one online.
  const far = await join('far-box', 'http://10.0.0.7:8810', okOn('far-box.tail1234.ts.net'));
  const hs = await online('far-box');
  assert.equal(hs.canTurnOn, false, 'no Turn on button for another machine');
  let r = await api('/api/one/https/phone', { action: 'on' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.result.state, 'no_host');
  const farId = (hs.hostMachines || []).find((m: any) => m.label === 'far-box')?.id;
  r = await api('/api/one/https/phone', { action: 'on', machineId: farId });
  assert.equal(r.body.result.state, 'no_host', 'naming the other machine does not help');
  assert.deepEqual(calls, [], 'nothing asked of the other machine');
  assert.equal(r.body.state.https.mode, 'off');
  far.ws.close();

  // This machine's Kriya Host reports a name that isn't a Tailscale one: refused, nothing saved.
  const here = await join('here-box', BASE, okOn('evil.example'));
  await online('here-box');
  r = await api('/api/one/https/phone', { action: 'on' });
  assert.equal(r.body.result.ok, false, JSON.stringify(r.body.result));
  assert.equal(r.body.result.state, 'error');
  assert.equal(r.body.state.https.mode, 'off');
  assert.equal(r.body.state.https.url, null);
  assert.ok((calls as { box: string; action: string }[]).some((c) => c.box === 'here-box' && c.action === 'phone_on'));
  here.ws.close();
});
