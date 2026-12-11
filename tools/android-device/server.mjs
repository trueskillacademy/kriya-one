// Backend for the canvas app (upa starts it via start.sh on $PORT and proxies /tools/android-device/app/ to it; the
// page itself runs on the canvas origin, item 56, and reaches these routes through its token path).
// - GET  api/video   the phone's screen as H.264 (scrcpy over adb, lib/scrcpy.mjs) in app/video-wire.js messages, plus
//                    STATE messages (device up/down, the agent's action markers, control). upa's proxy streams HTTP
//                    but carries no WebSockets, so it is one long binary response read with fetch; input goes back as
//                    POSTs. One mirror for all viewers; it starts with the first and stops 30 s after the last.
// - GET  api/audio   the phone's sound (Opus, app/audio-wire.js), while someone listens (the mirror restarts with
//                    audio on, ~0.5 s)
// - POST api/input   {events: [{t: 'touch', a: down|move|up, x, y}, {t: 'scroll', x, y, dx, dy}, {t: 'key', key},
//                    {t: 'text', text}]}, x and y as 0..1 of the screen
// - POST api/control {on}: the user has control (the MCP results say so)
// - POST api/power   {action: start|stop}: through the host helper
// - GET  api/frame.png  a screenshot (the fallback view where the browser has no WebCodecs)
// - GET/POST api/grounding, GET api/status
// With ?device=<phone id> (the user's own phone, docs/PHONE-LINK.md): api/video, api/input and api/control go to that
// phone through the agent's upa server (/api/phone-link/<id>/…) with the ticket the MCP server keeps in
// state/phones/<id>.json; the launchpad relays them to the phone. No sound, no power, no snapshots for a real phone.
// Standalone: PORT=8240 ANDROID_ADB=127.0.0.1:6520 node server.mjs, then open http://127.0.0.1:8240/.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { Device, STATE, TOOL_DIR, keycode } from './lib/device.mjs';
import { helper, statusLine } from './lib/helper.mjs';
import { MOTION, Mirror, POINTER_FINGER } from './lib/scrcpy.mjs';
import { groundingLine, options, resolve, setChoice } from './lib/vision.mjs';
import { HEAD as A_HEAD, packAudio } from './app/audio-wire.js';
import { CONFIG, DELTA, INFO, KEY, PING, STATE as WSTATE, WireReader, pack } from './app/video-wire.js';

const APP = path.join(TOOL_DIR, 'app');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };
const IDLE_MS = Number(process.env.ANDROID_MIRROR_IDLE_MS || 30000);
const log = (...a) => console.log(new Date().toISOString(), ...a);
const json = (res, code, v) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(v)); };
const readBody = (req) => new Promise((resolve, reject) => {
  const c = [];
  req.on('data', (d) => c.push(d));
  req.on('end', () => { try { resolve(c.length ? JSON.parse(Buffer.concat(c).toString()) : {}); } catch (e) { reject(e); } });
  req.on('error', reject);
});

const dev = new Device();
const viewers = new Set(); // api/video responses: {res, waitKey}
const listeners = new Set(); // api/audio responses
const M = { mirror: null, starting: null, idle: null, retry: null, info: null, config: null, error: null, device: null, frames: 0, audioHead: null, audioSeq: 0, audioBatch: [] };
let control = false;
try { const c = JSON.parse(fs.readFileSync(path.join(STATE, 'control.json'), 'utf8')); control = c.on === true && Date.now() - c.at < 600000; } catch {}

const send = (v, type, payload) => {
  // A viewer that can't keep up skips frames until the next key frame (it never shows a broken picture).
  if (type === DELTA && (v.waitKey || v.res.writableLength > 1.5e6)) { v.waitKey = true; return; }
  if (type === KEY) v.waitKey = false;
  v.res.write(pack(type, payload));
};
const stateMsg = (o) => pack(WSTATE, Buffer.from(JSON.stringify(o)));
const broadcastState = (o) => { const m = stateMsg(o); for (const v of viewers) v.res.write(m); };

