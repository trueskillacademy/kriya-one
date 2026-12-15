// NAT-TMUXV1 (0.5.3) · a Kriya tmux server started by another tmux. Since 0.5.2 Kriya runs its bundled tmux (3.5a,
// NAT-NOTMUX1). An instance that ran on the system's tmux before (the one-liner's source app, the 0.5.1 app: Homebrew
// 3.8 on a Mac, the distribution's 3.x on Linux) keeps that tmux server alive across the upgrade or restart, on the same
// socket (-L kriya-one-<name>). tmux clients and servers of different versions can't talk ("server exited
// unexpectedly", "protocol version mismatch"), so every command of the new Kriya failed: the master never started, and
// neither `restart`, the stale-server reaper (NAT-UPG1) nor `stop` could end the old server.
// endForeignServer ends it: with the tmux binary that started it (`<that tmux> -S <socket> kill-server`, found from the
// process that listens on the socket: lsof, or /proc on Linux), else SIGTERM to that process. Only for Kriya's own
// sockets (the caller passes them; the CLI accepts kriya-one-* and kriya-signin-* only), never the default socket, and
// never a server run by the same tmux binary (that one answers: any other failure is not this).
// No imports from the server: kriya-native.sh runs it on its own (`node server/tmuxforeign.ts end SOCKET [OUR_TMUX]`).
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** What a tmux client prints when the server on its socket is another tmux version. */
export const FOREIGN_SERVER_RE = /server exited unexpectedly|protocol version mismatch/i;

/** A socket label Kriya may end a foreign server on: a plain name, never tmux's default socket. */
export const safeLabel = (label: string) => /^[A-Za-z0-9][\w.-]{0,100}$/.test(label) && label !== 'default';

/** Where `tmux -L label` puts its socket: $TMUX_TMPDIR (else /tmp), resolved, then tmux-<uid>/label (tmux's own rule). */
export function socketPath(label: string, env: NodeJS.ProcessEnv = process.env, uid = process.getuid?.() ?? 0, realpath = (p: string) => fs.realpathSync(p)): string {
  const base = env.TMUX_TMPDIR || '/tmp';
  let dir = base;
  try {
    dir = realpath(base);
  } catch {
    /* tmux uses it as given then */
  }
  return path.join(dir, `tmux-${uid}`, label);
}

/** Linux: the inodes of the listening unix sockets at `sockPath`, from /proc/net/unix. */
export function unixSocketInodes(procNetUnix: string, sockPath: string): string[] {
  const out: string[] = [];
  for (const line of procNetUnix.split('\n').slice(1)) {
    const f = line.trim().split(/\s+/);
    // Num RefCount Protocol Flags Type St Inode Path
    if (f.length >= 8 && f.slice(7).join(' ') === sockPath) out.push(f[6]!);
  }
  return out;
}

export type ForeignProbe = {
  /** The pids that hold `sockPath` open (the server; maybe a client of it for a moment). */
  holders(sockPath: string): Promise<number[]>;
  /** Every descendant of `pid` (a tmux server's panes: their shells and what runs in them). */
  descendants(pid: number): Promise<number[]>;
  /** The executable of `pid`, or null when it can't be told (or the file is gone). */
  exeOf(pid: number): Promise<string | null>;
  run(file: string, args: string[]): Promise<number>;
  alive(pid: number): boolean;
  signal(pid: number, sig: NodeJS.Signals): void;
  exists(p: string): boolean;
  realpath(p: string): string;
  sleep(ms: number): Promise<void>;
};

const execOut = (file: string, args: string[], timeout = 5000) =>
  new Promise<{ code: number; stdout: string }>((resolve) => {
    execFile(file, args, { timeout, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 }, (e: any, stdout) => resolve({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, stdout: stdout ?? '' }));
  });
const lsofBin = () => ['/usr/sbin/lsof', '/usr/bin/lsof', '/sbin/lsof'].find((f) => fs.existsSync(f)) ?? 'lsof';

