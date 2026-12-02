import crypto from 'node:crypto';
import type http from 'node:http';
import type { Duplex } from 'node:stream';
import { accept, offered, refuse, type WsConn } from './linkws.ts';
import * as snap from './phonesnap.ts';

// The phone link's relay (docs/PHONE-LINK.md, PHONE-LINK v1), shared by the launchpad (launchpad/server/phonelink.ts)
// and Kriya One (server/onephones.ts, KRIYA_MODE=one): the user's real Android phone (a phone bridge, or the Kriya app
// in agent mode) opens an outbound WebSocket here (GET /api/device/phone-link, its device token) and the owner's agents
// drive it like the Cuttlefish emulator. Who the devices and owners are comes from a PhoneDirectory (configure()): the
// launchpad's devices.json + users, or Kriya One's own paired phones. The launchpad's routes:
//   GET  /agent-api/phones                    the caller's owner's phones (online, agent mode, model, screen)
//   POST /agent-api/phones/<id>/call          {op, args} → the phone's result (one request, PHONE-LINK 4.5)
//   POST /agent-api/phones/<id>/ticket        a short-lived ticket for the live view's backend
//   GET  /agent-api/phones/<id>/video?ticket  the screen as app/video-wire.js messages (streamed HTTP)
//   POST /agent-api/phones/<id>/input?ticket  {events}: the user's take-control input
// and the owner sees their phones' state at GET /api/me/phones. Only agents owned by the phone's owner see or drive a
// phone (another owner's agent gets 404). Logs carry ids, ops, durations and error codes: never screen contents, text
// typed, or tokens.

export const PROTOCOL = 'kriya-phone-link.v1';
export const LIMITS = {
  maxText: 16 * 1024 * 1024, // phone → launchpad (a screenshot in base64)
  maxToPhone: 64 * 1024,
  maxBinary: 4 * 1024 * 1024,
  maxInFlight: 4,
  callsPerMinute: Number(process.env.LP_PHONE_CALLS_PER_MIN ?? 300),
  inputPerSecond: 60,
  viewers: 3,
  linksPerMinute: 6,
  helloMs: 10_000,
  pingMs: Number(process.env.LP_PHONE_PING_MS ?? 20_000),
  videoIdleMs: Number(process.env.LP_PHONE_VIDEO_IDLE_MS ?? 30_000),
  ticketMs: 15 * 60_000,
};
const OP_TIMEOUT: Record<string, number> = { ui_dump: 30_000, screenshot: 30_000, video_start: 60_000, list_apps: 60_000, pair: 90_000, connect: 60_000, act: 90_000, close_app: 30_000, open_app: 30_000, action: 60_000 };
// b15 (the phone bridge's drive session, docs/PHONE-LINK.md §9): act (a batch of steps, one observation),
// power_state, timings, close_app, settings_page, setting, hide_keyboard. Announced in the bridge's caps. b19: action
// (item 81's quick actions {action, params, approved}, cap "actions"; docs/PHONE-ACTIONS-BRIDGE.md).
const OPS = new Set(['info', 'ui_dump', 'foreground', 'tap', 'long_press', 'swipe', 'gesture', 'key', 'set_text', 'open_app', 'open_url', 'list_apps', 'screenshot', 'video_start', 'video_stop', 'video_keyframe', ...['pair', 'connect', 'disconnect', 'bridge_status'],
  ...['act', 'power_state', 'timings', 'close_app', 'settings_page', 'setting', 'hide_keyboard'], 'action']);
// A phone bridge (kriya-host phone-bridge: the user's phone over Wireless debugging, announced by the cap "bridge")
// answers these with no phone connected (pairing is how one gets connected), so they pass while agent mode is off;
// the bridge itself refuses them when the user turned agent mode off here (setAgentMode).
const BRIDGE_OPS = new Set(['pair', 'connect', 'disconnect', 'bridge_status']);
const isBridge = (link: Link | null | undefined) => !!link?.hello?.caps?.includes('bridge');
// The video-wire.js message types (tools/android-device/app/video-wire.js).
const W = { PING: 0, INFO: 1, CONFIG: 2, KEY: 3, DELTA: 4, STATE: 5 };
const pack = (type: number, payload: Buffer = Buffer.alloc(0)) => {
  const h = Buffer.alloc(5);
  h[0] = type;
  h.writeUInt32BE(payload.length, 1);
  return Buffer.concat([h, payload]);
};

