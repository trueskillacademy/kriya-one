// browserd: the one process that holds Chromium (SEC1 part 3). It starts Chromium with --remote-debugging-pipe (no
// debugging port anywhere), owns the pipe, and serves the tool's processes on a Unix socket (lib/sockcdp.mjs has the
// wire format and where the socket is). In the agent image it runs as the user `kriya-browser` (started through
// `sudo -u kriya-browser bin/kriya-browserd`, the one command `agent` may run as it), so Chromium and its profile
// (cookies, logins, storage: 0700) are out of the session user's reach; the socket is in kriya-browser's folder,
// where the session user can't plant a fake browser. Without that user (a dev checkout, a data folder that doesn't
// keep owners) it runs as the caller, the same way.
//
// One pipe, many clients: every client gets its own flat CDP sessions. A page client ({connect: "page"}) is attached
// to its target by the broker and sees a plain page connection (no sessionId), as on a DevTools WebSocket; the child
// sessions it makes (Target.setAutoAttach for frames) stay its own. A browser client sees the browser target; the
// sessions it attaches (or auto-attaches) are its own; events without a session go to every browser client.
//
// What no client may do, whatever it is (the guard, refusal() below, unit-tested in test/browserd-test.mjs):
// dump the profile's cookies (Network.getAllCookies, Network.getCookies, Storage.getCookies of the default context),
// open file:, chrome:, devtools: or view-source: pages, upload a file the browser user owns (its own profile) or
// download into a folder outside its transfer folder. Files to upload are copied into a folder only it reads first,
// so a link swapped in later can't point Chromium at its own profile.
//
//   node lib/browserd.mjs '<json options>'   (the tool's ensureBrowser does it; options: launchOptions())
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { chromiumSandbox, launchArgs } from './engine.mjs';
import { ISOLATED_RUN, ensureSocketDir, frame, framer, jsonRequest, removeSocketDir, unixSocketPath, userUid } from './sockcdp.mjs';

const REFUSED_SCHEMES = new Set(['file:', 'chrome:', 'chrome-untrusted:', 'devtools:', 'view-source:', 'chrome-extension:', 'chrome-search:']);

/** Why a client's CDP command is refused, or null. `ctx` = { transfer, profile }. */
export function refusal(method, params = {}, ctx = {}) {
  const urlBad = (u) => {
    if (u == null || u === '') return null;
    let scheme;
    try { scheme = new URL(String(u)).protocol.toLowerCase(); } catch { return null; } // relative / bad: Chromium's call
    return REFUSED_SCHEMES.has(scheme) ? `${scheme} pages are not opened in this browser` : null;
  };
  switch (method) {
    case 'Network.getAllCookies':
    case 'Network.getCookies':
      return 'the browser\'s cookies are not handed out';
    case 'Storage.getCookies':
      return params.browserContextId ? null : 'the browser\'s cookies are not handed out (only a private session\'s)';
    case 'Target.exposeDevToolsProtocol':
    case 'Browser.setDownloadBehavior':
    case 'Page.setDownloadBehavior': {
      if (method === 'Target.exposeDevToolsProtocol') return 'not available';
      if (params.behavior && params.behavior !== 'allow' && params.behavior !== 'allowAndName') return null;
      if (!params.downloadPath) return null;
      return inside(params.downloadPath, ctx.transfer) ? null : `downloads go only under ${ctx.transfer}`;
    }
    case 'Page.navigate':
      return urlBad(params.url);
    case 'Target.createTarget':
      return urlBad(params.url);
    case 'Input.dispatchDragEvent':
      return params.data?.files?.length ? 'files are attached with DOM.setFileInputFiles' : null;
    case 'DOM.setFileInputFiles':
      for (const f of params.files ?? []) if (ctx.profile && inside(f, ctx.profile)) return 'the browser\'s own data is never uploaded';
      return null;
    default:
      return null;
  }
}

const realp = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(String(p)); } };
function inside(p, root) {
  if (!root) return false;
  const r = realp(root), x = realp(p);
  return x === r || x.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
}

/** A root-owned file nobody else can change, in root-owned folders (strict mode: no program of the caller's choice). */
function trusted(exe) {
  try {
    let p = fs.realpathSync(exe);
    const st = fs.statSync(p);
    if (!st.isFile() || st.uid !== 0 || st.mode & 0o022) return false;
    for (p = path.dirname(p); ; p = path.dirname(p)) {
      const d = fs.statSync(p);
      if (d.uid !== 0 || d.mode & 0o022) return false;
      if (p === '/') return true;
    }
  } catch { return false; }
}

