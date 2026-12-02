#!/usr/bin/env node
// Kriya android-device host helper: the small piece that runs ON THE HOST (not in the agent container), as the user
// who owns the Cuttlefish install. The agent's android-device tool calls it to start, stop and check the phone; the
// screen, input and apps then go straight to adb (6520). Zero dependencies (Node 22+), one file plus ../lib/adb.mjs.
//
//   node android-helper.mjs                     # listens on 0.0.0.0:6580 (ANDROID_HELPER_PORT / _BIND)
//   GET  /health                                # no token: {ok, version}
//   GET  /status    (Bearer token)              # {state: stopped|starting|running|stopping, booted, android, rss_mb, cpu, ...}
//   POST /start     (Bearer token)              # boots it (about 25 s; 60 s the first time) and prepares it; 202 at once
//   POST /stop      (Bearer token)
//
// Token: ANDROID_HELPER_TOKEN, else ~/.config/kriya-android-helper/token (made on first run, mode 0600). The user
// copies it into the agent's secrets as ANDROID_HELPER_TOKEN (docs/APP-CANVAS.md); it is never printed in full.
//
// The device: CF_HOME (default ~/cuttlefish/play when it exists, else ~/cuttlefish/images) holds launch_cvd and the
// instance; it always starts with --resume=true, so installed apps and settings survive a stop/start. A separate
// instance home keeps /data on its own image, CF_HOME/userdata.img (made here once, sparse, CF_DATA_IMAGE_MB), used
// with --data_policy=use_existing. (With a --data_image that does not exist, assemble_cvd makes a new blank userdata
// inside the instance at every launch; on the next --resume it sees that OS-disk component newer than the composite
// and wipes the overlay, i.e. all of /data: every second start came up fresh.) A wipe that still happens (the base
// images really changed) is reported in /status as data_reset with an error. The display is a Pixel 9's
// (CF_DISPLAY, default width=1080,height=2424,dpi=420; empty for Cuttlefish's own).
//
// Egress proxy (ANDROID_HELPER_PROXY=0 turns it off): on hosts whose firewall drops forwarded traffic (Docker sets
// the FORWARD policy to DROP), the guest has no internet. The helper then serves a tiny HTTP/HTTPS (CONNECT) proxy on
// the Cuttlefish bridge (cvd-ebr's address, port 3128: reachable from the guest and the host only) and sets it as Android's
// global proxy after boot. It refuses private, loopback and link-local destinations, so apps on the phone can't
// reach services on the host or the LAN through it.
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Adb } from '../lib/adb.mjs';

export const VERSION = '1.0.0';
const E = process.env;
const HOME = os.homedir();
export const config = {
  port: Number(E.ANDROID_HELPER_PORT || 6580),
  bind: E.ANDROID_HELPER_BIND || '0.0.0.0',
  cfHome: E.CF_HOME || (fs.existsSync(path.join(HOME, 'cuttlefish/play/bin/launch_cvd')) ? path.join(HOME, 'cuttlefish/play') : path.join(HOME, 'cuttlefish/images')),
  images: E.CF_IMAGES || path.join(HOME, 'cuttlefish/images'),
  cpus: Number(E.CF_CPUS || 4),
  memMb: Number(E.CF_MEM_MB || 6144),
  gpu: E.CF_GPU || 'gfxstream',
  dataImageMb: Number(E.CF_DATA_IMAGE_MB || 24576),
  display: E.CF_DISPLAY ?? 'width=1080,height=2424,dpi=420',
  sg: E.CF_SG !== '0',
  adb: E.ANDROID_HELPER_ADB || '127.0.0.1:6520',
  proxy: E.ANDROID_HELPER_PROXY !== '0',
  proxyPort: Number(E.ANDROID_HELPER_PROXY_PORT || 3128),
  tokenFile: E.ANDROID_HELPER_TOKEN_FILE || path.join(HOME, '.config/kriya-android-helper/token'),
  // Tests replace the device with scripts: CF_START_CMD / CF_STOP_CMD (sh -c), CF_RUNNING_CMD (exit 0 = running).
  startCmd: E.CF_START_CMD || null,
  stopCmd: E.CF_STOP_CMD || null,
  runningCmd: E.CF_RUNNING_CMD || null,
  bootTimeoutMs: Number(E.CF_BOOT_TIMEOUT_MS || 180000),
};
const log = (...a) => console.log(new Date().toISOString(), ...a);
/** cvd-ebr's IPv4 address (made by cuttlefish-host-resources: the guest's router reaches the host there), port 3128.
 * Looked up again at every start: the bridge may come up after the helper did. */