/** A device as the relay needs it: its id, name and owner (a user id; null: made by an admin, can't link). */
export interface RelayDevice {
  id: string;
  name: string;
  owner?: string | null;
  lastSeen?: string | null;
}

/** Who the phones are: the launchpad's devices and users, or Kriya One's paired phones (one owner). */
export interface PhoneDirectory {
  /** The device a bearer token belongs to (not revoked), or null. */
  byToken(token: string | undefined): RelayDevice | null;
  /** The device now (null: revoked or deleted). */
  byId(id: string): RelayDevice | null | undefined;
  /** An owner's devices. */
  ownedBy(owner: string): RelayDevice[];
  /** The owner exists and isn't disabled. */
  ownerActive(owner: string | null | undefined): boolean;
  /** The log line prefix ("launchpad", "kriya-one"). */
  name: string;
}

let dir: PhoneDirectory | null = null;
/** Who the devices are (once, at start). */
export function configure(d: PhoneDirectory) {
  dir = d;
}
const D = (): PhoneDirectory => {
  if (!dir) throw new Error('phonerelay: configure() first');
  return dir;
};

const log = (msg: string) => console.log(`${dir?.name ?? 'phone-relay'}: phone-link ${msg}`);

/** An error with an HTTP status (the launchpad's handler and Kriya One's map it). */
export class RelayError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export class PhoneError extends RelayError {
  code: string;
  constructor(code: string, message: string, status = 409) {
    super(message, status);
    this.code = code;
  }
}

interface Viewer {
  res: http.ServerResponse;
  waitKey: boolean;
  agent: string;
  since: number; // phonesnap.ts: screenshots while it has no key frame
  gotKey: boolean;
}

interface Link {
  ws: WsConn;
  device: RelayDevice;
  hello: any | null;
  status: Record<string, any>;
  agentMode: boolean;
  connectedAt: number;
  lastSeen: number;
  seq: number;
  pending: Map<string, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout; op: string; t0: number }>;
  missed: number;
  timers: NodeJS.Timeout[];
}

// Per device (they outlive a link, so a phone that reconnects finds its viewers waiting).
interface Phone {
  link: Link | null;
  viewers: Set<Viewer>;
  video: { on: boolean; starting: Promise<void> | null; info: Buffer | null; config: Buffer | null; idle: NodeJS.Timeout | null; error: string | null };
  calls: number[]; // timestamps of agent calls, the last minute
  input: { at: number; n: number };
  links: number[]; // upgrade attempts, the last minute
}
const phones = new Map<string, Phone>();
const phone = (id: string): Phone => {
  let p = phones.get(id);
  if (!p) {
    p = { link: null, viewers: new Set(), video: { on: false, starting: null, info: null, config: null, idle: null, error: null }, calls: [], input: { at: 0, n: 0 }, links: [] };
    phones.set(id, p);
  }
  return p;
};

// ---------------------------------------------------------------- the phone's side: the WebSocket

/** server.on('upgrade'): the phone link, or a 404 for anything else. */
export function onUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer) {
  const p = new URL(req.url ?? '/', 'http://local').pathname;
  if (p !== '/api/device/phone-link') return refuse(socket, 404, 'not found');
  const device = D().byToken(req.headers.authorization?.replace(/^Bearer\s+/i, ''));
  if (!device) return refuse(socket, 401, 'unknown or revoked device token');
  if (!device.owner) return refuse(socket, 403, 'this device was added by an admin and has no owner: pair this phone from My account to use agent mode');
  if (!offered(req).includes(PROTOCOL)) return refuse(socket, 426, `this launchpad speaks ${PROTOCOL}; update the app`);
  const ph = phone(device.id);
  const now = Date.now();
  ph.links = ph.links.filter((t) => now - t < 60_000);
  if (ph.links.length >= LIMITS.linksPerMinute) return refuse(socket, 429, 'too many connections from this phone: wait a minute');
  ph.links.push(now);
  const ws = accept(req, socket, head, { protocol: PROTOCOL, maxText: LIMITS.maxText, maxBinary: LIMITS.maxBinary });
  if (!ws) return;
  const old = ph.link;
  if (old) {
    log(`${device.id}: replaced by a newer link`);
    old.ws.close(4409, 'replaced by a newer link');
    drop(device.id, old, 'replaced');
  }
  const link: Link = { ws, device, hello: null, status: {}, agentMode: false, connectedAt: now, lastSeen: now, seq: 0, pending: new Map(), missed: 0, timers: [] };
  ph.link = link;
  link.timers.push(setTimeout(() => { if (!link.hello) ws.close(4408, 'no hello'); }, LIMITS.helloMs));
  ws.on('text', (t: string) => onText(link, t));
  ws.on('binary', (b: Buffer) => onBinary(link, b));
  ws.on('pong', () => { link.missed = 0; link.lastSeen = Date.now(); });
  ws.on('close', (code: number) => {
    log(`${device.id}: link closed (${code})`);
    drop(device.id, link, 'the phone disconnected');
  });
}

