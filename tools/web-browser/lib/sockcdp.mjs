// The way to the tool's Chromium (SEC1 part 3): Chromium has no debugging port. It is driven over
// --remote-debugging-pipe by one small broker, lib/browserd.mjs, which serves its clients (the MCP servers, the canvas
// backend, the guard, the agent server's vault and OTP verbs) on a Unix socket. This module is the client side, with
// no dependencies, so the agent server (server/vault.ts, server/otp.ts) uses it too.
//
// Where the socket is: with the browser isolated (the image has the user `kriya-browser` and the profile belongs to
// it, docker/entrypoint), in /var/lib/kriya-browser (kriya-browser's, group agent, 0750): the session user can't put a
// fake browser there. Otherwise (a dev checkout, a data folder that doesn't keep file owners) in <state>/browserd.
//
// Wire format: NUL-terminated JSON frames both ways (as Chromium's own pipe). A connection starts with one frame:
//   {"json": "/json/list" | "/json/version" | "/json/new?<url>" | "/json/close/<id>" | "/json/activate/<id>"}
//     → one answer frame {"ok": <value>} or {"error": "…"}, then the broker closes;
//   {"connect": "browser"} or {"connect": "page", "targetId": "<id>"}
//     → {"ok": true} (or {"error"}), then CDP messages as on a DevTools WebSocket of that target.
// A target's "webSocketDebuggerUrl" is kriya-browser:browser or kriya-browser:page/<id>; connectUrl() opens one.
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

export const BROWSER_USER = 'kriya-browser';
export const ISOLATED_RUN = '/var/lib/kriya-browser';
export const SCHEME = 'kriya-browser:';

/** The uid of `name` from /etc/passwd, or null. */
export function userUid(name = BROWSER_USER, passwd = '/etc/passwd') {
  try {
    for (const l of fs.readFileSync(passwd, 'utf8').split('\n')) {
      const f = l.split(':');
      if (f[0] === name) return Number(f[2]);
    }
  } catch {}
  return null;
}

// NAT-BRSOCK1: a Unix socket path is limited by sun_path (104 bytes on macOS and the BSDs, 108 on Linux, the closing
// NUL included), so `<state>/browserd/browserd.sock` fails to bind when the Kriya folder path is long. Then the socket
// goes to a short folder of its own under /tmp (the same root for the broker and every client, whatever their TMPDIR),
// named after a hash of the uid and the run folder: 0700, this user's, never a symlink (checked on both sides).
export const SHORT_SOCKET_ROOT = '/tmp';
const SHORT_SOCKET_PREFIX = 'kriya-bd-';
export function unixSocketMax(platform = process.platform) {
  return platform === 'linux' || platform === 'android' ? 107 : 103;
}
/** The broker's Unix socket for this run folder: `<run>/browserd.sock`, or a short one when that is too long. */
export function unixSocketPath(run, platform = process.platform, uid = typeof process.getuid === 'function' ? process.getuid() : null) {
  const direct = path.join(run, 'browserd.sock');
  if (Buffer.byteLength(direct) <= unixSocketMax(platform)) return direct;
  const h = crypto.createHash('sha256').update(`${uid ?? ''}\0${path.resolve(run)}`).digest('hex').slice(0, 20);
  return path.join(SHORT_SOCKET_ROOT, `${SHORT_SOCKET_PREFIX}${h}`, 'browserd.sock');
}
const isShortSocket = (sock) => path.dirname(path.dirname(sock)) === SHORT_SOCKET_ROOT && path.basename(path.dirname(sock)).startsWith(SHORT_SOCKET_PREFIX);
function checkPrivateDir(dir) {
  const st = fs.lstatSync(dir);
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  if (!st.isDirectory() || st.isSymbolicLink() || (uid != null && st.uid !== uid) || (st.mode & 0o077) !== 0) {
    throw Object.assign(new Error(`the browser socket folder ${dir} is not private to this user`), { code: 'EACCES' });
  }
}
/** Broker side: make the short socket folder (0700) or check the one that is there; throws when it is not ours. */
export function ensureSocketDir(sock) {
  if (!isShortSocket(sock)) return;
  const dir = path.dirname(sock);
  try {
    fs.mkdirSync(dir, { mode: 0o700 });
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
  }
  checkPrivateDir(dir);
}
/** Broker side, on exit: remove the short socket folder (only when empty). */
export function removeSocketDir(sock) {
  if (!isShortSocket(sock)) return;
  try { fs.rmdirSync(path.dirname(sock)); } catch {}
}