function bridgeBind(ifaces = os.networkInterfaces()) {
  if (E.ANDROID_HELPER_PROXY_BIND) return E.ANDROID_HELPER_PROXY_BIND;
  const a = (ifaces[E.ANDROID_HELPER_BRIDGE || 'cvd-ebr'] ?? []).find((x) => x.family === 'IPv4');
  return a ? `${a.address}:${config.proxyPort}` : null;
}

export function token() {
  if (E.ANDROID_HELPER_TOKEN) return E.ANDROID_HELPER_TOKEN;
  try { return fs.readFileSync(config.tokenFile, 'utf8').trim(); } catch {}
  fs.mkdirSync(path.dirname(config.tokenFile), { recursive: true, mode: 0o700 });
  const t = crypto.randomBytes(24).toString('base64url');
  fs.writeFileSync(config.tokenFile, `${t}\n`, { mode: 0o600 });
  log(`made a token in ${config.tokenFile} (${t.slice(0, 4)}…): put it in the agent's secrets as ANDROID_HELPER_TOKEN`);
  return t;
}

// ---------------------------------------------------------------- the device
const sh = (cmd, opts = {}) => new Promise((resolve) => execFile('sh', ['-c', cmd], { timeout: opts.timeout ?? 30000, maxBuffer: 8e6, env: { ...E, ...opts.env } }, (err, stdout, stderr) => resolve({ code: err ? (err.code ?? 1) : 0, out: `${stdout}${stderr}` })));
const q = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
// launch_cvd needs the kvm and cvdnetwork groups; a service started before the user joined them lacks them.
const inGroups = () => { try { return ['kvm', 'cvdnetwork'].every((g) => fs.readFileSync('/etc/group', 'utf8').split('\n').some((l) => l.startsWith(`${g}:`) && process.getgroups().includes(Number(l.split(':')[2])))); } catch { return true; } };
const withGroups = (cmd, c = config) => (c.sg === false || inGroups() ? cmd : `sg cvdnetwork -c ${q(`sg kvm -c ${q(cmd)}`)}`);