function drop(id: string, link: Link, why: string) {
  link.timers.forEach(clearTimeout);
  link.timers.forEach(clearInterval);
  for (const [, p] of link.pending) {
    clearTimeout(p.timer);
    p.reject(new PhoneError('offline', `the phone went offline (${why})`, 503));
  }
  link.pending.clear();
  const ph = phone(id);
  if (ph.link !== link) return;
  ph.link = null;
  ph.video.on = false;
  ph.video.info = ph.video.config = null;
  broadcastState(id);
}

function sendJson(link: Link, msg: unknown) {
  const s = JSON.stringify(msg);
  if (s.length > LIMITS.maxToPhone) throw new PhoneError('bad_args', 'the request is too big for the phone', 413);
  // A phone that stopped reading: don't pile up memory, close it (it reconnects).
  if (link.ws.buffered > 8 * 1024 * 1024) return void link.ws.close(4429, 'not reading');
  link.ws.send(s);
}

function onText(link: Link, t: string) {
  let m: any;
  try {
    m = JSON.parse(t);
  } catch {
    return link.ws.close(4400, 'bad JSON');
  }
  if (!m || typeof m !== 'object' || typeof m.type !== 'string') return link.ws.close(4400, 'no type');
  link.lastSeen = Date.now();
  const id = link.device.id;
  if (!link.hello) {
    if (m.type !== 'hello') return link.ws.close(4400, 'hello first');
    if (m.v !== 1) return link.ws.close(4426, 'unsupported version');
    link.hello = sanitizeHello(m);
    link.agentMode = m.agentMode === true;
    link.status = { screen: link.hello.screen, ...(m.bridge ? { bridge: sanitizeBridge(m.bridge) } : {}) };
    sendJson(link, { type: 'welcome', v: 1, phone: { id, name: link.device.name }, pingS: Math.round(LIMITS.pingMs / 1000), limits: { maxText: LIMITS.maxText, maxBinary: LIMITS.maxBinary, maxInFlight: LIMITS.maxInFlight } });
    link.timers.push(setInterval(() => heartbeat(link), LIMITS.pingMs));
    log(`${id}: linked (${link.hello.device.model || 'phone'}, Android ${link.hello.device.android || '?'}, owner ${link.device.owner}, agent mode ${link.agentMode ? 'on' : 'off'})`);
    const ph = phone(id);
    if (ph.viewers.size && link.agentMode) startVideo(id).catch(() => {});
    broadcastState(id);
    return;
  }
  switch (m.type) {
    case 'res': {
      const p = link.pending.get(String(m.id));
      if (!p) return; // late (timed out) or unknown: dropped
      link.pending.delete(String(m.id));
      clearTimeout(p.timer);
      const ms = Date.now() - p.t0;
      if (m.ok === true) {
        log(`${id}: ${p.op} ok ${ms} ms`);
        return p.resolve(m.result ?? {});
      }
      const code = /^[a-z_]{2,40}$/.test(m.error?.code) ? m.error.code : 'internal';
      log(`${id}: ${p.op} failed: ${code} ${ms} ms`);
      return p.reject(new PhoneError(code, String(m.error?.message ?? code).slice(0, 300), code === 'agent_mode_off' ? 409 : 502));
    }
    case 'status': {
      const s = sanitizeStatus(m);
      // A phone bridge learns which phone it drives after pairing: its model / Android come in a status (additive).
      if (m.device && typeof m.device === 'object') link.hello.device = sanitizeHello({ device: m.device }).device;
      Object.assign(link.status, s);
      if (typeof m.agentMode === 'boolean' && m.agentMode !== link.agentMode) {
        link.agentMode = m.agentMode;
        log(`${id}: agent mode ${link.agentMode ? 'on' : 'off'}`);
        // Off: its video stopped (as after stop, but what is pending is still answered by the phone).
        if (!link.agentMode) {
          const ph = phone(id);
          ph.video.on = false;
          ph.video.info = ph.video.config = null;
        }
        if (link.agentMode && phone(id).viewers.size) startVideo(id).catch(() => {});
      }
      return broadcastState(id);
    }
    case 'stop': {
      link.agentMode = false;
      log(`${id}: agent mode off (${String(m.reason ?? 'user').slice(0, 30).replace(/[^\w ]/g, '')})`);
      for (const [, p] of link.pending) {
        clearTimeout(p.timer);
        p.reject(new PhoneError('agent_mode_off', 'agent mode was turned off on the phone', 409));
      }
      link.pending.clear();
      const ph = phone(id);
      ph.video.on = false;
      ph.video.info = ph.video.config = null;
      return broadcastState(id);
    }
    case 'ping':
      return sendJson(link, { type: 'pong', t: m.t });
    case 'pong':
      link.missed = 0;
      return;
    default:
      return; // unknown types are ignored (PHONE-LINK 6)
  }
}

