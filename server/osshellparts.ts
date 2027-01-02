import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { NewAppError } from './osnewapprules.ts';
import type { Needs } from './osshellneeds.ts';
import type { System } from './osshellpack.ts';

// The parts for native apps that don't come with Kriya: the ready-made shell for this computer's system, downloaded the
// first time somebody makes such an app. Fixed version, size and SHA-256 stand here; a file that is not exactly that is
// deleted, never used. Interrupted downloads go on where they stopped. Settings can show and remove them.

export const SHELL_VERSION = '1.0.0';
/** The one address all of them come from. */
export const PARTS_URL = 'https://github.com/trueskillacademy/kriya-one/releases/download/app-shell-v';

export interface Pin {
  file: string;
  size: number;
  sha256: string;
}
/**
 * One per system. null: never tried there, and the kind is not offered. native-shell/BUILD.md says how the files are made
 * and what was tried; a system is taken back by putting null in its line. The size and the SHA-256 are those of the file
 * that is published, never of a new build.
 */
export const PINS: Record<string, Pin | null> = {
  'darwin-arm64': { file: 'kriya-app-shell-darwin-arm64', size: 6004416, sha256: '5bf2809ec837cf6ca63093c00469e5972ac424dd6a42459f7ce45668a3a089db' },
  'darwin-x64': null,
  'win32-x64': { file: 'kriya-app-shell-win32-x64.exe', size: 4390400, sha256: '0d141839edd1063f8b5df27642083b7b0556f9b7a6e178b7f6cbfa673243df30' },
  'win32-arm64': { file: 'kriya-app-shell-win32-arm64.exe', size: 4207104, sha256: '963652d5fa0bea6e764c56438ab7ec93f10b75fc14e0e98de7b778f76b57cb3e' },
  'linux-x64': { file: 'kriya-app-shell-linux-x64', size: 8498608, sha256: 'a18337e3eb1bb529384c636581b985858199ea40a3e5fc6991db6023581cd4b0' },
  'linux-arm64': { file: 'kriya-app-shell-linux-arm64', size: 7938240, sha256: 'f128e259edc67494a1914752cc1391ecf6c6bc2ed2da4a4fbf0b1a1c99b54a38' },
};

export type PartState = 'unavailable' | 'none' | 'loading' | 'have' | 'failed';
export interface PartView {
  id: 'base' | 'tools';
  name: string;
  why: string;
  state: PartState;
  /** Bytes; null while it is not known. */
  size: number | null;
  done: number;
  /** Why it failed or is not there, in plain words. */
  note: string | null;
  /** What this computer itself lacks for such an app (osshellneeds.ts). Nothing is downloaded or made until it is there. */
  needs: Needs | null;
}

export const systemName = (s: NodeJS.Platform) => (s === 'darwin' ? 'Mac' : s === 'win32' ? 'Windows' : 'Linux');
const makerOf = (s: NodeJS.Platform) => (s === 'darwin' ? 'Apple' : s === 'win32' ? 'Microsoft' : 'your system');

export interface Opts {
  dir: string;
  platform?: NodeJS.Platform;
  arch?: string;
  pins?: Record<string, Pin | null>;
  url?: string;
  /** What the computer lacks; left out: nothing is looked for. */
  needs?: () => Needs | null;
  onChange?: () => void;
  /** Free bytes where the parts go. */
  free?: (dir: string) => number;
  stallMs?: number;
  attempts?: number;
  waitMs?: number;
}

class Again extends Error {}
const NO_NET = 'Kriya could not reach the download. Check the internet connection and try again. It goes on where it stopped.';