const ownHome = (c) => c.cfHome !== c.images; // a separate instance home: its own data image, the stock images read-only
const dataImage = (c) => path.join(c.cfHome, 'userdata.img');
export function launchCmd(c = config) {
  if (c.startCmd) return c.startCmd;
  const display = c.display ?? config.display;
  const flags = ['--daemon', '--report_anonymous_usage_stats=n', `--system_image_dir=${q(c.images)}`, `--cpus=${c.cpus}`, `--memory_mb=${c.memMb}`,
    `--gpu_mode=${c.gpu}`, '--start_webrtc=true', '--resume=true', ...(display ? [`--display0=${q(display)}`] : []),
    ...(ownHome(c) ? [`--instance_dir=${q(path.join(c.cfHome, 'cuttlefish'))}`, `--assembly_dir=${q(path.join(c.cfHome, 'assembly'))}`, `--data_image=${q(dataImage(c))}`, '--data_policy=use_existing'] : [])];
  return withGroups(`cd ${q(c.cfHome)} && HOME=${q(c.cfHome)} ./bin/launch_cvd ${flags.join(' ')}`, c);
}
/** The separate instance home's data image: made once as a sparse blank file (Android formats it on the first boot). */
export function ensureDataImage(c = config) {
  if (c.startCmd || !ownHome(c)) return false;
  const f = dataImage(c);
  try { if (fs.statSync(f).size > 0) return false; } catch {}
  const fd = fs.openSync(f, 'w', 0o664);
  try { fs.ftruncateSync(fd, c.dataImageMb * 1024 * 1024); } finally { fs.closeSync(fd); }
  log(`made a blank ${c.dataImageMb} MB data image ${f} (the first boot formats it)`);
  return true;
}
/** Did assemble_cvd throw the overlay (all of /data) away at this launch? */
function overlayWiped(c = config) {
  // launch_cvd writes it under the instance dir (CF_HOME/cuttlefish/assembly; CF_HOME/assembly is a symlink to it)
  for (const d of [path.join(c.cfHome, 'cuttlefish', 'assembly'), path.join(c.cfHome, 'assembly')]) {
    try { return /making the overlay incompatible|Wiping the overlay/.test(fs.readFileSync(path.join(d, 'assemble_cvd.log'), 'utf8')); } catch {}
  }
  return false;
}
const stopCmd = (c = config) => c.stopCmd || withGroups(`cd ${q(c.cfHome)} && HOME=${q(c.cfHome)} ./bin/stop_cvd`, c);
const running = async () => (config.runningCmd ? (await sh(config.runningCmd)).code === 0 : (await sh(`pgrep -u ${os.userInfo().uid} -x run_cvd`)).code === 0);

const S = { state: 'unknown', since: Date.now(), error: null, boot: null, prepared: false, op: null, dataReset: null };
const set = (state, extra = {}) => { Object.assign(S, { state, since: Date.now(), ...extra }); log(`device ${state}${extra.error ? `: ${extra.error}` : ''}`); };

function adbConn() {
  const [host, port] = config.adb.split(':');
  return new Adb({ host, port: Number(port), keyDir: path.join(path.dirname(config.tokenFile), 'adb'), timeoutMs: 4000 });
}
async function deviceProps() {
  const a = adbConn();
  try {
    await a.connect();
    const o = await a.sh('getprop sys.boot_completed; getprop ro.build.version.release; getprop ro.product.model; settings get global http_proxy', { timeoutMs: 5000 });
    const [boot, release, model, proxy] = o.split('\n').map((s) => s.trim());
    return { booted: boot === '1', android: release, model, proxy: proxy && proxy !== 'null' && proxy !== ':0' ? proxy : null };
  } catch { return { booted: false }; } finally { a.close(); }
}

/** After boot: no lock screen, stays awake, the egress proxy when on. */
export async function prepare() {
  const a = adbConn();
  try {
    await a.connect();
    const cmds = ['locksettings set-disabled true', 'svc power stayon true', 'settings put system screen_off_timeout 2147483647', 'settings put global captive_portal_mode 0', 'input keyevent KEYCODE_WAKEUP', 'wm dismiss-keyguard'];
    const px = await ensureProxy();
    cmds.push(px ? `settings put global http_proxy ${px}` : 'settings put global http_proxy :0');
    for (const c of cmds) await a.sh(c, { timeoutMs: 10000 }).catch(() => {});
    S.prepared = true;
  } finally { a.close(); }
}

async function waitBoot() {
  const until = Date.now() + config.bootTimeoutMs;
  while (Date.now() < until) {
    if ((await deviceProps()).booted) return true;
    await new Promise((r) => setTimeout(r, 1500));
  }
  return false;
}