const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : undefined);
const str = (v: unknown, n = 80) => (typeof v === 'string' ? v.slice(0, n) : undefined);
const screen = (s: any) => (s && typeof s === 'object' ? { w: num(s.w), h: num(s.h), density: num(s.density), rotation: num(s.rotation) } : undefined);
function sanitizeHello(m: any) {
  const d = m.device ?? {};
  return {
    v: 1,
    app: { version: str(m.app?.version, 40), build: num(m.app?.build) },
    device: { manufacturer: str(d.manufacturer), model: str(d.model), android: str(d.android, 20), sdk: num(d.sdk) },
    screen: screen(m.screen) ?? {},
    caps: Array.isArray(m.caps) ? m.caps.filter((c: unknown) => typeof c === 'string').slice(0, 60).map((c: string) => c.slice(0, 40)) : [],
  };
}
function sanitizeStatus(m: any) {
  const out: Record<string, unknown> = {};
  if (m.screen) out.screen = screen(m.screen);
  if (typeof m.foreground === 'string') out.foreground = m.foreground.slice(0, 200);
  for (const k of ['locked', 'secure', 'sensitive', 'video']) if (typeof m[k] === 'boolean') out[k] = m[k];
  if (m.bridge && typeof m.bridge === 'object') out.bridge = sanitizeBridge(m.bridge);
  if (m.battery && typeof m.battery === 'object') out.battery = { pct: num(m.battery.pct), charging: m.battery.charging === true };
  return out;
}

/** A phone bridge's state: one line for the user (no secrets: the bridge never sends tokens or pairing codes). */
function sanitizeBridge(b: any) {
  return { state: str(b?.state, 30) ?? null, line: str(b?.line, 300) ?? null, host: str(b?.host, 80) ?? null, version: str(b?.version, 40) ?? null, phoneAddr: str(b?.phoneAddr, 64) ?? null, hold: b?.hold === true, paused: b?.paused === true,
    // b16 (item 77, host/pb_awake.go): awake on USB: the user's setting and what it does now
    ...(b?.awake && typeof b.awake === 'object' ? { awake: { setting: b.awake.setting === 'off' ? 'off' : 'on', active: b.awake.active === true, line: str(b.awake.line, 160) ?? null, dim: str(b.awake.dim, 200) ?? null } } : {}) };
}

function heartbeat(link: Link) {
  // A device revoked, or its owner disabled/deleted, while linked: cut it.
  const d = D().byId(link.device.id);
  if (!d || !d.owner || !D().ownerActive(d.owner)) return link.ws.close(4401, 'this phone was revoked');
  if (link.missed >= 3) return link.ws.close(4408, 'no answer to pings');
  link.missed++;
  link.ws.ping();
  try {
    sendJson(link, { type: 'ping', t: Date.now() });
  } catch {}
}