/** The real system: lsof (macOS; Linux when there is one), /proc on Linux. */
export function systemProbe(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): ForeignProbe {
  const pids = (s: string) => [...new Set(s.split('\n').map((l) => Number(l.trim())).filter((n) => Number.isInteger(n) && n > 0))];
  return {
    async holders(sockPath) {
      const r = await execOut(lsofBin(), ['-t', '--', sockPath]);
      const viaLsof = pids(r.stdout);
      if (viaLsof.length || platform !== 'linux') return viaLsof;
      let inodes: string[] = [];
      try {
        inodes = unixSocketInodes(fs.readFileSync('/proc/net/unix', 'utf8'), sockPath);
      } catch {
        return [];
      }
      if (!inodes.length) return [];
      const want = new Set(inodes.map((i) => `socket:[${i}]`));
      const uid = process.getuid?.();
      const found: number[] = [];
      for (const d of fs.readdirSync('/proc')) {
        if (!/^\d+$/.test(d)) continue;
        try {
          if (uid !== undefined && fs.statSync(`/proc/${d}`).uid !== uid) continue;
          for (const fd of fs.readdirSync(`/proc/${d}/fd`)) {
            if (want.has(fs.readlinkSync(`/proc/${d}/fd/${fd}`))) {
              found.push(Number(d));
              break;
            }
          }
        } catch {
          /* gone, or not ours */
        }
      }
      return found;
    },
    async descendants(pid) {
      const r = await execOut('/bin/ps', ['-A', '-o', 'pid=,ppid=']);
      const kids = new Map<number, number[]>();
      for (const l of r.stdout.split('\n')) {
        const [c, p] = l.trim().split(/\s+/).map(Number);
        if (c && p !== undefined) kids.set(p, [...(kids.get(p) ?? []), c]);
      }
      const out: number[] = [];
      const walk = (p: number) => {
        for (const c of kids.get(p) ?? []) if (!out.includes(c)) (out.push(c), walk(c));
      };
      walk(pid);
      return out;
    },
    async exeOf(pid) {
      if (platform === 'linux') {
        try {
          const l = fs.readlinkSync(`/proc/${pid}/exe`);
          return / \(deleted\)$/.test(l) ? null : l;
        } catch {
          return null;
        }
      }
      const r = await execOut(lsofBin(), ['-a', '-p', String(pid), '-d', 'txt', '-Fn']);
      const n = r.stdout.split('\n').find((l) => l.startsWith('n'));
      return n ? n.slice(1) : null;
    },
    run: async (file, args) => (await new Promise<number>((resolve) => execFile(file, args, { timeout: 10_000, env }, (e: any) => resolve(e ? (typeof e.code === 'number' ? e.code : 1) : 0)))),
    alive(pid) {
      try {
        process.kill(pid, 0);
        return true;
      } catch (e: any) {
        return e?.code === 'EPERM';
      }
    },
    signal: (pid, sig) => process.kill(pid, sig),
    exists: (p) => fs.existsSync(p),
    realpath: (p) => fs.realpathSync(p),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
}

export type ForeignResult = { ended: boolean; pid?: number; exe?: string | null; how?: 'kill-server' | 'SIGTERM'; why: string };

/**
 * End the tmux server on Kriya's socket `label` when `ourTmux` can't talk to it because another tmux binary runs it.
 * Call it only after `ourTmux` failed on that socket with FOREIGN_SERVER_RE. Never throws.
 */
export async function endForeignServer(label: string, ourTmux: string, { env = process.env, probe = systemProbe(process.platform, env), uid = process.getuid?.() ?? 0, waitMs = 3000 } = {}): Promise<ForeignResult> {
  try {
    if (!safeLabel(label)) return { ended: false, why: `not a socket Kriya ends (${label || 'default'})` };
    const sock = socketPath(label, env, uid, probe.realpath);
    if (!probe.exists(sock)) return { ended: false, why: `no socket at ${sock}` };
    const real = (p: string) => {
      try {
        return probe.realpath(p);
      } catch {
        return p;
      }
    };
    const ours = real(ourTmux);
    const servers: { pid: number; exe: string | null }[] = [];
    for (const pid of await probe.holders(sock)) {
      if (pid === process.pid) continue;
      const exe = await probe.exeOf(pid);
      // Only a tmux process (its binary is named tmux), or one whose binary is gone (Homebrew replaced it).
      if (exe !== null && !/(^|\/)tmux[^/]*$/.test(exe)) continue;
      servers.push({ pid, exe });
    }
    if (!servers.length) return { ended: false, why: `no tmux process holds ${sock}` };
    const foreign = servers.filter((s) => s.exe === null || real(s.exe) !== ours);
    if (!foreign.length) return { ended: false, why: `the server on ${sock} is run by ${ourTmux} itself` };
    const gone = async (pid: number) => {
      for (let t = 0; t < waitMs; t += 100) {
        if (!probe.alive(pid)) return true;
        await probe.sleep(100);
      }
      return !probe.alive(pid);
    };
    let last: ForeignResult = { ended: false, why: 'nothing done' };
    // Its panes (the old master's shell and Claude Code): they end with the server, a moment later. The new master
    // must not start before (Claude Code: "Session ID … is already in use" when it resumes the same conversation).
    const panes = (await Promise.all(foreign.map((s) => probe.descendants(s.pid)))).flat();
    const panesGone = async () => {
      const left = async () => {
        for (let t = 0; t < 5000; t += 100) {
          if (!panes.some((p) => probe.alive(p))) return [];
          await probe.sleep(100);
        }
        return panes.filter((p) => probe.alive(p));
      };
      const stuck = await left();
      for (const p of stuck) {
        try {
          probe.signal(p, 'SIGTERM');
        } catch {
          /* gone */
        }
      }
      if (stuck.length) await left();
    };
    for (const s of foreign) {
      if (s.exe && probe.exists(s.exe)) {
        await probe.run(s.exe, ['-S', sock, 'kill-server']);
        if (await gone(s.pid)) {
          last = { ended: true, pid: s.pid, exe: s.exe, how: 'kill-server', why: `ended with ${s.exe} -S ${sock} kill-server` };
          continue;
        }
      }
      try {
        probe.signal(s.pid, 'SIGTERM');
      } catch {
        /* gone already */
      }
      last = (await gone(s.pid))
        ? { ended: true, pid: s.pid, exe: s.exe, how: 'SIGTERM', why: `ended pid ${s.pid} with SIGTERM (${s.exe ? `${s.exe} could not` : 'its tmux binary is gone, so it could not'} end it)` }
        : { ended: false, pid: s.pid, exe: s.exe, why: `pid ${s.pid} did not end on SIGTERM` };
      if (!last.ended) return last;
    }
    if (last.ended) await panesGone();
    return last;
  } catch (e: any) {
    return { ended: false, why: String(e?.message ?? e) };
  }
}

// kriya-native.sh stop (stop_tmux_servers): `node server/tmuxforeign.ts end kriya-one-<name> <the tmux it used>`.
const realOr = (p: string) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};
if (process.argv[1] && realOr(process.argv[1]) === realOr(fileURLToPath(import.meta.url))) {
  const [cmd, label = '', ours = 'tmux'] = process.argv.slice(2);
  if (cmd !== 'end' || !/^kriya-(one|signin)-[\w.-]+$/.test(label)) {
    console.error('usage: node server/tmuxforeign.ts end kriya-one-<name>|kriya-signin-kriya-one-<name> [OUR_TMUX]');
    process.exit(2);
  }
  const r = await endForeignServer(label, ours);
  if (r.ended) console.log(`ended the tmux server -L ${label} of another tmux (${r.exe ?? `pid ${r.pid}`}): ${r.why}`);
  process.exit(r.ended ? 0 : 1);
}