export async function start() {
  if (S.op) return S.state;
  if (await running()) {
    if (!S.prepared && (await deviceProps()).booted) await prepare().catch(() => {});
    return 'running';
  }
  S.op = (async () => {
    const t0 = Date.now();
    set('starting', { error: null, prepared: false, dataReset: null });
    try { ensureDataImage(); } catch (e) { return set('stopped', { error: `data image: ${e.message}` }); }
    const r = await sh(launchCmd(), { timeout: config.bootTimeoutMs + 30000 });
    if (r.code !== 0 && !(await running())) return set('stopped', { error: `launch failed (${r.code}): ${r.out.trim().split('\n').slice(-3).join(' | ').slice(0, 300)}` });
    const wiped = !config.startCmd && overlayWiped();
    const why = wiped ? { error: 'Cuttlefish wiped the data overlay at this start (it found the base images changed): apps and settings are gone' } : {};
    S.dataReset = wiped;
    if (!(await waitBoot())) return set('running', { error: 'started, but Android did not finish booting', ...why });
    await prepare().catch((e) => log(`prepare: ${e.message}`));
    set('running', { boot: Math.round((Date.now() - t0) / 1000), ...why });
  })().finally(() => { S.op = null; });
  return 'starting';
}

/** stop_cvd kills the VM at once (under a second), so whatever Android still had in its page cache (an app installed
 * seconds before) was lost: flush its filesystems first. Best effort: a hung guest must still stop. */
async function flushGuest() {
  const a = adbConn();
  try { await a.connect(); await a.sh('sync', { timeoutMs: 20000 }); } catch (e) { log(`stop: guest sync failed (${e.message}); stopping anyway`); } finally { a.close(); }
}

export async function stop() {
  if (S.op) await S.op;
  if (!(await running())) { set('stopped'); return 'stopped'; }
  set('stopping');
  await flushGuest();
  const r = await sh(stopCmd(), { timeout: 60000 });
  set(await running() ? 'running' : 'stopped', r.code ? { error: `stop: ${r.out.trim().slice(-200)}` } : {});
  return S.state;
}

const ps = () => sh(`ps -o rss=,pcpu=,comm= -u ${os.userInfo().uid}`).then(({ out }) => {
  let rss = 0, cpu = 0;
  for (const l of out.split('\n')) { const m = /^\s*(\d+)\s+([\d.]+)\s+(crosvm|run_cvd|webRTC|secure_env|modem_simulator|operator_proxy|process_restart|socket_vsock_pr|log_tee|kernel_log_moni|tombstone_recei|metrics|netsimd|casimir|wmediumd|openwrt.*)$/.exec(l); if (m) { rss += Number(m[1]); cpu += Number(m[2]); } }
  return { rss_mb: Math.round(rss / 1024), cpu_pct: Math.round(cpu) };
});

export async function status() {
  const up = await running();
  if (!S.op) S.state = up ? 'running' : 'stopped';
  const out = { state: S.state, since: new Date(S.since).toISOString(), error: S.error, instance: config.cfHome, adb_port: Number(config.adb.split(':')[1]), proxy: proxyAt, boot_seconds: S.boot, data_reset: S.dataReset };
  if (up) Object.assign(out, await deviceProps(), await ps());
  return out;
}

// ---------------------------------------------------------------- the egress proxy for the guest
const PRIVATE = [/^0\./, /^10\./, /^127\./, /^169\.254\./, /^172\.(1[6-9]|2\d|3[01])\./, /^192\.168\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, /^(::1?|fe80:|fc|fd)/i, /^::ffff:(10|127|192\.168|169\.254)\./i];
export const isPrivate = (ip) => PRIVATE.some((r) => r.test(ip));
/** The host's addresses, IPv4 first (many hosts have no IPv6 route); refused when any of them is private. */
async function publicAddresses(host) {
  const ips = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true })).map((a) => a.address);
  if (!ips.length || ips.some(isPrivate)) throw new Error('private destination');
  return [...ips.filter((ip) => net.isIPv4(ip)), ...ips.filter((ip) => !net.isIPv4(ip))];
}
/** Connect to the first address that answers. */
function connectAny(ips, port) {
  return new Promise((resolve, reject) => {
    const next = (i) => {
      if (i >= ips.length) return reject(new Error('unreachable'));
      const c = net.connect({ host: ips[i], port, timeout: 8000 });
      const fail = () => { c.destroy(); next(i + 1); };
      c.once('error', fail);
      c.once('timeout', fail);
      c.once('connect', () => { c.removeListener('error', fail); c.removeListener('timeout', fail); c.setTimeout(0); resolve(c); });
    };
    next(0);
  });
}