function onBinary(link: Link, b: Buffer) {
  const id = link.device.id;
  const ph = phone(id);
  if (b.length < 5 || b.readUInt32BE(1) !== b.length - 5) return link.ws.close(4400, 'a binary frame is one video-wire message');
  const type = b[0];
  if (type === W.INFO) {
    ph.video.info = b.subarray(5);
    ph.video.on = true;
    for (const v of ph.viewers) v.res.write(b);
  } else if (type === W.CONFIG) {
    ph.video.config = b.subarray(5);
    for (const v of ph.viewers) {
      v.res.write(b);
      v.waitKey = true;
    }
  } else if (type === W.KEY || type === W.DELTA) {
    for (const v of ph.viewers) {
      // A viewer that can't keep up skips to the next key frame (never a broken picture).
      if (type === W.DELTA && (v.waitKey || v.res.writableLength > 1.5e6)) {
        v.waitKey = true;
        continue;
      }
      if (type === W.KEY) v.waitKey = false;
      if (type === W.KEY) v.gotKey = true;
      v.res.write(b);
    }
  }
  // other types: ignored
}

// ---------------------------------------------------------------- requests

/** One request to the phone; resolves with its result, or throws a PhoneError with the phone's code. */
export function request(id: string, op: string, args: Record<string, unknown> = {}): Promise<any> {
  const link = phone(id).link;
  if (!link?.hello) return Promise.reject(new PhoneError('offline', 'the phone is not connected (open the Kriya app on it and turn agent mode on)', 503));
  if (!link.agentMode && op !== 'info' && !(BRIDGE_OPS.has(op) && isBridge(link))) return Promise.reject(new PhoneError('agent_mode_off', 'agent mode is off on the phone: the user turns it on in the Kriya app', 409));
  if (link.pending.size >= LIMITS.maxInFlight) return Promise.reject(new PhoneError('busy', 'the phone is busy (4 requests in flight)', 429));
  const rid = `r${++link.seq}`;
  const timeoutMs = OP_TIMEOUT[op] ?? 15_000;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      link.pending.delete(rid);
      log(`${id}: ${op} timed out`);
      reject(new PhoneError('timeout', `the phone did not answer ${op} in ${timeoutMs / 1000} s`, 504));
    }, timeoutMs);
    link.pending.set(rid, { resolve, reject, timer, op, t0: Date.now() });
    try {
      sendJson(link, { type: 'req', id: rid, op, args, timeoutMs });
    } catch (e) {
      clearTimeout(timer);
      link.pending.delete(rid);
      reject(e);
    }
  });
}

// ---------------------------------------------------------------- views and the registry

export function view(d: RelayDevice) {
  const link = phone(d.id).link;
  const h = link?.hello;
  return {
    id: d.id,
    name: d.name,
    online: !!h,
    agentMode: !!h && link!.agentMode,
    model: h ? [h.device.manufacturer, h.device.model].filter(Boolean).join(' ') || null : null,
    android: h?.device.android ?? null,
    screen: (link?.status.screen as any) ?? h?.screen ?? null,
    foreground: (link?.status.foreground as string) ?? null,
    locked: link?.status.locked ?? null,
    caps: h?.caps ?? [],
    // kriya-host phone-bridge: the phone over Wireless debugging; `bridge.line` says what the user can do.
    kind: isBridge(link) ? 'bridge' : h ? 'app' : null,
    bridge: (link?.status.bridge as any) ?? null,
    since: link ? new Date(link.connectedAt).toISOString() : null,
    lastSeen: link ? new Date(link.lastSeen).toISOString() : (d.lastSeen ?? null),
  };
}

/** A user's phones (their own paired devices), with their link state. */
export const phonesOf = (userId: string) => D().ownedBy(userId).map(view);

/** Who drives: an agent (its id, for tickets) and its owner (whose phones it may see). */
export type Caller = { id: string; owner?: string | null };

/** The phone an agent may drive: one of its owner's devices, else 404 (as if it didn't exist). */
export function phoneFor(caller: Caller, id: string): RelayDevice {
  const d = caller.owner ? D().ownedBy(caller.owner).find((x) => x.id === id) : undefined;
  if (!d || !d.owner || !D().ownerActive(d.owner)) throw new RelayError('no such phone (only your owner\'s own phones, paired from My account)', 404);
  return d;
}