// ---------------------------------------------------------------- start
function copyFromFd(srcFd, destPath) {
  const dstFd = fs.openSync(destPath, 'w', 0o600);
  const buf = Buffer.allocUnsafe(64 * 1024);
  try {
    let pos = 0;
    for (;;) {
      const n = fs.readSync(srcFd, buf, 0, buf.length, pos);
      if (n <= 0) break;
      fs.writeSync(dstFd, buf, 0, n);
      pos += n;
    }
  } finally {
    fs.closeSync(dstFd);
  }
}

function main() {
  const opts = JSON.parse(process.argv[2] || '{}');
  const hasUid = typeof process.getuid === 'function';
  const me = hasUid ? process.getuid() : null;
  const useTcp = process.platform === 'win32' || process.env.WEB_BROWSER_TRANSPORT === 'tcp';
  // Running as kriya-browser (through sudo): nothing from the caller is taken on trust.
  const strict = !useTcp && process.env.KRIYA_RUNTIME !== 'native' && ((hasUid && me === userUid()) || process.env.WEB_BROWSER_STRICT === '1');
  const state = path.resolve(String(opts.state || ''));
  const profile = path.join(state, 'profile');
  const run = strict ? (process.env.WEB_BROWSER_STRICT === '1' && opts.run ? path.resolve(opts.run) : ISOLATED_RUN) : path.resolve(opts.run || path.join(state, 'browserd'));
  const die = (msg) => { console.error(`browserd: ${msg}`); process.exit(2); };
  if (!opts.state) die('no state folder');
  if (strict) {
    let st;
    try { st = fs.statSync(profile); } catch { die(`no profile at ${profile} (the entrypoint makes it)`); }
    if (hasUid && st.uid !== me) die(`the profile ${profile} is not this user's`);
    try { if (hasUid && fs.statSync(run).uid !== me) die(`${run} is not this user's`); } catch { die(`no ${run}`); }
  } else {
    fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
    fs.mkdirSync(run, { recursive: true, mode: 0o700 });
  }
  if (process.platform !== 'win32') {
    try { process.umask(strict ? 0o007 : 0o077); } catch {}
    try { fs.chmodSync(profile, 0o700); } catch {}
  }
  // NAT-BRSOCK1: a short socket path when <run>/browserd.sock is past the sun_path limit (a long home folder on a Mac).
  const sock = useTcp ? path.join(run, 'browserd.endpoint.json') : unixSocketPath(run);
  if (!useTcp) {
    try { ensureSocketDir(sock); } catch (e) { die(e.message); }
  }
  const token = useTcp ? crypto.randomBytes(32).toString('hex') : null;
  const transfer = path.join(run, 'transfer');
  const incoming = path.join(transfer, 'incoming');
  const uploads = path.join(transfer, 'uploads');
  const sealed = path.join(run, 'sealed'); // upload copies only this user reads
  const home = path.join(run, 'home');
  for (const [d, m] of [[transfer, strict ? 0o770 : 0o700], [incoming, strict ? 0o770 : 0o700], [uploads, strict ? 0o770 : 0o700], [sealed, 0o700], [home, 0o700]]) {
    fs.mkdirSync(d, { recursive: true });
    try { fs.chmodSync(d, m); } catch {}
  }
  return { opts, strict, me, state, profile, run, sock, useTcp, token, transfer, incoming, uploads, sealed, home };
}