// ---------------------------------------------------------------- the mirror
async function ensureMirror() {
  const wantAudio = listeners.size > 0;
  if (M.mirror && !M.mirror.closed && M.mirror.opts.audio === wantAudio) return M.mirror;
  if (M.starting) return M.starting;
  M.starting = (async () => {
    M.mirror?.stop();
    const adb = await dev.conn();
    const m = new Mirror(adb, { audio: wantAudio });
    m.on('session', (s) => { M.info = { w: s.w, h: s.h, codec: m.config?.codec ?? null, name: m.deviceName }; });
    m.on('config', (c) => {
      M.config = c.data;
      M.info = { ...(M.info ?? {}), codec: c.codec, name: m.deviceName };
      const info = Buffer.from(JSON.stringify(M.info));
      for (const v of viewers) { v.res.write(pack(INFO, info)); v.res.write(pack(CONFIG, c.data)); v.waitKey = true; }
    });
    m.on('frame', (f) => { M.frames++; for (const v of viewers) send(v, f.key ? KEY : DELTA, f.data); });
    m.on('audio', (a) => {
      if (a.config) { M.audioHead = a.data; for (const r of listeners) r.write(pack(A_HEAD, a.data)); return; }
      M.audioBatch.push(a.data);
      if (M.audioBatch.length >= 2) { // 40 ms batches, as the browser's sound
        const msg = packAudio(M.audioSeq, M.audioBatch);
        M.audioSeq += M.audioBatch.length;
        M.audioBatch = [];
        for (const r of listeners) if (r.writableLength < 256e3) r.write(msg);
      }
    });
    m.on('close', () => {
      if (M.mirror !== m) return;
      M.mirror = null;
      log('mirror closed');
      broadcastState({ mirror: false });
      scheduleRetry();
    });
    await m.start();
    M.mirror = m;
    M.error = null;
    log(`mirror up: ${m.deviceName}${wantAudio ? ' with sound' : ''}`);
    broadcastState({ mirror: true, device: 'running', error: null });
    return m;
  })().catch(async (e) => {
    M.error = e.message;
    let device = 'unknown';
    try { device = (await helper('/status', 'GET', 4000)).state; } catch {}
    M.device = device;
    broadcastState({ mirror: false, device, error: e.message });
    scheduleRetry();
    return null;
  }).finally(() => { M.starting = null; });
  return M.starting;
}
function scheduleRetry() {
  clearTimeout(M.retry);
  if (viewers.size) M.retry = setTimeout(() => { if (viewers.size) ensureMirror(); }, 3000);
}
function maybeStop() {
  clearTimeout(M.idle);
  if (viewers.size || listeners.size) return;
  M.idle = setTimeout(() => { if (!viewers.size && !listeners.size) { M.mirror?.stop(); M.mirror = null; log('mirror stopped (nobody watching)'); } }, IDLE_MS);
}

// Action markers from the MCP server (state/event.json): each for the device it acted on (`device`, the emulator
// when absent), shown on that device's live view only.
let lastMark = null;
const phoneMarks = new Map(); // phone id → its last marker
function readMark() {
  try {
    const ev = JSON.parse(fs.readFileSync(path.join(STATE, 'event.json'), 'utf8'));
    const key = ev.device && ev.device !== 'emulator' ? ev.device : null;
    if (ev.at === (key ? phoneMarks.get(key) : lastMark)?.at) return;
    if (key) { phoneMarks.set(key, ev); return phoneBroadcast(key, { mark: ev }); }
    lastMark = ev;
    broadcastState({ mark: ev });
  } catch {}
}

// ---------------------------------------------------------------- the user's phones (the phone link)
const PHONE_ID = /^d[a-f0-9]{4,16}$/;
const phoneViewers = new Map(); // phone id → Set of api/video responses
const phoneBroadcast = (id, o) => { const m = stateMsg(o); for (const res of phoneViewers.get(id) ?? []) res.write(m); };
const phoneControlFile = (id) => path.join(STATE, `control-${id}.json`);
const phoneControl = (id) => { try { const c = JSON.parse(fs.readFileSync(phoneControlFile(id), 'utf8')); return c.on === true && Date.now() - c.at < 600000; } catch { return false; } };
const ticketOf = (id) => { try { const t = JSON.parse(fs.readFileSync(path.join(STATE, 'phones', `${id}.json`), 'utf8')); return t.ticket; } catch { return null; } };
const upaApi = () => (process.env.UPA_API ?? '').replace(/\/+$/, '');

