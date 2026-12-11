import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// Cross-OS single-instance PID lockfile (L10) and distinct non-restartable exit codes (L11).
// Uses atomic O_CREAT | O_EXCL ('wx') creation with stale-PID liveness recovery so two instances never corrupt
// state.json and launchd/systemd/Windows supervisors do not crash-loop on duplicate start or EADDRINUSE.

/** Exit code telling supervisors (launchd/systemd/Windows supervisor) to restart cleanly. */
export const EXIT_RESTART = 75;
/** Distinct non-zero exit code for configuration / already-running / EADDRINUSE conflicts (do NOT crash-loop). */
export const EXIT_ALREADY_RUNNING = 78;
export const EXIT_ADDR_IN_USE = 78;

export interface LockRecord {
  pid: number;
  nonce: string;
  startedAt: string;
}

export type LockResult =
  | { ok: true; lockFile: string; release: () => void }
  | { ok: false; lockFile: string; holderPid: number | null; reason: string };

/** True when a process with `pid` appears to exist on this machine. */
export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e: any) {
    // EPERM means the process exists but belongs to another user.
    return e?.code === 'EPERM';
  }
}

function parseLock(file: string): LockRecord | null {
  try {
    const raw = fs.readFileSync(file, 'utf8').trim();
    if (!raw) return null;
    if (/^\d+$/.test(raw)) return { pid: Number(raw), nonce: '', startedAt: '' };
    const parsed = JSON.parse(raw);
    if (typeof parsed?.pid === 'number' && Number.isInteger(parsed.pid) && parsed.pid > 0) {
      return {
        pid: parsed.pid,
        nonce: typeof parsed.nonce === 'string' ? parsed.nonce : '',
        startedAt: typeof parsed.startedAt === 'string' ? parsed.startedAt : '',
      };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Atomically acquire a single-instance PID lockfile via O_EXCL.
 * Automatically reclaims stale locks left behind by dead processes.
 */
export function acquireInstanceLock(
  lockFile: string,
  opts: { pid?: number; isAlive?: (pid: number) => boolean; staleEmptyMs?: number } = {},
): LockResult {
  const pid = opts.pid ?? process.pid;
  const alive = opts.isAlive ?? isPidAlive;
  const staleEmptyMs = opts.staleEmptyMs ?? 5_000;
  const nonce = crypto.randomBytes(8).toString('hex');
  const payload: LockRecord = { pid, nonce, startedAt: new Date().toISOString() };
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });

  const tryCreate = (): boolean => {
    const fd = fs.openSync(lockFile, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(payload) + '\n', 'utf8');
    } finally {
      fs.closeSync(fd);
    }
    return true;
  };

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      tryCreate();
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        try {
          const cur = parseLock(lockFile);
          if (cur && cur.pid === pid && (!cur.nonce || cur.nonce === nonce)) {
            fs.unlinkSync(lockFile);
          }
        } catch {
          /* already gone */
        }
      };
      return { ok: true, lockFile, release };
    } catch (e: any) {
      if (e?.code !== 'EEXIST') {
        return { ok: false, lockFile, holderPid: null, reason: `failed to create lockfile: ${e?.message ?? String(e)}` };
      }
      const existing = parseLock(lockFile);
      if (existing && existing.pid !== pid && alive(existing.pid)) {
        return {
          ok: false,
          lockFile,
          holderPid: existing.pid,
          reason: `another Kriya One instance is already running (pid ${existing.pid})`,
        };
      }
      // If the file is empty/corrupt, check if it was just created milliseconds ago by a racing starter.
      if (!existing) {
        try {
          const st = fs.statSync(lockFile);
          if (Date.now() - st.mtimeMs < staleEmptyMs) {
            return {
              ok: false,
              lockFile,
              holderPid: null,
              reason: 'another Kriya One instance is starting (lockfile busy)',
            };
          }
        } catch {
          /* disappeared; retry */
        }
      }
      // Stale lock: remove and retry atomic create once.
      try {
        fs.unlinkSync(lockFile);
      } catch {
        /* race: another process already removed or replaced it */
      }
    }
  }

  const holder = parseLock(lockFile);
  return {
    ok: false,
    lockFile,
    holderPid: holder?.pid ?? null,
    reason: holder ? `another Kriya One instance is already running (pid ${holder.pid})` : 'lockfile already held',
  };
}