/** How the browser runs for this state folder: { isolated, uid, run, transport, socket, endpointFile?, reason }.
 *  - Windows (or WEB_BROWSER_TRANSPORT=tcp): loopback TCP 127.0.0.1:<port> authenticated by a per-boot token in
 *    `browserd.endpoint.json` (T2: never fails on POSIX Unix domain socket paths on Windows).
 *  - POSIX native: Unix domain socket in `<state>/browserd/browserd.sock` with 0600 permissions.
 *  - Container isolated: Unix domain socket in /var/lib/kriya-browser owned by `kriya-browser`. */
export function placement(state, env = process.env, platform = process.platform) {
  const pm = platform === 'win32' ? path.win32 : path;
  const useTcp = platform === 'win32' || env.WEB_BROWSER_TRANSPORT === 'tcp';
  if (useTcp) {
    const run = env.WEB_BROWSER_RUN || pm.join(state, 'browserd');
    const endpointFile = pm.join(run, 'browserd.endpoint.json');
    return {
      isolated: false,
      uid: null,
      run,
      transport: 'tcp',
      socket: endpointFile,
      endpointFile,
      reason: platform === 'win32' ? 'windows native runtime: loopback TCP + token' : 'loopback TCP + token transport',
    };
  }
  if (env.KRIYA_RUNTIME === 'native') {
    const run = env.WEB_BROWSER_RUN || path.join(state, 'browserd');
    return { isolated: false, uid: null, run, transport: 'unix', socket: unixSocketPath(run, platform), reason: 'native runtime: Chromium runs as this user' };
  }
  const uid = env.WEB_BROWSER_USER_UID != null ? Number(env.WEB_BROWSER_USER_UID) : userUid(env.WEB_BROWSER_USER || BROWSER_USER);
  let owner = null;
  try { owner = fs.statSync(path.join(state, 'profile')).uid; } catch {}
  const myUid = typeof process.getuid === 'function' ? process.getuid() : null;
  const isolated = uid != null && env.WEB_BROWSER_ISOLATE !== '0' && owner === uid && owner !== myUid;
  const run = env.WEB_BROWSER_RUN || (isolated ? ISOLATED_RUN : path.join(state, 'browserd'));
  const reason = isolated ? `Chromium runs as ${env.WEB_BROWSER_USER || BROWSER_USER}`
    : uid == null ? `no ${BROWSER_USER} user here: Chromium runs as this user`
      : env.WEB_BROWSER_ISOLATE === '0' ? 'isolation off (WEB_BROWSER_ISOLATE=0)'
        : owner == null ? 'no profile yet' : `the profile still belongs to uid ${owner} (not moved to ${BROWSER_USER}: this data folder may not keep file owners)`;
  return { isolated, uid, run, transport: 'unix', socket: unixSocketPath(run, platform), reason };
}

/** Resolve a socket path, `.endpoint.json` file, or `{ host, port, token }` descriptor into a net.connect target + optional auth token. */
export function resolveEndpoint(socket) {
  if (socket && typeof socket === 'object' && typeof socket.port === 'number') {
    return { connectOpts: { host: socket.host || '127.0.0.1', port: socket.port }, token: socket.token || null };
  }
  const s = String(socket || '');
  if (s.endsWith('.endpoint.json')) {
    const raw = JSON.parse(fs.readFileSync(s, 'utf8'));
    if (!raw || typeof raw.port !== 'number' || !raw.token) throw Object.assign(new Error('browser not running'), { code: 'ENOENT' });
    return { connectOpts: { host: raw.host || '127.0.0.1', port: raw.port }, token: String(raw.token) };
  }
  // NAT-BRSOCK1: a short socket under /tmp is used only when its folder is this user's own (no planted fake broker).
  if (isShortSocket(s)) {
    try {
      checkPrivateDir(path.dirname(s));
    } catch (e) {
      if (e.code === 'ENOENT') throw Object.assign(new Error('browser not running'), { code: 'ENOENT' });
      throw e;
    }
  }
  return { connectOpts: s, token: null };
}