/** One live view of a phone: the launchpad's stream (re-framed message by message, so our STATE messages never split
 *  a frame), reconnecting while the viewer stays. */
async function phoneVideo(req, res, id) {
  res.writeHead(200, streamHead);
  const set = phoneViewers.get(id) ?? new Set();
  phoneViewers.set(id, set);
  set.add(res);
  let open = true, ac = null;
  const ping = setInterval(() => res.write(pack(PING)), 10000);
  req.on('close', () => { open = false; clearInterval(ping); set.delete(res); ac?.abort(); });
  const mk = phoneMarks.get(id);
  res.write(stateMsg({ device: 'phone', control: phoneControl(id), grounding: { name: await groundingLine(), choice: resolve().id, options: options() }, ...(mk ? { mark: { ...mk, replay: true } } : {}) }));
  while (open) {
    const ticket = ticketOf(id);
    if (!ticket || !upaApi()) { res.write(stateMsg({ mirror: false, error: 'no_ticket' })); await new Promise((r) => setTimeout(r, 3000)); continue; }
    ac = new AbortController();
    try {
      const r = await fetch(`${upaApi()}/api/phone-link/${id}/video`, { headers: { 'x-phone-ticket': ticket }, signal: ac.signal });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        res.write(stateMsg({ mirror: false, error: r.status === 403 || r.status === 401 ? 'no_ticket' : r.status === 404 ? 'no_phone' : (j.error ?? `HTTP ${r.status}`) }));
      } else {
        const wire = new WireReader();
        const rd = r.body.getReader();
        for (;;) {
          const { value, done } = await rd.read();
          if (done) break;
          for (const m of wire.push(value)) if (m.type !== PING) res.write(pack(m.type, Buffer.from(m.payload.buffer, m.payload.byteOffset, m.payload.byteLength)));
        }
        if (open) res.write(stateMsg({ mirror: false, error: 'the stream ended' }));
      }
    } catch (e) {
      if (!open) break;
      res.write(stateMsg({ mirror: false, error: 'the launchpad does not answer' }));
    }
    if (open) await new Promise((r) => setTimeout(r, 3000));
  }
}

async function phoneRoute(req, res, p, id) {
  if (p === '/api/video') return phoneVideo(req, res, id);
  if (p === '/api/input' && req.method === 'POST') {
    const b = await readBody(req);
    const ticket = ticketOf(id);
    if (!ticket) return json(res, 409, { error: 'no ticket: device_show the phone again' });
    // Browser key names (Backspace, Enter, …) go as they are: the launchpad and the phone map them (PHONE-LINK 4.8).
    const events = (Array.isArray(b.events) ? b.events : [b]).slice(0, 200);
    try {
      const r = await fetch(`${upaApi()}/api/phone-link/${id}/input`, { method: 'POST', headers: { 'x-phone-ticket': ticket, 'content-type': 'application/json' }, body: JSON.stringify({ events }), signal: AbortSignal.timeout(10000) });
      return json(res, r.status, await r.json().catch(() => ({})));
    } catch (e) { return json(res, 502, { error: e.message }); }
  }
  if (p === '/api/control' && req.method === 'POST') {
    const on = (await readBody(req)).on === true;
    fs.writeFileSync(phoneControlFile(id), JSON.stringify({ on, at: Date.now() }));
    phoneBroadcast(id, { control: on });
    return json(res, 200, { control: on });
  }
  if (p === '/api/power') return json(res, 400, { error: 'not for a real phone: it is the user\'s, on or off' });
  if (p === '/api/audio' || p === '/api/frame.png') return json(res, 404, { error: 'not available for a real phone' });
  if (p === '/api/status') return json(res, 200, { device: 'phone', id, viewers: phoneViewers.get(id)?.size ?? 0, ticket: !!ticketOf(id), control: phoneControl(id) });
  return null; // the rest (grounding, files) as for the emulator
}
fs.watch(STATE, (_, f) => { if (f === 'event.json') readMark(); });

