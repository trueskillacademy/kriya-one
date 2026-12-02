import crypto from 'node:crypto';
import type http from 'node:http';
import type { Duplex } from 'node:stream';
import { config } from './config.ts';
import { hashToken, newDeviceToken, useDevices, type Device } from './devices.ts';
import { setupChanged } from './setupevents.ts';
import * as relay from './phonerelay.ts';

// Kriya One's phones (KRIYA_MODE=one; docs/kriya-one/PHONE.md): what the launchpad's My account → "Kriya app on your
// phone" and Settings → Devices do, for the one user. Settings → Phone pairs a phone: a device token (`upad_…`, only
// its SHA-256 kept) shown once as a QR code of kriya://setup?server=<this assistant's https address>&token=<token>,
// the link the Kriya app already takes (an admin's device link). The app then
//   GET /api/device/agents   (the token)  → this one assistant, at that address (what a launchpad answers)
//   /api/voice/session       (the token)  → chat and voice, replies, notifications (updates), approvals, phone actions
//   /api/voice/upload        (the token)  → attachments
// and a phone bridge (kriya-host phone-bridge, --url <address> --token <token>) or a Kriya app in agent mode links
// with GET /api/device/phone-link (server/phonerelay.ts, the launchpad's relay), so the android-device tool's device_*
// verbs drive it (server/phonelink.ts, in-process here). Every phone is the one user's (owner ONE).
// Kept in $UPA_HOME/.one/phones.json (one.ts's own folder: the server's uid, 0600; the sessions can't read or plant
// it). A token not used within PENDING_MS of being made is dropped: a QR code left on a screen stops working.

export const OWNER = 'one';
export const PENDING_MS = Number(process.env.KRIYA_ONE_PAIR_MS ?? 15 * 60_000);
const SEEN_WRITE_MS = 60_000;

export interface OnePhone extends Device {
  /** First used (the app or the bridge connected): null while the QR code waits. */
  claimedAt: string | null;
  lastSeen: string | null;
}
interface PhonesFile {
  address: string | null;
  devices: OnePhone[];
}

type Io = { read: <T>(name: string) => T | null; write: (name: string, data: unknown) => void };
let io: Io | null = null;
let cache: PhonesFile | null = null;

export class PhoneSetupError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const load = (): PhonesFile => {
  if (!io) throw new Error('onephones: init() first');
  if (!cache) {
    const f = io.read<PhonesFile>('phones.json');
    cache = { address: typeof f?.address === 'string' ? f.address : null, devices: Array.isArray(f?.devices) ? f.devices.filter((d) => d && typeof d.id === 'string' && typeof d.hash === 'string' && d.hash.startsWith('sha256:')) : [] };
  }
  return cache;
};
const save = () => (io!.write('phones.json', load()), setupChanged('phones'));
/** The phones that are paired and were used at least once (the master's instructions list the phone tool then). */
export const pairedNames = (): string[] => (io ? load().devices.filter((d) => !d.revokedAt && d.claimedAt).map((d) => d.name) : []);

/** Expired QR codes go (a phone that never connected). */
function prune(now = Date.now()) {
  const f = load();
  const keep = f.devices.filter((d) => d.claimedAt || now - Date.parse(d.createdAt) < PENDING_MS);
  if (keep.length !== f.devices.length) {
    f.devices = keep;
    save();
  }
}

/** The phone a device token belongs to, marked as used (claimed, last seen). */
export function byToken(token: string | undefined | null): OnePhone | null {
  if (!token || !token.startsWith('upad_') || token.length > 200) return null;
  prune();
  const want = Buffer.from(hashToken(token));
  const d = load().devices.find((x) => {
    const got = Buffer.from(x.hash);
    return got.length === want.length && crypto.timingSafeEqual(got, want) && !x.revokedAt;
  });
  if (!d) return null;
  const now = new Date();
  const write = !d.claimedAt || !d.lastSeen || now.getTime() - Date.parse(d.lastSeen) > SEEN_WRITE_MS;
  d.claimedAt ??= now.toISOString();
  d.lastSeen = now.toISOString();
  if (write) save();
  return d;
}

const relayDevice = (d: OnePhone): relay.RelayDevice => ({ id: d.id, name: d.name, owner: OWNER, lastSeen: d.lastSeen });

/** Before anything takes a device token (one.ts init): the store, devices.ts's source, the relay's directory. */
export function init(files: Io) {
  io = files;
  cache = null;
  // In Kriya One these are the only device tokens: not $UPA_HOME/state/devices.json, which the sessions could write.
  useDevices((t) => byToken(t));
  relay.configure({
    name: 'kriya-one',
    byToken: (t) => {
      const d = byToken(t);
      return d ? relayDevice(d) : null;
    },
    byId: (id) => {
      const d = load().devices.find((x) => x.id === id && !x.revokedAt);
      return d ? relayDevice(d) : null;
    },
    ownedBy: (owner) => (owner === OWNER ? load().devices.filter((d) => !d.revokedAt).map(relayDevice) : []),
    ownerActive: (owner) => owner === OWNER,
  });
}

// ---------------------------------------------------------------- the address the phone uses

