import { execFile, execFileSync } from 'node:child_process';

// Cross-OS process tree termination (X3): uses `taskkill /PID <pid> /T /F` on Windows and process-group kill
// (`process.kill(-pid, signal)`) with single-PID fallback on POSIX.

export interface KillTreeOptions {
  platform?: NodeJS.Platform;
  /** On Windows, pass /F (default true). */
  force?: boolean;
  /** Injectable runners for deterministic unit tests. */
  exec?: (file: string, args: string[], opts: { windowsHide: boolean }) => void;
  kill?: (pid: number, signal?: NodeJS.Signals | number) => void;
}

/** Terminate `pid` and its entire child process tree across POSIX and Windows. */
export function killTree(
  pid: number | undefined | null,
  signal: NodeJS.Signals = 'SIGTERM',
  opts: KillTreeOptions = {},
): boolean {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
  const platform = opts.platform ?? process.platform;
  const force = opts.force ?? true;

  if (platform === 'win32') {
    const args = ['/PID', String(pid), '/T', ...(force ? ['/F'] : [])];
    const run = opts.exec ?? ((file, a, o) => {
      try {
        const child = execFile(file, a, { ...o, timeout: 10_000 }, () => {});
        child.unref?.();
      } catch {
        /* ignore taskkill spawn failure */
      }
    });
    try {
      run('taskkill', args, { windowsHide: true });
      return true;
    } catch {
      try {
        (opts.kill ?? process.kill)(pid);
        return true;
      } catch {
        return false;
      }
    }
  }

  const killFn = opts.kill ?? process.kill;
  try {
    killFn(-pid, signal);
    return true;
  } catch {
    try {
      killFn(pid, signal);
      return true;
    } catch {
      return false;
    }
  }
}

/** Synchronous variant of killTree for exit / shutdown handlers. */
export function killTreeSync(
  pid: number | undefined | null,
  signal: NodeJS.Signals = 'SIGTERM',
  opts: Omit<KillTreeOptions, 'exec'> & { execSync?: (file: string, args: string[], opts: { windowsHide: boolean; timeout: number; stdio: 'ignore' }) => void } = {},
): boolean {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
  const platform = opts.platform ?? process.platform;
  const force = opts.force ?? true;

  if (platform === 'win32') {
    const args = ['/PID', String(pid), '/T', ...(force ? ['/F'] : [])];
    const runSync = opts.execSync ?? ((file, a, o) => void execFileSync(file, a, o));
    try {
      runSync('taskkill', args, { windowsHide: true, timeout: 10_000, stdio: 'ignore' });
      return true;
    } catch {
      try {
        (opts.kill ?? process.kill)(pid);
        return true;
      } catch {
        return false;
      }
    }
  }

  return killTree(pid, signal, opts);
}

/**
 * Everything started below `pid`, ended at once, parents first so that none starts another: a session's running commands
 * too, which have process groups of their own and outlive their terminal. On Windows killTree does this (taskkill /T).
 */
export async function killBelow(pid: number | undefined | null, opts: { ps?: () => Promise<string>; kill?: (pid: number) => void } = {}): Promise<number[]> {
  if (!pid || pid <= 1 || (process.platform === 'win32' && !opts.ps)) return [];
  const ps = opts.ps ?? (() => new Promise<string>((ok) => execFile('ps', ['-eo', 'pid=,ppid='], { timeout: 3000, maxBuffer: 4 << 20 }, (_e, out) => ok(String(out ?? '')))));
  const kids = new Map<number, number[]>();
  for (const l of (await ps()).split('\n')) {
    const [p, pp] = l.trim().split(/\s+/).map(Number);
    if (p && pp) kids.set(pp, [...(kids.get(pp) ?? []), p]);
  }
  const all: number[] = [];
  for (let next = kids.get(pid) ?? []; next.length; next = next.flatMap((p) => kids.get(p) ?? [])) all.push(...next);
  for (const p of all) {
    try {
      (opts.kill ?? ((x) => process.kill(x, 'SIGKILL')))(p);
    } catch {
      /* ended meanwhile */
    }
  }
  return all;
}
