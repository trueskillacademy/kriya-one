import crypto from 'node:crypto';
import dgram from 'node:dgram';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { appLogTail, checkApp, ensureApp, stopAppNow, type AppCheck } from './apps.ts';
import { paths } from './config.ts';
import { nativeGuardStatus, spawnNativeGuarded, removeSeatbeltProfileFile } from './nativeguard.ts';

// Where the server of a review copy runs (Live review, livereview.ts): the native guard of every app somebody made, and no
// network. It gets none of Kriya's settings, secrets, services or addresses, and only the copy's own folders. That this holds
// on this computer is tried before the first copy opens (proof): where it does not hold, there is no Live review.

const RUN = path.join(import.meta.dirname, 'livereviewbox-run.mjs');
/** Its address of Kriya leads nowhere; an attempt is told as "Kriya". */
const NOWHERE = 'http://kriya.invalid';
/** Tests only, where no guard runs: a copy without the wall around it. Nothing in Kriya sets it. */
export const _test = { open: false };

export interface Box {
  key: string;
  /** The only folder it sees, laid out as a home of Kriya. */
  home: string;
  /** The app's folder in it. */
  dir: string;
  start: string;
  /** What tells this kind of app where it is. */
  env: Record<string, string>;
}
const doors = new Map<string, string>(); // key → the folder of its socket: a socket's path may only be short

function door(key: string): string {
  let d = doors.get(key);
  if (!d || !fs.existsSync(d)) doors.set(key, (d = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'kriya-lr-'))));
  return d;
}
const boxEnv = (b: Box, d: string): Record<string, string> => {
  const shared = path.join(b.home, 'shared');
  return { ...b.env, UPA_HOME: b.home, UPA_API: NOWHERE, UPA_SHARED: shared, UPA_SHARED_DIR: shared, KRIYA_SHARED_ROOT: shared, KRIYA_REVIEW_COPY: '1', KRIYA_HELD_FILE: path.join(d, 'held') };
};

/** Its port, started when it is not running. */
export function start(b: Box): Promise<number> {
  const d = door(b.key);
  const sock = path.join(d, 's');
  return ensureApp(b.key, path.join(b.dir, b.start), boxEnv(b, d), {}, { rw: [b.home, d], closed: { run: RUN, sock, open: _test.open } });
}
export const check = (b: Box): Promise<AppCheck> => checkApp(b.key, () => start(b));
export async function stop(key: string) {
  await stopAppNow(key);
  const d = doors.get(key);
  if (d) fs.rmSync(d, { recursive: true, force: true });
  doors.delete(key);
}

