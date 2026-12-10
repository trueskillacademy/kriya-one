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

/** How the browser runs for this state folder: { isolated, uid, run, socket, reason }.
 *  Isolated when the user exists and the profile is its own (the entrypoint moved it over: docker/entrypoint). */
export function placement(state, env = process.env) {
  if (env.KRIYA_RUNTIME === 'native') {
    const run = env.WEB_BROWSER_RUN || path.join(state, 'browserd');
    return { isolated: false, uid: null, run, socket: path.join(run, 'browserd.sock'), reason: 'native runtime: Chromium runs as this user' };
  }
  const uid = env.WEB_BROWSER_USER_UID != null ? Number(env.WEB_BROWSER_USER_UID) : userUid(env.WEB_BROWSER_USER || BROWSER_USER);
  let owner = null;
  try { owner = fs.statSync(path.join(state, 'profile')).uid; } catch {}
  const isolated = uid != null && env.WEB_BROWSER_ISOLATE !== '0' && owner === uid && owner !== process.getuid?.();
  const run = env.WEB_BROWSER_RUN || (isolated ? ISOLATED_RUN : path.join(state, 'browserd'));
  const reason = isolated ? `Chromium runs as ${env.WEB_BROWSER_USER || BROWSER_USER}`
    : uid == null ? `no ${BROWSER_USER} user here: Chromium runs as this user`
      : env.WEB_BROWSER_ISOLATE === '0' ? 'isolation off (WEB_BROWSER_ISOLATE=0)'
        : owner == null ? 'no profile yet' : `the profile still belongs to uid ${owner} (not moved to ${BROWSER_USER}: this data folder may not keep file owners)`;
  return { isolated, uid, run, socket: path.join(run, 'browserd.sock'), reason };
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

/** One request to the broker's JSON endpoints. */
export function jsonRequest(socket, p, timeout = 3000) {
  return new Promise((resolve, reject) => {
    const s = net.connect(socket);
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
    s.on('connect', () => s.write(frame({ json: p })));
  });
}

/** A WebSocket-like connection to a target ({send, close, onopen, onmessage, onclose, onerror}), for lib/browser.mjs's
 *  CDP class and server/vault.ts. `url`: kriya-browser:browser | kriya-browser:page/<id>. */
export function connectUrl(socket, url) {
  const rest = String(url).slice(SCHEME.length);
  const hello = rest === 'browser' || rest.startsWith('browser/') ? { connect: 'browser' } : { connect: 'page', targetId: decodeURIComponent(rest.replace(/^page\//, '')) };
  const s = net.connect(socket);
  const ws = { readyState: 0, onopen: null, onmessage: null, onclose: null, onerror: null };
  let open = false, closed = false;
  const fire = (k, v) => { try { ws[k]?.(v); } catch (e) { queueMicrotask(() => { throw e; }); } };
  const shut = () => { if (closed) return; closed = true; ws.readyState = 3; fire('onclose', {}); };
  ws.send = (data) => { if (open && !closed) s.write(frame(String(data))); };
  ws.close = () => { s.end(); s.destroy(); shut(); };
  s.on('connect', () => s.write(frame(hello)));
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