// ---------------------------------------------------------------- tickets (the live view's backend)
const tickets = new Map<string, { agent: string; phone: string; exp: number }>();
export function ticketFor(caller: Caller, id: string) {
  const now = Date.now();
  for (const [k, t] of tickets) if (t.exp < now) tickets.delete(k);
  const ticket = 'plt_' + crypto.randomBytes(24).toString('base64url');
  tickets.set(ticket, { agent: caller.id, phone: id, exp: now + LIMITS.ticketMs });
  return { ticket, expiresAt: new Date(now + LIMITS.ticketMs).toISOString() };
}
export function checkTicket(caller: Caller, id: string, t: string | null) {
  const k = t ? tickets.get(t) : undefined;
  if (!k || k.agent !== caller.id || k.phone !== id || k.exp < Date.now()) throw new RelayError('no valid ticket for this phone (device_show again)', 403);
}

// ---------------------------------------------------------------- video for the live view

function stateMsg(id: string, extra: Record<string, unknown> = {}) {
  const d = D().byId(id);
  const v = d ? view(d) : null;
  const ph = phone(id);
  return pack(W.STATE, Buffer.from(JSON.stringify({ phone: v && { id: v.id, name: v.name, online: v.online, agentMode: v.agentMode, model: v.model, secure: ph.link?.status.secure ?? false, sensitive: ph.link?.status.sensitive ?? false, locked: v.locked, kind: v.kind, bridge: v.bridge }, mirror: ph.video.on, error: ph.video.error, ...extra })));
}
function broadcastState(id: string) {
  const ph = phones.get(id);
  if (!ph?.viewers.size) return;
  const m = stateMsg(id);
  for (const v of ph.viewers) v.res.write(m);
}

function startVideo(id: string): Promise<void> {
  const ph = phone(id);
  if (ph.video.on) return request(id, 'video_keyframe').then(() => {}, () => {});
  if (ph.video.starting) return ph.video.starting;
  ph.video.starting = request(id, 'video_start', { maxSize: 1280, bitRate: 4_000_000, fps: 30, keyIntervalS: 2 })
    .then(() => {
      ph.video.on = true;
      ph.video.error = null;
    })
    .catch((e: PhoneError) => {
      ph.video.error = e.code === 'needs_consent' ? 'needs_consent' : e.code === 'locked' ? 'locked' : e.message;
      // The consent dialog (or the lock screen) is on the phone: try again while someone watches.
      if (['needs_consent', 'locked', 'timeout', 'busy'].includes(e.code)) setTimeout(() => { if (ph.viewers.size && ph.link?.agentMode && !ph.video.on) startVideo(id).catch(() => {}); }, 5000).unref?.();
    })
    .finally(() => {
      ph.video.starting = null;
      broadcastState(id);
    });
  return ph.video.starting;
}

function videoIdle(id: string) {
  const ph = phone(id);
  if (ph.video.idle) clearTimeout(ph.video.idle);
  if (ph.viewers.size) return;
  ph.video.idle = setTimeout(() => {
    if (ph.viewers.size || !ph.link) return;
    request(id, 'video_stop').catch(() => {});
    ph.video.on = false;
    ph.video.info = ph.video.config = null;
  }, LIMITS.videoIdleMs);
  ph.video.idle.unref?.();
}

export function streamVideo(req: http.IncomingMessage, res: http.ServerResponse, caller: Caller, id: string) {
  const ph = phone(id);
  // At the limit, the oldest view makes room (a view whose browser vanished without closing must not lock the phone out).
  if (ph.viewers.size >= LIMITS.viewers) {
    const oldest = ph.viewers.values().next().value!;
    ph.viewers.delete(oldest);
    oldest.res.end();
  }
  res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no', 'x-content-type-options': 'nosniff' });
  const v: Viewer = { res, waitKey: true, agent: caller.id, since: Date.now(), gotKey: false };
  ph.viewers.add(v);
  // b20: no picture after a few seconds (a slow start, a lost key frame): screenshots until one comes (phonesnap.ts)
  snap.watch(id, { viewers: () => ph.viewers, usable: () => !!ph.link?.hello && ph.link.agentMode, videoOn: () => ph.video.on, caps: () => ph.link?.hello?.caps ?? [], request: (op, args) => request(id, op, args), pack, log });
  if (ph.video.idle) clearTimeout(ph.video.idle);
  res.write(stateMsg(id));
  if (ph.video.info) res.write(pack(W.INFO, ph.video.info));
  if (ph.video.config) res.write(pack(W.CONFIG, ph.video.config));
  const ping = setInterval(() => res.write(pack(W.PING)), 10_000);
  req.on('close', () => {
    clearInterval(ping);
    ph.viewers.delete(v);
    videoIdle(id);
  });
  if (ph.link?.agentMode) startVideo(id).catch(() => {});
}