export function createParts(o: Opts) {
  const platform = o.platform ?? process.platform;
  const key = `${platform}-${o.arch ?? process.arch}`;
  const pin = (o.pins ?? PINS)[key] ?? null;
  const base = `${o.url ?? PARTS_URL}${SHELL_VERSION}/`;
  const dir = path.join(o.dir, `shell-${SHELL_VERSION}`);
  const dest = pin ? path.join(dir, pin.file) : '';
  const part = `${dest}.part`;
  const free = o.free ?? ((d: string) => {
    const s = fs.statfsSync(d);
    return s.bavail * s.bsize;
  });
  let running: { ac: AbortController; p: Promise<void> } | null = null;
  let note: string | null = null;
  let done = 0;
  const sizeOf = (f: string) => {
    try {
      return fs.statSync(f).size;
    } catch {
      return -1;
    }
  };
  const have = () => !!pin && sizeOf(dest) === pin.size;
  const changed = () => o.onChange?.();
  /** Only asked where there is a program to have: elsewhere nothing would be gained by installing it. */
  const needs = () => (pin ? (o.needs?.() ?? null) : null);
  if (pin && !have()) done = Math.max(0, sizeOf(part));

  async function sha(f: string) {
    const h = crypto.createHash('sha256');
    for await (const c of fs.createReadStream(f)) h.update(c as Buffer);
    return h.digest('hex');
  }

  async function once(p: Pin, signal: AbortSignal) {
    let at = Math.max(0, sizeOf(part));
    if (at > p.size) fs.rmSync(part, { force: true }), (at = 0);
    if (at < p.size) {
      const stall = new AbortController();
      let t: NodeJS.Timeout | undefined;
      const arm = () => {
        clearTimeout(t);
        t = setTimeout(() => stall.abort(), o.stallMs ?? 60_000);
      };
      arm();
      let fd: number | null = null;
      try {
        const r = await fetch(base + p.file, { signal: AbortSignal.any([signal, stall.signal]), headers: at ? { range: `bytes=${at}-` } : {} });
        if (r.status === 404 || r.status === 403 || r.status === 410) throw new NewAppError(503, 'unavailable', 'The parts are not available yet. Nothing was downloaded.');
        if (r.status === 416) {
          fs.rmSync(part, { force: true });
          throw new Again();
        }
        if (r.status !== 200 && r.status !== 206) throw new Again();
        // Another place than asked for, or the whole file again: from the start.
        const from = r.status === 206 ? Number(r.headers.get('content-range')?.match(/^bytes (\d+)-/)?.[1] ?? NaN) : 0;
        if (from !== at) {
          if (from !== 0) throw new Again();
          at = 0;
        }
        fd = fs.openSync(part, at ? 'a' : 'w', 0o600);
        for await (const c of Readable.fromWeb(r.body as import('node:stream/web').ReadableStream)) {
          arm();
          at += (c as Buffer).length;
          if (at > p.size) break; // more than it can be: the check below refuses it
          fs.writeSync(fd, c as Buffer);
          done = at;
          changed();
        }
      } finally {
        clearTimeout(t);
        if (fd !== null) fs.closeSync(fd);
      }
      if (at < p.size) throw new Again();
    }
    if (at > p.size || (await sha(part)) !== p.sha256) {
      fs.rmSync(part, { force: true });
      done = 0;
      throw new NewAppError(502, 'checksum', 'What arrived is not the right file, so Kriya deleted it. Try again.');
    }
    signal.throwIfAborted();
    fs.chmodSync(part, 0o755);
    fs.renameSync(part, dest);
  }

  async function load(p: Pin, signal: AbortSignal) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const need = p.size - Math.max(0, sizeOf(part));
    if (free(dir) < need + 50 * 1024 * 1024) throw new NewAppError(507, 'no_space', `There is not enough free space on this computer: ${mb(need)} are needed.`);
    for (let n = 1; ; n++) {
      try {
        return await once(p, signal);
      } catch (e) {
        if (signal.aborted) throw e;
        if (e instanceof NewAppError) throw e;
        const code = (e as NodeJS.ErrnoException).code;
        if (code === 'ENOSPC' || code === 'EDQUOT') throw new NewAppError(507, 'no_space', 'The disk of this computer is full. Free some space and try again.');
        if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') throw new NewAppError(500, 'no_write', 'Kriya may not save the parts in its own folder.');
        if (n >= (o.attempts ?? 4)) throw new NewAppError(502, 'offline', NO_NET);
        await new Promise((ok) => setTimeout(ok, (o.waitMs ?? 1500) * n));
        signal.throwIfAborted();
      }
    }
  }

  return {
    platform,
    system: platform as System,
    have,
    needs,
    /** The checked file, or an error. Its SHA-256 is looked at again: it may have been changed since. */
    async file(): Promise<string> {
      if (!pin || !have()) throw new NewAppError(409, 'no_parts', `The parts for ${systemName(platform)} apps are not on this computer.`);
      if ((await sha(dest)) !== pin.sha256) {
        fs.rmSync(dest, { force: true });
        done = 0;
        changed();
        throw new NewAppError(409, 'no_parts', `The parts for ${systemName(platform)} apps were changed, so Kriya removed them. Download them again.`);
      }
      return dest;
    },
    /** Starts it, or joins the one that runs. Rejects with the reason. */
    get(): Promise<void> {
      if (!pin) return Promise.reject(new NewAppError(503, 'unavailable', `Making ${systemName(platform)} apps is not available yet.`));
      if (have()) return Promise.resolve();
      const n = needs();
      if (n) return Promise.reject(new NewAppError(409, 'needs', needsText(n)));
      if (running) return running.p;
      const ac = new AbortController();
      note = null;
      const p = load(pin, ac.signal).then(
        () => void ((running = null), (done = pin.size), changed()),
        (e) => {
          running = null;
          done = Math.max(0, sizeOf(part));
          if (!ac.signal.aborted) note = e instanceof NewAppError ? e.message : NO_NET;
          changed();
          throw ac.signal.aborted ? new NewAppError(409, 'stopped', 'The download was stopped.') : e;
        },
      );
      running = { ac, p };
      p.catch(() => {});
      changed();
      return p;
    },
    /** Stops a running download and deletes what is there. Apps already made have their own copy. */
    async remove(): Promise<void> {
      const r = running;
      r?.ac.abort();
      await r?.p.catch(() => {});
      fs.rmSync(dir, { recursive: true, force: true });
      done = 0;
      note = null;
      changed();
    },
    list(): PartView[] {
      const state: PartState = !pin ? 'unavailable' : have() ? 'have' : running ? 'loading' : note ? 'failed' : 'none';
      return [
        { id: 'base', name: `Parts for ${systemName(platform)} apps`, why: 'For every native app', state, size: pin?.size ?? null, done: state === 'have' ? pin!.size : done, note: !pin ? 'Not available yet' : state === 'have' ? null : note, needs: needs() },
        // The large build tools come from Apple or Microsoft themselves; Kriya can't fetch them yet (native-shell/BUILD.md).
        { id: 'tools', name: `Extra build tools from ${makerOf(platform)}`, why: 'For apps that talk to a device, for example on USB', state: 'unavailable', size: null, done: 0, note: 'Not available yet', needs: null },
      ];
    },
  };
}
/** In one line, for a message: what to install, and how. */
export const needsText = (n: Needs) => `${n.text}${n.command ? ` In a terminal: ${n.command}` : n.url ? ` ${n.url}` : ''}`;
export type Parts = ReturnType<typeof createParts>;
export const mb = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);