/** One program of the copy, to its end (a change of its data). Null: it went well, else why not. */
export async function once(b: Box, script: string, ms: number): Promise<string | null> {
  const d = door(b.key);
  const { child } = spawnNativeGuarded({ id: b.key, cwd: b.dir }, [process.execPath, path.join(b.dir, script)], { PATH: process.env.PATH ?? '', ...boxEnv(b, d) }, { role: 'app', rw: [b.home, d], ...(_test.open ? { mode: 'unguarded' as const } : { offline: { port: 9 } }) }, { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  for (const s of [child.stdout, child.stderr]) s?.on('data', (x) => (out = (out + x).slice(-2000)));
  const code = await new Promise<number | string>((ok) => {
    const t = setTimeout(() => (child.kill('SIGKILL'), ok('took too long')), ms);
    child.on('close', (c) => (clearTimeout(t), ok(c ?? 'was ended')));
    child.on('error', (e) => (clearTimeout(t), ok(e.message)));
  });
  await stop(b.key);
  return code === 0 ? null : `${typeof code === 'number' ? `it ended with ${code}` : code}${out.trim() ? `: ${out.trim().split('\n').slice(-4).join(' ')}` : ''}`;
}

const HOST = /^[a-z0-9.:[\]-]{1,120}$/i;
/** What the copy tried to reach and did not. The file is the copy's own: read as data, only names of places come out. */
export function held(key: string): string[] {
  const d = doors.get(key);
  if (!d) return [];
  try {
    const f = path.join(d, 'held');
    if (!fs.lstatSync(f).isFile()) return [];
    const text = fs.readFileSync(f, 'utf8').slice(0, 16_384);
    const out = new Set<string>();
    for (const l of text.split('\n').filter(Boolean)) {
      try {
        const to = String(JSON.parse(l).to ?? '');
        if (HOST.test(to)) out.add(to.startsWith('kriya.invalid') ? 'Kriya' : to.replace(/:(80|443)$/, ''));
      } catch {}
    }
    return [...out].slice(0, 20);
  } catch {
    return [];
  }
}
export const logOf = (key: string) => appLogTail(key, 15);

// ---------------------------------------------------------------- does it hold here?

const TRY = `
import net from 'node:net'; import fs from 'node:fs'; import dgram from 'node:dgram';
const [port, udp, secret] = process.argv.slice(1);
const to = (p, h) => new Promise((ok) => { const c = net.connect(Number(p), h, () => (c.destroy(), ok(true))); c.on('error', () => ok(false)); setTimeout(() => ok(false), 1500); });
const own = await new Promise((ok) => { const s = net.createServer().listen(Number(process.env.PORT), '127.0.0.1', async () => (ok(await to(process.env.PORT, '127.0.0.1')), s.close())); s.on('error', () => ok(false)); });
const out = await to(port, '127.0.0.1');
const lan = process.env.TRY_LAN ? await to(port, process.env.TRY_LAN) : false;
await new Promise((ok) => { const s = dgram.createSocket('udp4'); s.on('error', ok); s.send('x', Number(udp), '127.0.0.1', () => (s.close(), ok())); });
const sock = (p) => p ? new Promise((ok) => { const c = net.connect(p, () => (c.destroy(), ok(true))); c.on('error', () => ok(false)); }) : false;
const bus = await sock(process.env.TRY_BUS);
const names = await sock(process.env.TRY_BUS && '/run/systemd/resolve/io.systemd.Resolve');
let read = false; try { fs.readFileSync(secret); read = true; } catch {}
console.log(JSON.stringify({ own, out, lan, bus, names, read }));
process.exit(0);
`;

export interface Proof {
  ok: boolean;
  why: string;
  /** For the log and the proof script, never for the page. */
  detail?: string;
}
let proven: Promise<Proof> | null = null;
export const _reset = () => void (proven = null);
/** Tried once per start of Kriya: a program in the box reaches itself, and nothing outside. */
export const proof = (): Promise<Proof> => (_test.open ? Promise.resolve({ ok: true, why: '' }) : proven ??= prove().catch((e) => ({ ok: false, why: `This computer can’t keep a copy to itself. Kriya’s log has the details.`, detail: (e as Error).message })).then((p) => (p.ok || (console.error(`livereview: not offered: ${p.why}${p.detail ? ` (${p.detail})` : ''}`), (proven = null)), p)));

/** Without it a copy would have no limit on memory and processes, and what it started could not be ended for certain. */
export const NO_BUS = 'Kriya runs here outside your sign-in session, so this computer can’t set limits for a copy. Start Kriya while you are signed in to this computer, or as a service of your user, then try again.';

async function prove(): Promise<Proof> {
  if (process.env.KRIYA_NATIVE_GUARD === 'unguarded') return { ok: false, why: 'Kriya’s guard is switched off here, so a copy could not be kept to itself.' };
  if (process.platform !== 'linux' && process.platform !== 'darwin') return { ok: false, why: 'Live review does not work on this system yet: nothing here can keep a copy off the network.' };
  const g = nativeGuardStatus();
  if (!g.available) return { ok: false, why: 'Kriya’s guard does not run on this computer, so a copy could not be kept to itself. Settings, Safety Shield says how to switch it on.' };
  if (g.platform === 'linux' && !g.systemdScope) return { ok: false, why: NO_BUS };
  const dir = path.join(paths.home, 'live-review', `.try-${crypto.randomBytes(4).toString('hex')}`);
  const secret = path.join(paths.home, 'live-review', `.not-for-it-${crypto.randomBytes(4).toString('hex')}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(secret, 'x');
  let came = false;
  const tcp = net.createServer((s) => ((came = true), s.destroy()));
  const udp = dgram.createSocket('udp4');
  udp.on('message', () => (came = true));
  try {
    await new Promise<void>((ok) => tcp.listen(0, '0.0.0.0', ok));
    await new Promise<void>((ok) => udp.bind(0, '127.0.0.1', ok));
    const free = net.createServer();
    const port = await new Promise<number>((ok) => free.listen(0, '127.0.0.1', () => { const p = (free.address() as net.AddressInfo).port; free.close(() => ok(p)); }));
    const lan = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address ?? '';
    const { child, command } = spawnNativeGuarded({ id: 'live-review-try', cwd: dir }, [process.execPath, '--input-type=module', '-e', TRY, String((tcp.address() as net.AddressInfo).port), String(udp.address().port), secret], { PATH: process.env.PATH ?? '', PORT: String(port), TRY_LAN: lan, TRY_BUS: process.platform === 'linux' ? `/run/user/${process.getuid?.()}/bus` : '' }, { role: 'app', rw: [dir], offline: { port } }, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout?.on('data', (d) => (out += d));
    child.stderr?.on('data', (d) => (err = (err + d).slice(-500)));
    await new Promise<void>((ok) => {
      const t = setTimeout(() => (child.kill('SIGKILL'), ok()), 15_000);
      child.on('close', () => (clearTimeout(t), ok()));
      child.on('error', () => (clearTimeout(t), ok()));
    });
    removeSeatbeltProfileFile(command.profilePath);
    let r: { own?: boolean; out?: boolean; lan?: boolean; bus?: boolean; names?: boolean; read?: boolean } = {};
    try {
      r = JSON.parse(out.trim().split('\n').at(-1) ?? '');
    } catch {
      if (err.trim()) console.error(`livereview: the try did not start: ${err.trim()}`);
      return { ok: false, why: 'Kriya’s guard could not start a copy on this computer. Kriya’s log has the details.', detail: err.trim().split('\n').at(-1)?.slice(0, 300) };
    }
    if (!r.own) return { ok: false, why: 'The guard here lets a copy’s server not even reach itself.' };
    if (r.out || r.lan || r.names || came) return { ok: false, why: 'The guard here does not keep a program off the network.' };
    if (r.bus) return { ok: false, why: 'The guard here does not keep a program away from your sign-in session.' };
    if (r.read) return { ok: false, why: 'The guard here does not keep a program out of Kriya’s folders.' };
    return { ok: true, why: '' };
  } finally {
    tcp.close();
    udp.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(secret, { force: true });
  }
}