// ---------------------------------------------------------------- input (to the mirror's control socket; adb input as the fallback)
const KEYMAP = { Backspace: 'delete', Enter: 'enter', Tab: 'tab', Escape: 'back', ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Delete: 'forward_del', Home: 'move_home', End: 'move_end', PageUp: 'page_up', PageDown: 'page_down' };
async function input(e) {
  const m = M.mirror;
  if (e.t === 'touch') {
    const a = { down: MOTION.DOWN, move: MOTION.MOVE, up: MOTION.UP }[e.a];
    if (a === undefined) return;
    const x = Math.max(0, Math.min(1, Number(e.x))), y = Math.max(0, Math.min(1, Number(e.y)));
    if (m) return m.touch(a, x, y, POINTER_FINGER);
    if (e.a === 'up' && M.info) return dev.tap(x * M.info.w, y * M.info.h);
    return;
  }
  if (e.t === 'scroll' && m) return m.scroll(Number(e.x), Number(e.y), Number(e.dx) || 0, Number(e.dy) || 0);
  if (e.t === 'key') {
    const k = keycode(KEYMAP[e.key] ?? e.key);
    return m ? m.key(k) : dev.key(k);
  }
  if (e.t === 'text' && typeof e.text === 'string') return m ? m.text(e.text.slice(0, 2000)) : dev.text(e.text.slice(0, 2000));
}

// ---------------------------------------------------------------- HTTP
function sendFile(res, file) {
  fs.readFile(file, (err, data) => {
    if (err) return json(res, 404, { error: 'not found' });
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  });
}
const streamHead = { 'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no', 'x-content-type-options': 'nosniff', connection: 'keep-alive' };

