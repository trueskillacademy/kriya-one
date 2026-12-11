import fs from 'node:fs';
import path from 'node:path';
import { paths } from './config.ts';
import { isNative } from './runtime.ts';

// O3 · Automatic Native Log Rotation.
// Rotates `server.log` and `server.err.log` safely on boot and periodically when > 10 MB (keeping 3 rotated archives)
// using copytruncate (`copyFileSync` + `truncateSync`) so open file descriptors held by launchd, systemd, nohup, or
// Windows Start-Process redirection never break or write to deleted inodes.

export const DEFAULT_MAX_BYTES = 10 * 1024 * 1024; // 10 MiB
export const DEFAULT_KEEP = 3;
export const DEFAULT_INTERVAL_MS = 15 * 60_000; // 15 minutes
export const DEFAULT_LOG_FILES = ['server.log', 'server.err.log'] as const;

export type RotateResult = {
  file: string;
  rotated: boolean;
  sizeBefore: number;
  archivedTo?: string;
  error?: string;
};

/** Resolve the native instance logs directory (`<instDir>/logs`), or `paths.logs` in container mode. */
export function resolveNativeLogsDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.KRIYA_LOGS_DIR?.trim()) return path.resolve(env.KRIYA_LOGS_DIR.trim());
  if (isNative(env)) {
    const agentRoot = env.KRIYA_AGENT_ROOT || env.UPA_HOME || paths.home;
    return path.join(path.dirname(path.resolve(agentRoot)), 'logs');
  }
  return paths.logs;
}

/**
 * Rotate a single log file when its size reaches `maxBytes`, keeping `keep` rotated archives (`.1`..`.<keep>`).
 * Uses copytruncate by default so active writers keep writing cleanly to the truncated file descriptor.
 */
export function rotateLogFile(
  filePath: string,
  opts: { maxBytes?: number; keep?: number; copyTruncate?: boolean } = {},
): RotateResult {
  const maxBytes = Math.max(1024, opts.maxBytes ?? DEFAULT_MAX_BYTES);
  const keep = Math.max(1, Math.min(20, Math.floor(opts.keep ?? DEFAULT_KEEP)));
  const copyTruncate = opts.copyTruncate !== false;

  let st: fs.Stats;
  try {
    st = fs.statSync(filePath);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      return { file: filePath, rotated: false, sizeBefore: 0 };
    }
    return { file: filePath, rotated: false, sizeBefore: 0, error: (e as Error).message };
  }

  if (!st.isFile() || st.size < maxBytes) {
    return { file: filePath, rotated: false, sizeBefore: st.size };
  }

  try {
    // Drop oldest archive and shift .N -> .(N+1)
    const oldest = `${filePath}.${keep}`;
    fs.rmSync(oldest, { force: true });
    for (let i = keep - 1; i >= 1; i--) {
      const from = `${filePath}.${i}`;
      const to = `${filePath}.${i + 1}`;
      if (fs.existsSync(from)) {
        try {
          fs.renameSync(from, to);
        } catch {
          fs.copyFileSync(from, to);
          fs.rmSync(from, { force: true });
        }
      }
    }

    const firstArchive = `${filePath}.1`;
    if (copyTruncate) {
      fs.copyFileSync(filePath, firstArchive);
      // Truncate in-place so open stdout/stderr file descriptors stay valid across Windows/launchd/nohup.
      try {
        fs.truncateSync(filePath, 0);
      } catch {
        const fd = fs.openSync(filePath, 'r+');
        try {
          fs.ftruncateSync(fd, 0);
        } finally {
          fs.closeSync(fd);
        }
      }
    } else {
      fs.renameSync(filePath, firstArchive);
      fs.writeFileSync(filePath, '', { flag: 'a' });
    }
    return { file: filePath, rotated: true, sizeBefore: st.size, archivedTo: firstArchive };
  } catch (e) {
    return { file: filePath, rotated: false, sizeBefore: st.size, error: (e as Error).message };
  }
}

/** Rotate `server.log` and `server.err.log` (or custom list) inside `logsDir`. */
export function rotateLogsDir(
  logsDir = resolveNativeLogsDir(),
  opts: { files?: readonly string[]; maxBytes?: number; keep?: number; copyTruncate?: boolean } = {},
): RotateResult[] {
  const files = opts.files ?? DEFAULT_LOG_FILES;
  const results: RotateResult[] = [];
  if (!fs.existsSync(logsDir)) return results;
  for (const name of files) {
    results.push(rotateLogFile(path.join(logsDir, name), opts));
  }
  return results;
}

/** Rotate on boot and schedule periodic rotation (unref'd timer). Returns a stop function. */
export function startLogRotation(
  logsDir = resolveNativeLogsDir(),
  opts: { maxBytes?: number; keep?: number; intervalMs?: number; files?: readonly string[] } = {},
): { stop: () => void; rotateNow: () => RotateResult[] } {
  const rotateNow = () => {
    const res = rotateLogsDir(logsDir, opts);
    for (const r of res) {
      if (r.rotated) {
        console.log(`kriya-native: rotated log ${path.basename(r.file)} (${(r.sizeBefore / (1024 * 1024)).toFixed(1)} MB) -> ${path.basename(r.archivedTo!)}`);
      }
    }
    return res;
  };
  rotateNow();
  const timer = setInterval(rotateNow, opts.intervalMs ?? DEFAULT_INTERVAL_MS);
  timer.unref();
  return {
    stop: () => clearInterval(timer),
    rotateNow,
  };
}
