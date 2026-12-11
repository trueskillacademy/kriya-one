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