const INPUT_KEYS = new Set(['back', 'home', 'recents', 'notifications', 'quick_settings', 'enter', 'delete', 'Backspace', 'Enter', 'Escape', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Delete', 'Home', 'End', 'PageUp', 'PageDown']);
export function input(id: string, events: unknown) {
  const ph = phone(id);
  const link = ph.link;
  if (!link?.hello) throw new PhoneError('offline', 'the phone is not connected', 503);
  const list = (Array.isArray(events) ? events : []).slice(0, 200);
  // A bridge's pairing form / Connect / Disconnect in the live view work with no phone connected.
  const bridgeOnly = isBridge(link) && list.length > 0 && list.every((e: any) => e?.t === 'bridge');
  if (!link.agentMode && !bridgeOnly) throw new PhoneError('agent_mode_off', 'agent mode is off on the phone', 409);
  const clean: unknown[] = [];
  const now = Date.now();
  if (now - ph.input.at > 1000) ph.input = { at: now, n: 0 };
  const c01 = (v: unknown) => Math.max(0, Math.min(1, Number(v) || 0));
  for (const e of list as any[]) {
    if (ph.input.n >= LIMITS.inputPerSecond) break;
    if (e?.t === 'touch' && ['down', 'move', 'up'].includes(e.a)) clean.push({ t: 'touch', a: e.a, x: c01(e.x), y: c01(e.y) });
    else if (e?.t === 'scroll') clean.push({ t: 'scroll', x: c01(e.x), y: c01(e.y), dx: Math.max(-10, Math.min(10, Number(e.dx) || 0)), dy: Math.max(-10, Math.min(10, Number(e.dy) || 0)) });
    else if (e?.t === 'key' && INPUT_KEYS.has(e.key)) clean.push({ t: 'key', key: e.key });
    else if (e?.t === 'text' && typeof e.text === 'string' && e.text) clean.push({ t: 'text', text: e.text.slice(0, 2000) });
    else if (e?.t === 'bridge' && isBridge(link) && ['pair', 'connect', 'disconnect'].includes(e.action)) {
      const addr = (v: unknown) => (typeof v === 'string' && /^[\w.:\[\]-]{3,64}$/.test(v.trim()) ? v.trim() : undefined);
      clean.push({ t: 'bridge', action: e.action, code: typeof e.code === 'string' && /^\d{6}$/.test(e.code.trim()) ? e.code.trim() : undefined, host: addr(e.host), connect: addr(e.connect) });
    }
    else continue;
    ph.input.n++;
  }
  if (clean.length) sendJson(link, { type: 'input', events: clean });
  return { ok: true, sent: clean.length, dropped: list.length - clean.length };
}

// ---------------------------------------------------------------- HTTP routes

type Json = (res: http.ServerResponse, status: number, body: unknown) => void;
type ReadJson = (req: http.IncomingMessage, limit?: number) => Promise<any>;

/**
 * One agent request to a phone it may drive (the op checked, the per-phone rate limit), resolving with the phone's
 * result. Throws RelayError (404 no such phone, 400 unknown op) or PhoneError (the phone's code, rate_limited).
 */
export function call(caller: Caller, id: string, op: string, args: unknown): Promise<any> {
  phoneFor(caller, id);
  if (!OPS.has(op)) throw new RelayError(`unknown op "${op.slice(0, 30)}"`, 400);
  const ph = phone(id);
  const now = Date.now();
  ph.calls = ph.calls.filter((t) => now - t < 60_000);
  if (ph.calls.length >= LIMITS.callsPerMinute) throw new PhoneError('rate_limited', `${LIMITS.callsPerMinute} phone requests a minute at most: slow down`, 429);
  ph.calls.push(now);
  return request(id, op, args && typeof args === 'object' ? (args as Record<string, unknown>) : {});
}

/** /agent-api/phones…, for the calling agent (its owner's phones only). */
export async function agentRoute(req: http.IncomingMessage, res: http.ServerResponse, p: string, method: string, url: URL, caller: Caller, json: Json, readJson: ReadJson): Promise<boolean> {
  if (!p.startsWith('/agent-api/phones')) return false;
  if (p === '/agent-api/phones' && method === 'GET') return json(res, 200, { phones: caller.owner ? phonesOf(caller.owner) : [] }), true;
  const m = /^\/agent-api\/phones\/(d[a-f0-9]{4,16})\/(call|ticket|video|input)$/.exec(p);
  if (!m) throw new RelayError('not found', 404);
  const [, id, what] = m as unknown as [string, string, string];
  phoneFor(caller, id);
  if (what === 'call' && method === 'POST') {
    const b = await readJson(req, LIMITS.maxToPhone);
    try {
      return json(res, 200, { ok: true, result: await call(caller, id, String(b.op ?? ''), b.args) }), true;
    } catch (e) {
      if (e instanceof PhoneError) return json(res, e.status, { ok: false, error: e.message, code: e.code }), true;
      throw e;
    }
  }
  if (what === 'ticket' && method === 'POST') return json(res, 200, ticketFor(caller, id)), true;
  if (what === 'video' && method === 'GET') {
    checkTicket(caller, id, url.searchParams.get('ticket') ?? (req.headers['x-phone-ticket'] as string) ?? null);
    streamVideo(req, res, caller, id);
    return true;
  }
  if (what === 'input' && method === 'POST') {
    checkTicket(caller, id, url.searchParams.get('ticket') ?? (req.headers['x-phone-ticket'] as string) ?? null);
    const b = await readJson(req, 64 * 1024);
    try {
      return json(res, 200, input(id, b.events)), true;
    } catch (e) {
      if (e instanceof PhoneError) return json(res, e.status, { ok: false, error: e.message, code: e.code }), true;
      throw e;
    }
  }
  throw new RelayError('not found', 404);
}

/**
 * The owner's agent-mode switch for a phone bridge (My account → your phones): off drops the bridge's adb connection
 * to the phone at once (the bridge remembers it across restarts); on lets it reconnect. A Kriya-app phone has its own
 * switch on the phone (this answers 409 for it).
 */
export function setAgentMode(userId: string, id: string, on: boolean) {
  const d = D().ownedBy(userId).find((x) => x.id === id);
  if (!d) throw new RelayError('no such phone', 404);
  const link = phone(id).link;
  if (!link?.hello) throw new PhoneError('offline', 'the phone bridge is offline (its machine is off, or kriya-phone-bridge is not running)', 503);
  if (!isBridge(link)) throw new PhoneError('not_supported', 'agent mode of the Kriya app is switched on the phone itself', 409);
  sendJson(link, { type: 'agent_mode', on });
  log(`${id}: agent mode ${on ? 'on' : 'off'} (owner, from the panel)`);
  return view(d);
}

/**
 * The owner's "awake on USB" switch for a phone bridge (My account → your phones; b16, item 77): the bridge keeps the
 * phone awake while it is on USB, awake and unlocked (it never wakes or unlocks it). Kept on the bridge; it works with
 * the phone unplugged. A bridge without the cap awake_usb (older) answers 409.
 */
export function setAwakeOnUsb(userId: string, id: string, on: boolean) {
  const d = D().ownedBy(userId).find((x) => x.id === id);
  if (!d) throw new RelayError('no such phone', 404);
  const link = phone(id).link;
  if (!link?.hello) throw new PhoneError('offline', 'the phone bridge is offline (its machine is off, or kriya-phone-bridge is not running)', 503);
  if (!isBridge(link) || !link.hello.caps?.includes('awake_usb')) throw new PhoneError('not_supported', 'awake on USB needs the phone bridge from Kriya Host batch 16', 409);
  sendJson(link, { type: 'awake_on_usb', on });
  log(`${id}: awake on USB ${on ? 'on' : 'off'} (owner, from the panel)`);
  return view(d);
}

/** For tests: how many live views a phone has. */
export const viewerCount = (id: string) => phones.get(id)?.viewers.size ?? 0;

/** Cut a device's live link now (Kriya One: the phone was revoked). */
export function cut(id: string, code = 4401, reason = 'this phone was revoked') {
  phones.get(id)?.link?.ws.close(code, reason);
}

/** For tests: drop every link and timer. */
export function reset() {
  for (const [, ph] of phones) {
    ph.link?.ws.close(1001, 'reset');
    if (ph.video.idle) clearTimeout(ph.video.idle);
  }
  phones.clear();
  tickets.clear();
}