async function start() {
  const S = main();
  const { opts, strict, profile, run, sock, useTcp, token } = S;
  // One broker per socket: one that answers is left alone.
  if (await jsonRequest(sock, '/json/version', 1500).then(() => true, () => false)) {
    console.error('browserd: already running');
    process.exit(0);
  }
  fs.rmSync(sock, { force: true });
  for (const f of ['SingletonLock', 'SingletonSocket', 'SingletonCookie', 'DevToolsActivePort']) fs.rmSync(path.join(profile, f), { force: true }); // left by a crash / 0.4.11
  fs.mkdirSync(path.join(profile, 'Default'), { recursive: true, mode: 0o700 });
  const prefs = path.join(profile, 'Default', 'Preferences');
  if (!fs.existsSync(prefs)) fs.writeFileSync(prefs, JSON.stringify({ session: { restore_on_startup: 1 } }), { mode: 0o600 }); // reopen the last tabs

  // Chromium: a program the caller may not choose in strict mode.
  const cands = [opts.exe, '/usr/local/bin/chromium'].filter(Boolean);
  const exe = cands.find((c) => fs.existsSync(c) && (!strict || trusted(c)));
  if (!exe) throw new Error(`no Chromium${strict ? ' (a root-owned one)' : ''} among ${cands.join(', ')}`);
  const vp = { width: Math.min(4000, Math.max(200, Number(opts.viewport?.width) || 1280)), height: Math.min(4000, Math.max(200, Number(opts.viewport?.height) || 800)) };
  const userAgent = String(opts.userAgent || '').replace(/[\0-\x1f]/g, ' ').slice(0, 400);
  const display = opts.display === 'virtual' && /^:\d{1,4}$/.test(opts.displayEnv || '') ? 'virtual' : 'headless';
  const gpuMemMb = Number.isInteger(opts.gpuMemMb) && opts.gpuMemMb > 0 ? opts.gpuMemMb : null;
  const sandbox = chromiumSandbox({ exe });
  if (sandbox.noSandbox) console.error(`browserd: Chromium without its sandbox (${sandbox.reason})`);
  // UPG4: the build that started this broker (browser.mjs retireStaleBroker replaces one of another build).
  const build = typeof opts.build === 'string' && /^[0-9A-Za-z][0-9A-Za-z.+_:-]{0,119}$/.test(opts.build) ? opts.build : null;
  const args = launchArgs({ profile, viewport: vp, userAgent, display, gpu: opts.gpu === true, gpuMemMb, exe, noSandbox: sandbox.noSandbox });
  // Tests only (never in strict mode): extra switches such as --host-resolver-rules.
  if (!strict && Array.isArray(opts.extraArgs)) args.push(...opts.extraArgs.map(String).filter((x) => /^--[a-z][\w-]*(=.*)?$/.test(x) && !/remote-debugging|user-data-dir/.test(x)));
  const base = strict ? { PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', LANG: process.env.LANG || 'C.UTF-8', ...(process.env.TZ ? { TZ: process.env.TZ } : {}) } : { ...process.env };
  const env = { ...base, HOME: strict ? S.home : base.HOME || S.home };
  if (!opts.gpu) for (const k of ['VK_ICD_FILENAMES', 'VK_DRIVER_FILES', 'VK_ADD_DRIVER_FILES']) delete env[k];
  if (display === 'virtual') env.DISPLAY = opts.displayEnv;
  if (typeof opts.pulse === 'string' && /^unix:\/[\w./-]+$/.test(opts.pulse)) env.PULSE_SERVER = opts.pulse;
  const log = fs.openSync(path.join(run, 'chrome.log'), 'a');
  const chrome = spawn(exe, args, { stdio: ['ignore', log, log, 'pipe', 'pipe'], env, detached: false, windowsHide: true });
  fs.closeSync(log);
  const toChrome = chrome.stdio[3], fromChrome = chrome.stdio[4];
  const broker = new Broker(S, (m) => toChrome.write(frame(m)));
  fromChrome.on('data', framer((f) => broker.fromChrome(f)));
  const server = net.createServer((c) => broker.client(c));
  // NAT-TESTSAFE2: a Chromium still there when the broker quits (a headless Chrome that ignored SIGTERM) is killed, not left.
  const quit = (code) => { if (chrome.exitCode === null && chrome.signalCode === null) { try { chrome.kill('SIGKILL'); } catch {} } try { server.close(); } catch {} fs.rmSync(sock, { force: true }); removeSocketDir(sock); fs.rmSync(path.join(run, 'browserd.json'), { force: true }); process.exit(code); };
  chrome.on('exit', (code, sig) => { console.error(`browserd: Chromium exited (${code ?? sig})`); quit(0); });
  for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => { try { chrome.kill('SIGTERM'); } catch {} setTimeout(() => quit(0), 3000).unref(); });
  // Up when it answers on the pipe.
  await broker.call('Browser.getVersion', {}, 30000);
  if (useTcp) {
    await new Promise((r, j) => server.listen(0, '127.0.0.1', r).on('error', j));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const tmp = `${sock}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ host: '127.0.0.1', port, token, pid: process.pid, at: Date.now() }), { mode: 0o600 });
    fs.renameSync(tmp, sock);
    fs.writeFileSync(path.join(run, 'browserd.json'), JSON.stringify({ pid: process.pid, chromePid: chrome.pid, uid: S.me, strict, build, transport: 'tcp', port, exe, args: args.filter((a) => !a.startsWith('--user-agent=')), at: Date.now() }), { mode: 0o600 });
    console.error(`browserd: up (pid ${process.pid}, Chromium ${chrome.pid}, tcp 127.0.0.1:${port}) via ${sock}`);
  } else {
    await new Promise((r, j) => server.listen(sock, r).on('error', j));
    try { fs.chmodSync(sock, strict ? 0o660 : 0o600); } catch {}
    fs.writeFileSync(path.join(run, 'browserd.json'), JSON.stringify({ pid: process.pid, chromePid: chrome.pid, uid: S.me, strict, build, transport: 'unix', exe, args: args.filter((a) => !a.startsWith('--user-agent=')), at: Date.now() }), { mode: 0o600 });
    console.error(`browserd: up (pid ${process.pid}, Chromium ${chrome.pid}, ${strict ? 'strict' : 'as the caller'}) on ${sock}`);
  }
}

// ---------------------------------------------------------------- the multiplexer
class Broker {
  constructor(S, write) {
    this.S = S; this.write = write;
    this.n = 0;
    this.pending = new Map(); // broker id -> { client, id, method, params } | { resolve, reject }
    this.owner = new Map(); // sessionId -> client
    this.attaching = new Map(); // targetId -> [client] (Target.attachToTarget in flight)
    this.autoOwner = null; // the browser client that asked for browser-level auto-attach
    this.clients = new Set();
  }

  call(method, params = {}, timeout = 10000, sessionId) {
    const id = ++this.n;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.pending.delete(id); reject(new Error(`${method} timed out`)); }, timeout);
      this.pending.set(id, { resolve: (v) => (clearTimeout(t), resolve(v)), reject: (e) => (clearTimeout(t), reject(e)) });
      this.write({ id, method, params, ...(sessionId ? { sessionId } : {}) });
    });
  }

  send(c, m) {
    if (!c.sock.destroyed) c.sock.write(frame(m));
  }

  client(sock) {
    const c = { sock, kind: null, root: null, targetId: null, sessions: new Set(), open: true };
    sock.on('error', () => {});
    sock.on('close', () => this.drop(c));
    sock.on('data', framer((f) => this.fromClient(c, f).catch((e) => this.send(c, { error: e.message }))));
  }

  drop(c) {
    if (!c.open) return;
    c.open = false;
    this.clients.delete(c);
    if (this.autoOwner === c) this.autoOwner = null;
    for (const [k, v] of this.pending) if (v.client === c) this.pending.delete(k);
    // Its sessions end with it (a closed DevTools WebSocket did the same); children go with their parents.
    for (const sid of c.sessions) {
      this.owner.delete(sid);
      if (sid === c.root || c.top?.has(sid)) this.call('Target.detachFromTarget', { sessionId: sid }, 5000).catch(() => {});
    }
  }

  async fromClient(c, f) {
    let m;
    try { m = JSON.parse(f); } catch { return; }
    if (!c.kind) return this.hello(c, m);
    if (typeof m.id !== 'number' || typeof m.method !== 'string') return;
    const params = m.params ?? {};
    const no = refusal(m.method, params, { transfer: this.S.transfer, profile: this.S.profile });
    if (no) return this.send(c, { id: m.id, error: { code: -32000, message: `refused: ${no}` }, ...(m.sessionId ? { sessionId: m.sessionId } : {}) });
    let sessionId = m.sessionId;
    if (sessionId && !c.sessions.has(sessionId)) return this.send(c, { id: m.id, error: { code: -32001, message: 'Session with given id not found.' }, sessionId });
    if (!sessionId && c.kind === 'page') sessionId = c.root;
    let p = params;
    if (m.method === 'DOM.setFileInputFiles') {
      try { p = { ...params, files: params.files.map((x) => this.seal(x)) }; } catch (e) { return this.send(c, { id: m.id, error: { code: -32000, message: `refused: ${e.message}` }, ...(m.sessionId ? { sessionId: m.sessionId } : {}) }); }
    }
    if (m.method === 'Target.attachToTarget') {
      p = { ...params, flatten: true };
      if (!this.attaching.has(params.targetId)) this.attaching.set(params.targetId, []);
      this.attaching.get(params.targetId).push(c);
    }
    if (m.method === 'Target.attachToBrowserTarget') p = params;
    if (m.method === 'Target.setAutoAttach') {
      p = { ...params, flatten: true };
      if (!sessionId && c.kind === 'browser' && params.autoAttach) this.autoOwner = c;
    }
    const id = ++this.n;
    this.pending.set(id, { client: c, id: m.id, method: m.method, params: p, sid: m.sessionId });
    this.write({ id, method: m.method, params: p, ...(sessionId ? { sessionId } : {}) });
  }

  /** A file to upload, copied into the folder only this user reads: Chromium reads the copy later (when the form
   *  is sent), and a link put in place of the original meanwhile changes nothing. */
  seal(file) {
    const real = fs.realpathSync(String(file));
    if (inside(real, this.S.profile) || inside(real, this.S.run) && !inside(real, this.S.transfer)) throw new Error('the browser\'s own data is never uploaded');
    const fd = fs.openSync(real, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile()) throw new Error(`${path.basename(real)} is not a file`);
      if (this.S.strict && st.uid === this.S.me) throw new Error('the browser\'s own files are never uploaded');
      const dir = path.join(this.S.sealed, crypto.randomBytes(8).toString('hex'));
      fs.mkdirSync(dir, { mode: 0o700 });
      const dest = path.join(dir, path.basename(real));
      copyFromFd(fd, dest);
      this.sweep();
      return dest;
    } finally { fs.closeSync(fd); }
  }

  /** Upload copies older than a day go. */
  sweep() {
    const old = Date.now() - 86400_000;
    try { for (const d of fs.readdirSync(this.S.sealed)) { const p = path.join(this.S.sealed, d); if (fs.statSync(p).mtimeMs < old) fs.rmSync(p, { recursive: true, force: true }); } } catch {}
  }

  async hello(c, m) {
    if (this.S.token) {
      const given = Buffer.from(String(m?.token ?? ''), 'utf8');
      const want = Buffer.from(this.S.token, 'utf8');
      if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) {
        this.send(c, { error: 'unauthorized' });
        return c.sock.end();
      }
    }
    if (m.json) {
      try { this.send(c, { ok: await this.json(String(m.json)) }); } catch (e) { this.send(c, { error: e.message }); }
      return c.sock.end();
    }
    if (m.connect === 'browser') {
      c.kind = 'browser';
      c.top = new Set();
      this.clients.add(c);
      return this.send(c, { ok: true });
    }
    if (m.connect === 'page' && typeof m.targetId === 'string') {
      const id = m.targetId;
      if (!this.attaching.has(id)) this.attaching.set(id, []);
      const me = { internal: c };
      this.attaching.get(id).push(me);
      try {
        const { sessionId } = await this.call('Target.attachToTarget', { targetId: id, flatten: true }, 10000);
        c.kind = 'page'; c.root = sessionId; c.targetId = id;
        c.sessions.add(sessionId);
        this.owner.set(sessionId, c);
        this.clients.add(c);
        if (!c.open) return this.drop(c);
        return this.send(c, { ok: true });
      } catch (e) {
        this.send(c, { error: `no such target ${id}: ${e.message}` });
        return c.sock.end();
      } finally {
        const q = this.attaching.get(id);
        if (q) { const i = q.indexOf(me); if (i >= 0) q.splice(i, 1); if (!q.length) this.attaching.delete(id); }
      }
    }
    this.send(c, { error: 'bad hello' });
    c.sock.end();
  }

  /** The DevTools HTTP endpoints, over the pipe. */
  async json(p) {
    const entry = (t) => ({ id: t.targetId, type: t.type, title: t.title, url: t.url, attached: t.attached, ...(t.openerId ? { openerId: t.openerId } : {}), ...(t.browserContextId ? { browserContextId: t.browserContextId } : {}), webSocketDebuggerUrl: `kriya-browser:page/${encodeURIComponent(t.targetId)}` });
    if (p === '/json/version') {
      const v = await this.call('Browser.getVersion');
      return { Browser: v.product, 'Protocol-Version': v.protocolVersion, 'User-Agent': v.userAgent, webSocketDebuggerUrl: 'kriya-browser:browser' };
    }
    if (p === '/json/list' || p === '/json') {
      const { targetInfos } = await this.call('Target.getTargets');
      return targetInfos.filter((t) => t.type !== 'browser' && t.type !== 'tab').map(entry);
    }
    let m;
    if ((m = /^\/json\/new(?:\?(.*))?$/.exec(p))) {
      const url = m[1] ? decodeURIComponent(m[1]) : 'about:blank';
      const no = refusal('Target.createTarget', { url });
      if (no) throw new Error(`refused: ${no}`);
      const { targetId } = await this.call('Target.createTarget', { url });
      const { targetInfo } = await this.call('Target.getTargetInfo', { targetId });
      return entry(targetInfo);
    }
    if ((m = /^\/json\/close\/(.+)$/.exec(p))) {
      await this.call('Target.closeTarget', { targetId: decodeURIComponent(m[1]) });
      return 'Target is closing';
    }
    if ((m = /^\/json\/activate\/(.+)$/.exec(p))) {
      await this.call('Target.activateTarget', { targetId: decodeURIComponent(m[1]) });
      return 'Target activated';
    }
    throw new Error(`unknown endpoint ${p}`);
  }

  fromChrome(f) {
    let m;
    try { m = JSON.parse(f); } catch { return; }
    if (m.id != null) {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (p.resolve) return m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result ?? {});
      const c = p.client;
      if (!c.open) return;
      if (!m.error && p.method === 'Target.attachToTarget' && m.result?.sessionId) {
        c.sessions.add(m.result.sessionId);
        if (!p.sid) c.top?.add(m.result.sessionId);
        this.owner.set(m.result.sessionId, c);
      }
      if (!m.error && p.method === 'Target.attachToBrowserTarget' && m.result?.sessionId) {
        c.sessions.add(m.result.sessionId);
        c.top?.add(m.result.sessionId);
        this.owner.set(m.result.sessionId, c);
      }
      const out = { id: p.id, ...(m.error ? { error: m.error } : { result: m.result }) };
      if (p.sid) out.sessionId = p.sid;
      return this.send(c, out);
    }
    if (!m.method) return;
    if (m.method === 'Target.attachedToTarget') return this.attached(m);
    if (m.method === 'Target.detachedFromTarget') {
      const sid = m.params?.sessionId;
      const c = this.owner.get(sid);
      this.owner.delete(sid);
      if (!c) return;
      c.sessions.delete(sid);
      c.top?.delete(sid);
      if (c.kind === 'page' && sid === c.root) { c.sock.end(); return this.drop(c); } // its tab closed
      return this.deliver(c, m);
    }
    if (m.sessionId) {
      const c = this.owner.get(m.sessionId);
      if (c) this.deliver(c, m);
      return;
    }
    for (const c of this.clients) if (c.kind === 'browser') this.send(c, m);
  }

  attached(m) {
    const sid = m.params?.sessionId, tid = m.params?.targetInfo?.targetId;
    let c = null;
    if (m.sessionId) c = this.owner.get(m.sessionId) ?? null; // a child of a client's session
    else {
      const q = this.attaching.get(tid);
      if (q?.length) {
        const w = q[0];
        if (w.internal) { this.owner.set(sid, w.internal); return; } // the broker's own attach for a page client
        c = w;
        q.shift();
        if (!q.length) this.attaching.delete(tid);
      } else c = this.autoOwner ?? [...this.clients].find((x) => x.kind === 'browser') ?? null;
    }
    if (!c || !c.open) {
      // Nobody wants it: let it run.
      if (m.params?.waitingForDebugger) this.call('Runtime.runIfWaitingForDebugger', {}, 5000, sid).catch(() => {});
      this.call('Target.detachFromTarget', { sessionId: sid }, 5000).catch(() => {});
      return;
    }
    c.sessions.add(sid);
    this.owner.set(sid, c);
    this.deliver(c, m);
  }

  /** An event to its client: a page client's own session is its connection (no sessionId). */
  deliver(c, m) {
    if (c.kind === 'page' && m.sessionId === c.root) {
      const { sessionId, ...rest } = m;
      return this.send(c, rest);
    }
    this.send(c, m);
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('browserd.mjs')) {
  start().catch((e) => { console.error(`browserd: ${e.message}`); process.exit(1); });
}