async function handle(req, res) {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname;
  if (p === '/_upa/bridge.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end('/* no upa here: standalone */'); }
  const phoneId = u.searchParams.get('device');
  if (phoneId && p.startsWith('/api/')) {
    if (!PHONE_ID.test(phoneId)) return json(res, 400, { error: 'device: a phone id' });
    if ((await phoneRoute(req, res, p, phoneId)) !== null) return;
  }
  if (p === '/api/video') {
    res.writeHead(200, streamHead);
    const v = { res, waitKey: true };
    viewers.add(v);
    clearTimeout(M.idle);
    res.write(stateMsg({ control, grounding: { name: await groundingLine(), choice: resolve().id, options: options() }, ...(lastMark ? { mark: { ...lastMark, replay: true } } : {}) }));
    const ping = setInterval(() => res.write(pack(PING)), 10000);
    req.on('close', () => { clearInterval(ping); viewers.delete(v); maybeStop(); });
    const m = await ensureMirror();
    if (m && M.info && M.config) {
      res.write(pack(INFO, Buffer.from(JSON.stringify(M.info))));
      res.write(pack(CONFIG, M.config));
      if (m.lastKey && M.frames < 3) res.write(pack(KEY, m.lastKey.data)), (v.waitKey = false);
      else m.resetVideo(); // a fresh key frame for this viewer (and a short one for the others)
    }
    return;
  }
  if (p === '/api/audio') {
    res.writeHead(200, streamHead);
    listeners.add(res);
    if (M.audioHead) res.write(pack(A_HEAD, M.audioHead));
    const ping = setInterval(() => res.write(pack(0)), 10000);
    req.on('close', () => { clearInterval(ping); listeners.delete(res); maybeStop(); if (!listeners.size && M.mirror?.opts.audio) setTimeout(() => { if (!listeners.size && viewers.size) ensureMirror(); }, 3000); });
    ensureMirror();
    return;
  }
  if (p === '/api/input' && req.method === 'POST') {
    const b = await readBody(req);
    for (const e of Array.isArray(b.events) ? b.events.slice(0, 200) : [b]) await input(e).catch((err) => log(`input: ${err.message}`));
    return json(res, 200, { ok: true, mirror: !!M.mirror });
  }
  if (p === '/api/control' && req.method === 'POST') {
    control = (await readBody(req)).on === true;
    fs.writeFileSync(path.join(STATE, 'control.json'), JSON.stringify({ on: control, at: Date.now() }));
    broadcastState({ control });
    return json(res, 200, { control });
  }
  if (p === '/api/power' && req.method === 'POST') {
    const action = (await readBody(req)).action;
    if (!['start', 'stop'].includes(action)) return json(res, 400, { error: 'action: start or stop' });
    try {
      const r = await helper(`/${action}`, 'POST', action === 'stop' ? 90000 : 15000);
      broadcastState({ device: r.state });
      if (action === 'start') scheduleRetry();
      return json(res, 200, r);
    } catch (e) { return json(res, 502, { error: e.message }); }
  }
  if (p === '/api/frame.png') {
    try { const png = await dev.screenshot(); res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' }); return res.end(png); } catch (e) { return json(res, 502, { error: e.message }); }
  }
  if (p === '/api/grounding') {
    if (req.method === 'POST') { try { setChoice((await readBody(req)).choice); } catch (e) { return json(res, 400, { error: e.message }); } }
    const g = { name: await groundingLine(), choice: resolve().id, options: options() };
    broadcastState({ grounding: g });
    return json(res, 200, g);
  }
  if (p === '/api/status') {
    let device = null;
    try { device = await helper('/status', 'GET', 4000); device.line = statusLine(device); } catch (e) { device = { error: e.message }; }
    return json(res, 200, { mirror: !!M.mirror, info: M.info, frames: M.frames, viewers: viewers.size, listeners: listeners.size, control, error: M.error, device });
  }
  if (p.startsWith('/api/')) return json(res, 404, { error: 'not found' });
  const rel = p === '/' ? 'index.html' : decodeURIComponent(p.slice(1));
  const f = path.resolve(APP, rel);
  if (!f.startsWith(APP + path.sep)) return json(res, 404, { error: 'not found' });
  return sendFile(res, f);
}

// S10: every route answers the Kriya server's proxy only. The server starts this backend with KRIYA_TOOL_TOKEN and its
// proxy (server/apps.ts) adds `X-Kriya-Tool-Token: <token>` to what it forwards; `Authorization: Bearer <token>` also
// passes. No token set (standalone): open, as before. The same few lines as tools/web-browser/lib/toolauth.mjs (tools
// are self-contained).
const TOOL_TOKEN = String(process.env.KRIYA_TOOL_TOKEN ?? '');
delete process.env.KRIYA_TOOL_TOKEN; // kept from what this backend starts (adb, scrcpy)
const sameToken = (a) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(TOOL_TOKEN);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
function toolTokenOk(req) {
  if (!TOOL_TOKEN) return true;
  const h = req.headers['x-kriya-tool-token'];
  if (typeof h === 'string' && sameToken(h)) return true;
  const m = /^Bearer\s+(\S+)\s*$/i.exec(String(req.headers.authorization ?? ''));
  return !!m && sameToken(m[1]);
}
const server = http.createServer((req, res) => {
  if (!toolTokenOk(req)) return json(res, 401, { error: 'this tool app answers the Kriya server only' });
  handle(req, res).catch((e) => { if (!res.headersSent) json(res, 500, { error: e.message }); else res.end(); });
});
// No WebSockets here: an upgrade without the token is a 401, any other is closed.
server.on('upgrade', (req, socket) => {
  socket.on('error', () => {});
  if (toolTokenOk(req)) return void socket.destroy();
  socket.end('HTTP/1.1 401 Unauthorized\r\ncontent-type: text/plain\r\ncontent-length: 0\r\nconnection: close\r\n\r\n', () => socket.destroy());
});
server
  .listen(Number(process.env.PORT) || 8240, process.env.ANDROID_APP_BIND || '127.0.0.1', () => log(`android-device app on :${process.env.PORT || 8240}`));