/** The assistant's address as the phone reaches it: an https:// origin (tailscale serve, or a reverse proxy). */
export function checkAddress(v: unknown): string {
  const raw = String(v ?? '').trim();
  let u: URL;
  try {
    u = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    throw new PhoneSetupError('that is not an address');
  }
  if (u.protocol !== 'https:') throw new PhoneSetupError('the phone needs an https:// address (the Kriya app and its microphone need it): e.g. tailscale serve');
  if (u.username || u.password || (u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) throw new PhoneSetupError('just the address, like https://desk.example.ts.net');
  return u.origin;
}

export function setAddress(v: unknown) {
  const f = load();
  f.address = v === null || v === '' ? null : checkAddress(v);
  save();
  return f.address;
}

export const address = () => load().address;

/** kriya://setup?server=…&token=…: what the QR code holds (the app's SetupLink). */
export const setupLink = (server: string, token: string) => `kriya://setup?${new URLSearchParams({ server, token })}`;

// ---------------------------------------------------------------- pairing, the list, revoking

/** A new phone: its token once (the QR code), and the bridge's install line. */
export function pair(name: unknown) {
  const f = load();
  if (!f.address) throw new PhoneSetupError('set the address the phone uses first', 409);
  const clean = String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) || 'My phone';
  if (/[\u0000-\u001f\u007f<>]/.test(clean)) throw new PhoneSetupError('the name has characters it cannot use');
  prune();
  if (f.devices.length >= 20) throw new PhoneSetupError('20 phones at most: revoke one first', 409);
  const token = newDeviceToken();
  const d: OnePhone = { id: 'd' + crypto.randomBytes(4).toString('hex'), name: clean, hash: hashToken(token), createdAt: new Date().toISOString(), revokedAt: null, claimedAt: null, lastSeen: null };
  f.devices.push(d);
  save();
  console.log(`kriya-one: phone ${d.id} (${d.name}) paired; its code is valid for ${Math.round(PENDING_MS / 60_000)} minutes until first use`);
  return {
    device: view(d),
    token,
    link: setupLink(f.address, token),
    bridge: `kriya-host phone-bridge install --url ${f.address} --token ${token}`,
    expiresAt: new Date(Date.parse(d.createdAt) + PENDING_MS).toISOString(),
  };
}

type Live = { voice: (id: string) => boolean; closeVoice: (id: string) => number };
let live: Live = { voice: () => false, closeVoice: () => 0 };
/** voicesession.ts: which phones have a voice session open, and closing them (a revoke). */
export const setLive = (l: Live) => void (live = l);

function view(d: OnePhone) {
  const link = relay.view(relayDevice(d));
  return {
    id: d.id,
    name: d.name,
    createdAt: d.createdAt,
    claimedAt: d.claimedAt,
    lastSeen: d.lastSeen,
    pending: !d.claimedAt,
    expiresAt: d.claimedAt ? null : new Date(Date.parse(d.createdAt) + PENDING_MS).toISOString(),
    app: live.voice(d.id),
    link: link.online ? { kind: link.kind, agentMode: link.agentMode, model: link.model, android: link.android, bridge: link.bridge ? { state: link.bridge.state, line: link.bridge.line } : null } : null,
  };
}

export function list() {
  prune();
  const f = load();
  return { address: f.address, phones: f.devices.filter((d) => !d.revokedAt).map(view) };
}

/** The token stops working now: its voice sessions and phone link are cut. */
export function revoke(id: string) {
  const f = load();
  const d = f.devices.find((x) => x.id === id);
  if (!d) throw new PhoneSetupError('no such phone', 404);
  f.devices = f.devices.filter((x) => x !== d);
  save();
  const voice = live.closeVoice(d.id);
  relay.cut(d.id);
  console.log(`kriya-one: phone ${d.id} revoked (${voice} voice session${voice === 1 ? '' : 's'} closed)`);
  return { ok: true };
}

/** A phone bridge's agent-mode switch (off: it drops its adb connection to the phone). */
export function setAgentMode(id: string, on: boolean) {
  relay.setAgentMode(OWNER, id, on);
  return list();
}

// ---------------------------------------------------------------- what the phone calls

type Json = (res: http.ServerResponse, status: number, body: unknown) => void;

/**
 * GET /api/device/agents (the device token): this assistant, as a launchpad lists a phone's assistants, so the app's
 * setup (a kriya://setup link with a token) and its agent picker work unchanged. True when handled.
 */
export function deviceRoute(req: http.IncomingMessage, res: http.ServerResponse, p: string, json: Json): boolean {
  if (p !== '/api/device/agents') return false;
  const token = req.headers.authorization?.match(/^Bearer\s+(\S+)/i)?.[1];
  const d = byToken(token);
  if (!d) return json(res, 401, { error: token ? 'unknown or revoked device token' : 'a device token is required' }), true;
  const id = config.agentId || 'one';
  const url = load().address;
  return json(res, 200, { agents: [{ id, name: config.agentName || 'Kriya One', status: 'running', url, mine: true }], active: id, device: { id: d.id, name: d.name } }), true;
}

/** The phone link's WebSocket (GET /api/device/phone-link): a phone bridge or the app in agent mode. */
export function upgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): boolean {
  if (new URL(req.url ?? '/', 'http://local').pathname !== '/api/device/phone-link') return false;
  relay.onUpgrade(req, socket, head);
  return true;
}

/** For tests. */
export const _reset = () => void (cache = null);