export function proxyServer() {
  const srv = http.createServer(async (req, res) => {
    let u;
    try { u = new URL(req.url); } catch { res.writeHead(400); return res.end(); }
    let ips;
    try { ips = await publicAddresses(u.hostname); } catch { res.writeHead(403); return res.end('refused'); }
    const ip = ips[0];
    const up = http.request({ host: ip, port: u.port || 80, path: u.pathname + u.search, method: req.method, headers: { ...req.headers, host: u.host }, setHost: false }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(up);
  });
  srv.on('connect', async (req, sock, head) => {
    const m = /^\[?([^\]]+?)\]?:(\d+)$/.exec(req.url);
    sock.on('error', () => {});
    if (!m) return sock.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    let ips;
    try { ips = await publicAddresses(m[1]); } catch { return sock.end('HTTP/1.1 403 Forbidden\r\n\r\n'); }
    let up;
    try { up = await connectAny(ips, Number(m[2])); } catch { return sock.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); }
    sock.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head?.length) up.write(head);
    up.pipe(sock); sock.pipe(up);
    up.on('error', () => sock.destroy());
    sock.on('close', () => up.destroy());
  });
  return srv;
}

let proxySrv = null, proxyAt = null, proxyNoted = false;
/** Serve the egress proxy on the bridge if it exists now (again at every start); its address, or null. */
export async function ensureProxy(ifaces) {
  if (!config.proxy) return null;
  const want = bridgeBind(ifaces);
  if (!want) {
    if (!proxyNoted) log('egress proxy: no cvd-ebr bridge yet (is cuttlefish-host-resources running?); tried again at the next start');
    proxyNoted = true;
    return proxyAt;
  }
  if (proxySrv && proxyAt === want) return proxyAt;
  await stopProxy();
  const [h, p] = [want.slice(0, want.lastIndexOf(':')), Number(want.slice(want.lastIndexOf(':') + 1))];
  const srv = proxyServer();
  try {
    await new Promise((resolve, reject) => { srv.once('error', reject); srv.listen(p, h, resolve); });
  } catch (e) { log(`egress proxy ${want}: ${e.message} (the device keeps its own network)`); return null; }
  srv.on('error', (e) => log(`egress proxy ${want}: ${e.message}`));
  proxySrv = srv; proxyAt = want;
  log(`egress proxy for the guest on ${want}`);
  return proxyAt;
}
export async function stopProxy() {
  if (!proxySrv) return;
  const s = proxySrv;
  proxySrv = null; proxyAt = null;
  s.closeAllConnections?.();
  await new Promise((r) => s.close(() => r()));
}

// ---------------------------------------------------------------- HTTP API
export function api(tok = token()) {
  const json = (res, code, v) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(v)); };
  return http.createServer(async (req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    try {
      if (p === '/health') return json(res, 200, { ok: true, version: VERSION, service: 'kriya-android-helper' });
      const given = Buffer.from(String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, ''));
      const want = Buffer.from(tok);
      if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) return json(res, 401, { error: 'bad or missing token (Authorization: Bearer <ANDROID_HELPER_TOKEN>)' });
      if (p === '/status' && req.method === 'GET') return json(res, 200, await status());
      if (p === '/start' && req.method === 'POST') { const st = await start(); return json(res, st === 'starting' ? 202 : 200, { state: st }); }
      if (p === '/stop' && req.method === 'POST') return json(res, 200, { state: await stop() });
      return json(res, 404, { error: 'not found' });
    } catch (e) { return json(res, 500, { error: e.message }); }
  });
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('android-helper.mjs')) {
  const tok = token();
  api(tok).listen(config.port, config.bind, () => log(`android helper ${VERSION} on ${config.bind}:${config.port}; device ${config.cfHome}; adb ${config.adb}`));
  ensureProxy();
}