/** Split a byte stream into NUL-terminated frames. */
export function framer(onFrame) {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    let i;
    while ((i = buf.indexOf(0)) >= 0) {
      const f = buf.subarray(0, i).toString('utf8');
      buf = buf.subarray(i + 1);
      if (f) onFrame(f);
    }
  };
}
export const frame = (v) => Buffer.from(`${typeof v === 'string' ? v : JSON.stringify(v)}\0`);

/** One request to the broker's JSON endpoints (Unix domain socket on POSIX, loopback TCP + token on Windows). */
export function jsonRequest(socket, p, timeout = 3000) {
  return new Promise((resolve, reject) => {
    let ep;
    try {
      ep = resolveEndpoint(socket);
    } catch {
      return reject(new Error('browser not running'));
    }
    const s = net.connect(ep.connectOpts);
    let done = false;
    const end = (fn, v) => { if (done) return; done = true; clearTimeout(t); s.destroy(); fn(v); };
    const t = setTimeout(() => end(reject, new Error(`browser ${p}: timed out`)), timeout);
    s.on('error', (e) => end(reject, new Error(e.code === 'ENOENT' || e.code === 'ECONNREFUSED' ? 'browser not running' : `browser: ${e.message}`)));
    s.on('close', () => end(reject, new Error('browser not running')));
    s.on('data', framer((f) => {
      let m;
      try { m = JSON.parse(f); } catch { return end(reject, new Error('browser: bad answer')); }
      m.error ? end(reject, new Error(m.error)) : end(resolve, m.ok);
    }));
    s.on('connect', () => s.write(frame({ json: p, ...(ep.token ? { token: ep.token } : {}) })));
  });
}

/** A WebSocket-like connection to a target ({send, close, onopen, onmessage, onclose, onerror}), for lib/browser.mjs's
 *  CDP class and server/vault.ts. `url`: kriya-browser:browser | kriya-browser:page/<id>. */
export function connectUrl(socket, url) {
  const rest = String(url).slice(SCHEME.length);
  const hello = rest === 'browser' || rest.startsWith('browser/') ? { connect: 'browser' } : { connect: 'page', targetId: decodeURIComponent(rest.replace(/^page\//, '')) };
  const ws = { readyState: 0, onopen: null, onmessage: null, onclose: null, onerror: null };
  let open = false, closed = false;
  const fire = (k, v) => { try { ws[k]?.(v); } catch (e) { queueMicrotask(() => { throw e; }); } };
  let ep;
  try {
    ep = resolveEndpoint(socket);
  } catch {
    ws.send = () => {};
    ws.close = () => { closed = true; ws.readyState = 3; };
    queueMicrotask(() => { fire('onerror', new Error('CDP connect failed')); closed = true; ws.readyState = 3; fire('onclose', {}); });
    return ws;
  }
  const s = net.connect(ep.connectOpts);
  const shut = () => { if (closed) return; closed = true; ws.readyState = 3; fire('onclose', {}); };
  ws.send = (data) => { if (open && !closed) s.write(frame(String(data))); };
  ws.close = () => { s.end(); s.destroy(); shut(); };
  s.on('connect', () => s.write(frame({ ...hello, ...(ep.token ? { token: ep.token } : {}) })));
  s.on('error', () => { if (!open) fire('onerror', new Error('CDP connect failed')); shut(); });
  s.on('close', shut);
  s.on('data', framer((f) => {
    if (!open) {
      let m = {};
      try { m = JSON.parse(f); } catch {}
      if (!m.ok) { fire('onerror', new Error(m.error || 'CDP connect failed')); s.destroy(); return shut(); }
      open = true;
      ws.readyState = 1;
      return fire('onopen', {});
    }
    fire('onmessage', { data: f });
  }));
  return ws;
}
