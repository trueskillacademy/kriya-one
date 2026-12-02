import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { paths } from './config.ts';
import { atomicWrite, now } from './store.ts';

// Device tokens: what a phone app (the voice session) signs in with instead of the panel password. A token is
// `upad_<random>`; only its SHA-256 is stored. Two lists are read, both fresh when their file changes:
//
// - the launchpad's devices file (UPA_DEVICES_FILE, default devices.json next to UPA_PEERS_FILE, i.e.
//   /run/upa/devices.json in an agent container): devices made in the launchpad's Settings → Devices, valid on every
//   agent, so the app can follow a handoff;
// - this server's own $UPA_HOME/state/devices.json, managed with `node scripts/device-token.ts` (a standalone upa).

export interface Device {
  id: string;
  name: string;
  hash: string; // "sha256:<hex>"
  createdAt: string;
  revokedAt?: string | null;
}

export const hashToken = (token: string) => 'sha256:' + crypto.createHash('sha256').update(token).digest('hex');

/** A new token: `upad_` + 32 random bytes in base64url. */
export const newDeviceToken = () => 'upad_' + crypto.randomBytes(32).toString('base64url');

export const localDevicesFile = () => path.join(paths.state, 'devices.json');

export function launchpadDevicesFile() {
  if (process.env.UPA_DEVICES_FILE !== undefined) return process.env.UPA_DEVICES_FILE;
  const peers = process.env.UPA_PEERS_FILE;
  return peers ? path.join(path.dirname(peers), 'devices.json') : '';
}

const cache = new Map<string, { mtimeMs: number; devices: Device[] }>();

export function readDevices(file: string): Device[] {
  if (!file) return [];
  let st: fs.Stats;
  try {
    st = fs.statSync(file);
  } catch {
    cache.delete(file);
    return [];
  }
  const hit = cache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs) return hit.devices;
  let devices: Device[] = [];
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const list = Array.isArray(raw) ? raw : raw?.devices;
    if (Array.isArray(list)) devices = list.filter((d) => d && typeof d.id === 'string' && typeof d.hash === 'string' && d.hash.startsWith('sha256:'));
  } catch {
    /* broken file: no devices */
  }
  cache.set(file, { mtimeMs: st.mtimeMs, devices });
  return devices;
}

let only: ((token: string) => Device | null) | null = null;
/**
 * Kriya One (server/onephones.ts): its own paired phones are the only device tokens, and the two files above are not
 * read ($UPA_HOME/state is writable by the sessions there).
 */
export const useDevices = (fn: (token: string) => Device | null) => void (only = fn);

/** The device a bearer token belongs to (not revoked), or null. */
export function deviceForToken(token: string | undefined | null): (Device & { source: 'launchpad' | 'local' }) | null {
  if (!token || !token.startsWith('upad_') || token.length > 200) return null;
  if (only) {
    const d = only(token);
    return d ? { ...d, source: 'local' } : null;
  }
  const want = Buffer.from(hashToken(token));
  for (const [source, file] of [['launchpad', launchpadDevicesFile()], ['local', localDevicesFile()]] as const) {
    for (const d of readDevices(file)) {
      const got = Buffer.from(d.hash);
      if (got.length === want.length && crypto.timingSafeEqual(got, want) && !d.revokedAt) return { ...d, source };
    }
  }
  return null;
}

// ---- the local list (standalone upa) ----

function writeLocal(devices: Device[]) {
  fs.mkdirSync(path.dirname(localDevicesFile()), { recursive: true });
  atomicWrite(localDevicesFile(), JSON.stringify({ devices }, null, 2) + '\n');
  try {
    fs.chmodSync(localDevicesFile(), 0o600);
  } catch {}
}

export function addLocalDevice(name: string): { device: Device; token: string } {
  const clean = name.trim().slice(0, 60);
  if (!clean) throw new Error('give the device a name');
  const token = newDeviceToken();
  const device: Device = { id: 'd' + crypto.randomBytes(4).toString('hex'), name: clean, hash: hashToken(token), createdAt: now(), revokedAt: null };
  writeLocal([...readDevices(localDevicesFile()), device]);
  return { device, token };
}

export function revokeLocalDevice(idOrName: string): Device {
  const list = readDevices(localDevicesFile());
  const d = list.find((x) => x.id === idOrName || x.name === idOrName);
  if (!d) throw new Error(`no device ${idOrName}`);
  writeLocal(list.filter((x) => x !== d));
  return d;
}
