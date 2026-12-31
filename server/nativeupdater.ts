import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { paths } from './config.ts';
import { EXIT_RESTART } from './instancelock.ts';
import { isNative } from './runtime.ts';
import * as oneVersion from './oneversion.ts';
import * as updateBackup from './updatebackup.mjs';
import * as linuxUpdate from './linuxupdate.mjs';

// U2 · Atomic Native Self-Updater with SHA-256 verification and automatic boot-time rollback.
// Lifecycle:
//   1. checkUpdate()           — queries native release manifest (`latest.json`) for current platform/arch.
//   2. downloadAndVerify()     — streams release asset to staging, verifies SHA-256 against manifest (refuses mismatch).
//   3. stageAndApply()         — stages new app tree in `<instDir>/update-staging`, backs up current `appDir` to `.prev`,
//                                writes `<instDir>/update-pending.json`, performs atomic directory swap, and triggers
//                                exit code 75 restart (supervised by launchd / systemd / Windows supervisor).
//   4. confirmOrRollbackOnBoot() — on boot: if `update-pending.json` is pending and previous boot crashed before
//                                confirming `/healthz` (attempts >= maxAttempts or forced unhealthy), automatically swaps
//                                `.prev` back into `appDir` and marks `rolled_back`. Once `/healthz` is up, confirms
//                                healthy and cleans up staging.

export class UpdaterError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status = 400, code?: string) {
    super(message);
    this.status = status;
    if (code) this.code = code;
  }
}

export type PendingUpdateState = {
  fromVersion: string;
  toVersion: string;
  appDir: string;
  prevDir: string;
  stagedDir: string;
  appliedAt: string;
  attempts: number;
  maxAttempts: number;
  /** 'interrupted' (NAT-FV1 F4): the swap never finished (a crash between its renames, or before them); the previous
   * build was put back (by the launcher, or found still in place) and the update is abandoned, not rolled back. */
  status: 'pending' | 'confirmed' | 'rolled_back' | 'interrupted';
  confirmedAt?: string;
  interruptedAt?: string;
  rolledBackAt?: string;
  reason?: string;
};

export type UpdateCheckResult = {
  available: boolean;
  current: string;
  latest: string | null;
  platform: string;
  asset: oneVersion.NativeManifestAsset | null;
  notes: string | null;
  notesUrl: string | null;
  changes: string[];
  checkedAt: string;
  error: string | null;
};

export type DownloadResult = {
  filePath: string;
  sha256: string;
  bytes: number;
};

export type StageAndApplyResult = {
  ok: true;
  fromVersion: string;
  toVersion: string;
  appDir: string;
  prevDir: string;
  pendingFile: string;
  restartScheduled: boolean;
  exitCode: number;
};

export type BootConfirmResult = {
  action: 'none' | 'pending' | 'confirmed' | 'rolled_back' | 'interrupted';
  state: PendingUpdateState | null;
  restoredDir?: string;
  reason?: string;
};

/** NAT-FV1 Layer 4 fault injection: where stageAndApply stops as if the power went (tests only). */
export type UpdateFaultPoint = 'after-pending' | 'after-rename-1' | 'after-rename-2';
/** Thrown by an injected fault: a crash, so nothing after it runs (no catch puts anything back). */
export class SimulatedCrash extends Error {
  point: UpdateFaultPoint;
  constructor(point: UpdateFaultPoint) {
    super(`simulated crash at ${point}`);
    this.point = point;
  }
}

export const PENDING_FILE = 'update-pending.json';
export const STAGING_DIR = 'update-staging';
const DEFAULT_MAX_ATTEMPTS = 2;

let lastCheck: UpdateCheckResult | null = null;
let inFlight = false;

/** Instance directory for the native runtime (parent of agentRoot, e.g. ~/Kriya/<name>). */
export function resolveInstanceDir(env: NodeJS.ProcessEnv = process.env): string {
  const agentRoot = env.KRIYA_AGENT_ROOT || env.UPA_HOME || paths.home;
  return path.dirname(path.resolve(agentRoot));
}

/** Pending state file path (`<instDir>/update-pending.json`). */
export function pendingStateFile(instDir = resolveInstanceDir()): string {
  return path.join(instDir, PENDING_FILE);
}

/** Read `<instDir>/update-pending.json` or return null if absent/invalid. */
export function readPendingState(instDir = resolveInstanceDir()): PendingUpdateState | null {
  try {
    const raw = JSON.parse(fs.readFileSync(pendingStateFile(instDir), 'utf8'));
    if (!raw || typeof raw !== 'object' || typeof raw.toVersion !== 'string') return null;
    return raw as PendingUpdateState;
  } catch {
    return null;
  }
}

function writePendingState(instDir: string, state: PendingUpdateState): string {
  const target = pendingStateFile(instDir);
  fs.mkdirSync(instDir, { recursive: true });
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, target);
  return target;
}

/** Stream-compute SHA-256 of a file on disk. */
export async function computeFileSha256(filePath: string): Promise<{ sha256: string; bytes: number }> {
  const hash = crypto.createHash('sha256');
  let bytes = 0;
  await new Promise<void>((resolve, reject) => {
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk: string | Buffer) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buf.length;
      hash.update(buf);
    });
    stream.on('error', reject);
    stream.on('end', resolve);
  });
  return { sha256: hash.digest('hex').toLowerCase(), bytes };
}

/** Verify a downloaded file matches the manifest's expected 64-char SHA-256 hex digest (timing-safe). */
export async function verifySha256(filePath: string, expectedSha256: string): Promise<{ ok: boolean; actual: string; expected: string; bytes: number }> {
  const expected = String(expectedSha256 || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(expected)) {
    throw new UpdaterError('manifest SHA-256 digest is missing or malformed', 400, 'invalid_digest');
  }
  const { sha256: actual, bytes } = await computeFileSha256(filePath);
  const a = Buffer.from(actual, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  const ok = a.length === b.length && crypto.timingSafeEqual(a, b);
  return { ok, actual, expected, bytes };
}

/** Step 1: Check the native release manifest channel for updates. */
export async function checkUpdate(opts: {
  manifestUrl?: string;
  currentVersion?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
} = {}): Promise<UpdateCheckResult> {
  const env = opts.env ?? process.env;
  const current = opts.currentVersion ?? oneVersion.version(env);
  const platformKey = oneVersion.nativePlatformKey(opts.platform ?? process.platform, opts.arch ?? process.arch);
  const checkedAt = new Date().toISOString();
  try {
    const m = await oneVersion.fetchNativeManifest({
      url: opts.manifestUrl,
      platform: opts.platform,
      arch: opts.arch,
      env,
      fetchImpl: opts.fetchImpl,
    });
    const available = !!m.version && oneVersion.newer(m.version, current);
    lastCheck = {
      available,
      current,
      latest: m.version,
      platform: m.platform,
      asset: m.asset,
      notes: m.notes,
      notesUrl: m.notesUrl,
      changes: m.changes,
      checkedAt,
      error: null,
    };
    return lastCheck;
  } catch (e) {
    lastCheck = {
      available: false,
      current,
      latest: null,
      platform: platformKey,
      asset: null,
      notes: null,
      notesUrl: null,
      changes: [],
      checkedAt,
      error: (e as Error).message,
    };
    return lastCheck;
  }
}

/**
 * Step 2: Stream an update asset to disk and verify its SHA-256 against the manifest.
 * Refuses any digest or size mismatch and deletes the partial file before throwing.
 */
export async function downloadAndVerify(
  asset: oneVersion.NativeManifestAsset,
  destDir: string,
  opts: { fetchImpl?: typeof fetch; maxBytes?: number } = {},
): Promise<DownloadResult> {
  if (!asset?.url || !/^(https?:\/\/|file:\/\/)/i.test(asset.url)) {
    throw new UpdaterError('update asset URL must be http(s):// or file://', 400, 'invalid_url');
  }
  const expectedSha = String(asset.sha256 || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(expectedSha)) {
    throw new UpdaterError('update asset is missing a valid SHA-256 digest', 400, 'invalid_digest');
  }
  const maxBytes = opts.maxBytes ?? 1024 * 1024 * 1024; // 1 GiB safety ceiling
  if (asset.size > maxBytes) {
    throw new UpdaterError(`update asset exceeds maximum size (${asset.size} > ${maxBytes})`, 413, 'too_large');
  }

  fs.mkdirSync(destDir, { recursive: true, mode: 0o700 });
  const rawName = asset.filename || path.basename(new URL(asset.url).pathname) || 'kriya-update.tar.gz';
  const safeName = path.basename(rawName).replace(/[^a-zA-Z0-9._-]/g, '_') || 'kriya-update.tar.gz';
  const finalPath = path.join(destDir, safeName);
  const partPath = `${finalPath}.${process.pid}.part`;

  try {
    if (asset.url.startsWith('file://')) {
      const src = fileURLToPath(asset.url);
      await pipeline(fs.createReadStream(src), fs.createWriteStream(partPath, { mode: 0o600 }));
    } else {
      const doFetch = opts.fetchImpl ?? fetch;
      await oneVersion.downloadToFileWithMirror(asset.url, partPath, {
        fetchImpl: doFetch,
        timeoutMs: 10 * 60_000,
        extraAllowedUrl: asset.url,
        maxBytes,
      });
    }

    const v = await verifySha256(partPath, expectedSha);
    if (!v.ok) {
      throw new UpdaterError(
        `SHA-256 mismatch for ${safeName}: expected ${v.expected}, got ${v.actual} (update refused)`,
        422,
        'sha256_mismatch',
      );
    }
    if (asset.size > 0 && v.bytes !== asset.size) {
      throw new UpdaterError(
        `size mismatch for ${safeName}: expected ${asset.size} bytes, got ${v.bytes} bytes (update refused)`,
        422,
        'size_mismatch',
      );
    }
    fs.renameSync(partPath, finalPath);
    return { filePath: finalPath, sha256: v.actual, bytes: v.bytes };
  } catch (e) {
    fs.rmSync(partPath, { force: true });
    throw e;
  }
}

/** Locate the unpacked Kriya app root (contains package.json and server/main.ts) inside an extracted directory. */
function findUnpackedAppRoot(dir: string): string | null {
  const isApp = (d: string) => fs.existsSync(path.join(d, 'package.json')) && fs.existsSync(path.join(d, 'server', 'main.ts'));
  if (isApp(dir)) return dir;
  // Support single top-level wrapper folder (e.g. kriya-one-0.5.0/ or Kriya One.app/Contents/Resources/kriya; before
  // the desktop shell, the Kriya app sat in Contents/Resources/app, which is now the shell's own folder)
  for (const sub of ['kriya', 'app']) {
    const macApp = path.join(dir, 'Kriya One.app', 'Contents', 'Resources', sub);
    if (isApp(macApp)) return macApp;
  }
  try {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const sub = path.join(dir, ent.name);
      if (isApp(sub)) return sub;
      for (const res of ['kriya', 'app']) {
        const subMac = path.join(sub, 'Contents', 'Resources', res);
        if (isApp(subMac)) return subMac;
      }
    }
  } catch {}
  return null;
}

/** Extract a downloaded .tar.gz or .tgz archive into destDir, guarding against path traversal. */
function extractArchive(archivePath: string, destDir: string): void {
  fs.mkdirSync(destDir, { recursive: true, mode: 0o700 });
  if (/\.(tar\.gz|tgz)$/i.test(archivePath)) {
    // Inspect entries first to prevent tar-slip path traversal.
    const listing = execFileSync('tar', ['-tzf', archivePath], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, windowsHide: true });
    for (const entry of listing.split(/\r?\n/).filter(Boolean)) {
      const norm = entry.replace(/\\/g, '/');
      if (norm.startsWith('/') || norm.split('/').includes('..')) {
        throw new UpdaterError(`refused archive containing unsafe path "${entry}"`, 422, 'unsafe_archive');
      }
    }
    execFileSync('tar', ['-xzf', archivePath, '-C', destDir], { stdio: 'ignore', windowsHide: true });
    return;
  }
  throw new UpdaterError(`unsupported archive format: ${path.basename(archivePath)}`, 400, 'unsupported_format');
}

function moveDirAtomicOrCopy(src: string, dest: string): void {
  try {
    fs.renameSync(src, dest);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
    fs.cpSync(src, dest, { recursive: true, verbatimSymlinks: true });
    fs.rmSync(src, { recursive: true, force: true });
  }
}

/** True when `dir` is a git source checkout (never write release markers on a checkout). */
function isSourceCheckout(dir: string): boolean {
  try {
    fs.lstatSync(path.join(dir, '.git'));
    return true;
  } catch {
    return false;
  }
}

/**
 * Step 3: Stage a verified update into `<instDir>/update-staging`, back up `appDir` to `<appDir>.prev`,
 * write `update-pending.json`, perform an atomic directory swap, and trigger exit code 75 restart.
 */
export function stageAndApply(opts: {
  instDir: string;
  appDir: string;
  fromVersion: string;
  toVersion: string;
  /** Either an already-unpacked directory containing package.json + server/main.ts, or a verified .tar.gz archive. */
  sourcePath: string;
  /** Verified 64-char hex SHA-256 of the downloaded release archive (written to .release-sha256 before swap). */
  releaseSha256?: string;
  maxAttempts?: number;
  /** Restart callback invoked after the atomic swap (default: exits with code 75 if not overridden). */
  onRestart?: (exitCode: number) => void;
  /** Preserve existing node_modules if the staged update omits them (lean delta/test bundles). */
  preserveNodeModules?: boolean;
  /**
   * Fault injection (tests): called at each point of the swap; it may throw SimulatedCrash. The env
   * KRIYA_UPDATE_FAULT=<point> instead kills this process there with SIGKILL (a real crash, Layer 4 drill).
   */
  fault?: (point: UpdateFaultPoint) => void;
}): StageAndApplyResult {
  const fault = (point: UpdateFaultPoint) => {
    opts.fault?.(point);
    if (process.env.KRIYA_UPDATE_FAULT === point) process.kill(process.pid, 'SIGKILL');
  };
  const instDir = path.resolve(opts.instDir);
  const appDir = path.resolve(opts.appDir);
  const prevDir = `${appDir}.prev`;
  const stagingRoot = path.join(instDir, STAGING_DIR);
  const stageSlot = path.join(stagingRoot, `v-${opts.toVersion.replace(/[^a-zA-Z0-9._-]/g, '_')}-${Date.now()}`);

  if (!fs.existsSync(appDir) || !fs.statSync(appDir).isDirectory()) {
    throw new UpdaterError(`current app directory does not exist: ${appDir}`, 500, 'missing_app_dir');
  }

  fs.mkdirSync(stagingRoot, { recursive: true, mode: 0o700 });
  const srcStat = fs.statSync(opts.sourcePath);
  if (srcStat.isDirectory()) {
    fs.cpSync(opts.sourcePath, stageSlot, { recursive: true, verbatimSymlinks: true });
  } else {
    extractArchive(opts.sourcePath, stageSlot);
  }

  const candidateRoot = findUnpackedAppRoot(stageSlot);
  if (!candidateRoot) {
    fs.rmSync(stageSlot, { recursive: true, force: true });
    throw new UpdaterError('staged update does not contain a valid Kriya One app tree (missing package.json or server/main.ts)', 422, 'invalid_bundle');
  }

  // Optional node_modules carry-over when an update bundle omits node_modules.
  const oldNm = path.join(appDir, 'node_modules');
  const newNm = path.join(candidateRoot, 'node_modules');
  if (opts.preserveNodeModules && fs.existsSync(oldNm) && !fs.existsSync(newNm)) {
    fs.cpSync(oldNm, newNm, { recursive: true, verbatimSymlinks: true });
  }

  // MACF3: write .release-sha256 into the new release folder before the swap when a verified archive hash is known
  // and neither the target nor the staged folder is a git source checkout.
  const verifiedSha = typeof opts.releaseSha256 === 'string' ? opts.releaseSha256.trim().toLowerCase() : '';
  if (/^[a-f0-9]{64}$/.test(verifiedSha) && !isSourceCheckout(candidateRoot) && !isSourceCheckout(appDir)) {
    fs.writeFileSync(path.join(candidateRoot, '.release-sha256'), `${verifiedSha}\n`, { mode: 0o644 });
  }

  // Clean up any stale .prev backup before swapping.
  fs.rmSync(prevDir, { recursive: true, force: true });

  const pending: PendingUpdateState = {
    fromVersion: opts.fromVersion,
    toVersion: opts.toVersion,
    appDir,
    prevDir,
    stagedDir: stageSlot,
    appliedAt: new Date().toISOString(),
    attempts: 0,
    maxAttempts: opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
    status: 'pending',
  };
  const pendingFile = writePendingState(instDir, pending);
  fault('after-pending');

  // Atomic swap: appDir -> prevDir, candidateRoot -> appDir. A crash between the two renames leaves no appDir: the
  // launcher (kriya-native.sh / .ps1 restore_interrupted_update) and recoverInterruptedSwap put .prev back (F4).
  let movedCurrent = false;
  try {
    moveDirAtomicOrCopy(appDir, prevDir);
    movedCurrent = true;
    fault('after-rename-1');
    moveDirAtomicOrCopy(candidateRoot, appDir);
  } catch (e) {
    if (e instanceof SimulatedCrash) throw e; // a crash runs no clean-up

    // Immediate rollback if the swap itself failed mid-way.
    if (movedCurrent && fs.existsSync(prevDir) && !fs.existsSync(appDir)) {
      try {
        moveDirAtomicOrCopy(prevDir, appDir);
      } catch {}
    }
    writePendingState(instDir, {
      ...pending,
      status: 'rolled_back',
      rolledBackAt: new Date().toISOString(),
      reason: `swap failed: ${(e as Error).message}`,
    });
    throw new UpdaterError(`atomic update swap failed (restored previous version): ${(e as Error).message}`, 500, 'swap_failed');
  }

  fault('after-rename-2');
  // Clean up empty staging shell if candidateRoot was moved out.
  try {
    fs.rmSync(stageSlot, { recursive: true, force: true });
  } catch {}

  let restartScheduled = false;
  if (opts.onRestart) {
    restartScheduled = true;
    opts.onRestart(EXIT_RESTART);
  }

  return {
    ok: true,
    fromVersion: opts.fromVersion,
    toVersion: opts.toVersion,
    appDir,
    prevDir,
    pendingFile,
    restartScheduled,
    exitCode: EXIT_RESTART,
  };
}

/** Swap `<appDir>.prev` back into `<appDir>` and record the rollback in `update-pending.json`. */
export function rollbackUpdate(instDir = resolveInstanceDir(), reason = 'automatic rollback on failed boot'): BootConfirmResult {
  const pending = readPendingState(instDir);
  if (!pending) return { action: 'none', state: null };
  if (!fs.existsSync(pending.prevDir)) {
    const updated: PendingUpdateState = {
      ...pending,
      status: 'rolled_back',
      rolledBackAt: new Date().toISOString(),
      reason: `${reason} (backup ${pending.prevDir} missing)`,
    };
    writePendingState(instDir, updated);
    return { action: 'rolled_back', state: updated, reason: updated.reason };
  }

  const failedDir = `${pending.appDir}.failed-${Date.now()}`;
  if (fs.existsSync(pending.appDir)) {
    moveDirAtomicOrCopy(pending.appDir, failedDir);
  }
  moveDirAtomicOrCopy(pending.prevDir, pending.appDir);

  const updated: PendingUpdateState = {
    ...pending,
    status: 'rolled_back',
    rolledBackAt: new Date().toISOString(),
    reason,
  };
  writePendingState(instDir, updated);
  return { action: 'rolled_back', state: updated, restoredDir: pending.appDir, reason };
}

/**
 * Step 4: Boot-time confirmation / automatic rollback guard (`confirmOrRollbackOnBoot`).
 * - Called during startup (`phase: 'boot'`): increments boot attempt counter. If attempts exceed `maxAttempts`
 *   (a bad build crashed before confirming `/healthz`), automatically swaps `.prev` back and returns `rolled_back`.
 * - Called once `/healthz` is listening (`phase: 'healthy'`): optionally runs `healthProbe()` and marks the
 *   pending update `confirmed` (cleaning up `update-staging`). If `healthProbe()` returns false or throws,
 *   immediately triggers automatic rollback to `.prev`.
 */
export async function confirmOrRollbackOnBoot(opts: {
  instDir?: string;
  phase?: 'boot' | 'healthy';
  healthProbe?: () => boolean | Promise<boolean>;
} = {}): Promise<BootConfirmResult> {
  const instDir = opts.instDir ?? resolveInstanceDir();
  const phase = opts.phase ?? 'healthy';
  const pending = readPendingState(instDir);
  if (!pending || pending.status !== 'pending') {
    return { action: 'none', state: pending };
  }

  if (phase === 'boot') {
    // F4: a swap that never finished is put right before anything is counted.
    const recovered = recoverInterruptedSwap(instDir);
    if (recovered.action === 'interrupted') return recovered;
    const nextAttempts = (pending.attempts ?? 0) + 1;
    const maxAttempts = pending.maxAttempts || DEFAULT_MAX_ATTEMPTS;
    if (nextAttempts > maxAttempts) {
      return rollbackUpdate(
        instDir,
        `update ${pending.toVersion} failed to become healthy after ${pending.attempts} boot attempt(s); rolled back to ${pending.fromVersion}`,
      );
    }
    const updated: PendingUpdateState = { ...pending, attempts: nextAttempts };
    writePendingState(instDir, updated);
    return { action: 'pending', state: updated };
  }

  // phase === 'healthy'
  if (opts.healthProbe) {
    let ok = false;
    try {
      ok = await opts.healthProbe();
    } catch {
      ok = false;
    }
    if (!ok) {
      return rollbackUpdate(instDir, `update ${pending.toVersion} failed /healthz check; rolled back to ${pending.fromVersion}`);
    }
  }

  const confirmed: PendingUpdateState = {
    ...pending,
    status: 'confirmed',
    confirmedAt: new Date().toISOString(),
  };
  writePendingState(instDir, confirmed);
  try {
    fs.rmSync(path.join(instDir, STAGING_DIR), { recursive: true, force: true });
  } catch {}
  return { action: 'confirmed', state: confirmed };
}

/** Is `dir` a Kriya One app tree (it has server/main.ts)? */
const isAppTree = (dir: string) => fs.existsSync(path.join(dir, 'server', 'main.ts'));

/**
 * NAT-FV1 F4 (specs/nativeUpdater.qnt AlwaysBootable): a pending update whose swap never finished.
 * - appDir has no app (a crash between the two renames) but `.prev` has one: `.prev` goes back to appDir.
 * - `.prev` is gone while the update is pending (the crash came before the first rename, or the launcher already put
 *   it back): appDir holds the previous build.
 * Either way the update is marked 'interrupted' (abandoned: never counted as a failed boot of the new build, so a good
 * build is never reported rolled back). kriya-native.sh / kriya-native.ps1 do the first part before starting Node,
 * since without appDir there is no server/main.ts to run this.
 */
export function recoverInterruptedSwap(instDir = resolveInstanceDir()): BootConfirmResult {
  const pending = readPendingState(instDir);
  if (!pending || pending.status !== 'pending') return { action: 'none', state: pending };
  const appOk = isAppTree(pending.appDir);
  const prevOk = isAppTree(pending.prevDir);
  if (appOk && fs.existsSync(pending.prevDir)) return { action: 'none', state: pending }; // the swap finished
  let restoredDir: string | undefined;
  let reason: string;
  if (!appOk && prevOk) {
    if (fs.existsSync(pending.appDir)) moveDirAtomicOrCopy(pending.appDir, `${pending.appDir}.failed-${Date.now()}`);
    moveDirAtomicOrCopy(pending.prevDir, pending.appDir);
    restoredDir = pending.appDir;
    reason = `update ${pending.toVersion} was interrupted mid-swap; ${pending.fromVersion} restored from ${pending.prevDir}`;
  } else if (appOk) {
    reason = `update ${pending.toVersion} was interrupted before its swap finished; ${pending.fromVersion} kept`;
  } else {
    return { action: 'none', state: pending, reason: 'no app tree in appDir nor in its .prev backup' };
  }
  const updated: PendingUpdateState = { ...pending, status: 'interrupted', interruptedAt: new Date().toISOString(), reason };
  writePendingState(instDir, updated);
  return { action: 'interrupted', state: updated, ...(restoredDir ? { restoredDir } : {}), reason };
}

/**
 * NAT-FV1 F6 (specs/nativeUpdater.qnt NeverRollBackGoodBuild): the single-instance lock first, then the boot attempt.
 * A duplicate launch (the lock is held) returns before anything is counted, so launching Kriya twice can never use up a
 * good update's attempts and roll it back. server/main.ts boots through this.
 */
export async function bootAfterLock<L extends { ok: boolean }>(opts: {
  acquireLock: () => L | null;
  native: boolean;
  instDir?: string;
}): Promise<{ lock: L | null; locked: boolean; update: BootConfirmResult | null }> {
  const lock = opts.acquireLock();
  if (lock && !lock.ok) return { lock, locked: false, update: null };
  const update = opts.native ? await confirmOrRollbackOnBoot({ instDir: opts.instDir, phase: 'boot' }) : null;
  return { lock, locked: true, update };
}

/** The soak window before a pending update is confirmed: KRIYA_UPDATE_SOAK_MS (ms), else 60 s. */
export function soakMs(env: NodeJS.ProcessEnv = process.env): number {
  const v = Number(env.KRIYA_UPDATE_SOAK_MS);
  return env.KRIYA_UPDATE_SOAK_MS !== undefined && env.KRIYA_UPDATE_SOAK_MS !== '' && Number.isFinite(v) && v >= 0 ? v : 60_000;
}

/**
 * NAT-FV1 F5 (specs/nativeUpdater.qnt NeverKeepBadBuild): "healthy" is not "listen() fired". The new build must answer
 * its own /healthz (`probe`) at once, stay up for the soak window and answer it again; only then is the update
 * confirmed. A failed probe rolls back at once (the caller restarts onto the restored build); a crash during the soak
 * confirms nothing, so the next boots count it and roll back after maxAttempts.
 */
export async function confirmAfterSoak(opts: {
  instDir?: string;
  probe: () => boolean | Promise<boolean>;
  soakMs?: number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<BootConfirmResult> {
  const instDir = opts.instDir ?? resolveInstanceDir();
  const pending = readPendingState(instDir);
  if (!pending || pending.status !== 'pending') return { action: 'none', state: pending };
  const ok = async () => {
    try {
      return (await opts.probe()) === true;
    } catch {
      return false;
    }
  };
  if (!(await ok())) return rollbackUpdate(instDir, `update ${pending.toVersion} failed its /healthz self-check; rolled back to ${pending.fromVersion}`);
  const wait = opts.soakMs ?? soakMs();
  await (opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(wait);
  return confirmOrRollbackOnBoot({ instDir, phase: 'healthy', healthProbe: ok });
}

// ---------------------------------------------------------------- NAT-UPDBACKUP1: "Roll back to <previous version>"
// Every installer takes a light backup (server/updatebackup.mjs) before an update and keeps the app it replaced:
// install.sh (Linux, or a Mac without the desktop app) the old ~/Kriya/app/<version>; install-app.sh (the Mac app)
// ~/Applications/.Kriya One.app.previous; install-app.ps1 (Windows) {app}.previous; the in-place updater below <app>.prev.
// Rolling back = that app AND that backup together, by the installer that made them.

export type RollbackHow = 'install.sh' | 'install-app.sh' | 'install-app.ps1' | 'in-place';
export type PreviousVersion = { version: string; id: string; at: string; how: RollbackHow; app: string };

/** How this copy of Kriya was installed, from where its app is (the installer that can roll it back). */
export function rollbackHow(appRoot: string, instDir: string, platform: NodeJS.Platform = process.platform): RollbackHow | null {
  const real = (p: string) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return path.resolve(p);
    }
  };
  const app = real(appRoot);
  const appsDir = real(path.join(path.dirname(instDir), 'app'));
  if (path.dirname(app) === appsDir && fs.existsSync(path.join(app, 'deploy', 'one', 'install.sh'))) return 'install.sh';
  if (platform === 'darwin' && /\.app\/Contents\/Resources\/kriya$/.test(app) && fs.existsSync(path.join(app, 'deploy', 'one', 'install-app.sh'))) return 'install-app.sh';
  if (platform === 'win32' && fs.existsSync(path.join(path.dirname(app), 'runtime')) && fs.existsSync(path.join(app, 'deploy', 'one', 'install-app.ps1'))) return 'install-app.ps1';
  return null;
}

/** The version "Roll back" goes to: the newest light backup whose app is still on this computer. */
export function previousVersion(instDir = resolveInstanceDir(), appRoot = paths.appRoot, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): PreviousVersion | null {
  if (!isNative(env)) return null;
  const b = updateBackup.latestBackup(instDir);
  if (!b || !b.fromApp || !b.fromVersion || b.fromVersion === 'unknown') return null;
  const pending = readPendingState(instDir);
  if (pending && path.resolve(pending.prevDir) === path.resolve(b.fromApp) && fs.existsSync(pending.prevDir)) {
    return { version: b.fromVersion, id: b.id, at: b.createdAt, how: 'in-place', app: b.fromApp };
  }
  const how = rollbackHow(appRoot, instDir, platform);
  if (!how || !fs.existsSync(b.fromApp)) return null;
  if (how === 'install.sh' && path.resolve(fs.realpathSync(b.fromApp)) === path.resolve(fs.realpathSync(appRoot))) return null;
  return { version: b.fromVersion, id: b.id, at: b.createdAt, how, app: b.fromApp };
}

/** The installer's rollback command (it runs on its own: it stops this server, puts the app and data back, starts it). */
export function rollbackCommand(prev: PreviousVersion, instDir: string, appRoot: string, env: NodeJS.ProcessEnv = process.env): { cmd: string; args: string[] } {
  const name = path.basename(instDir);
  const kdir = path.dirname(instDir);
  const script = (f: string) => path.join(appRoot, 'deploy', 'one', f);
  if (prev.how === 'install.sh') return { cmd: 'sh', args: [script('install.sh'), '--rollback', '--name', name, '--data', kdir, '--no-open'] };
  if (prev.how === 'install-app.sh') return { cmd: '/bin/sh', args: [script('install-app.sh'), '--rollback', '--name', name, '--data', kdir, '--from-app'] };
  if (prev.how === 'install-app.ps1') {
    const ps = path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    return { cmd: ps, args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', script('install-app.ps1'), '-Rollback', '-Name', name, '-FromApp'] };
  }
  throw new UpdaterError('an in-place update is rolled back by the server itself', 500, 'in_place');
}

/**
 * Start the rollback so it outlives this server: under systemd (a stop ends the unit's whole cgroup) in a transient
 * unit of its own (systemd-run --user), otherwise in a session of its own. Its output goes to <instance>/logs/rollback.log.
 */
export function launchRollback(c: { cmd: string; args: string[] }, instDir: string, env: NodeJS.ProcessEnv = process.env): { log: string; unit?: string } {
  const logs = path.join(instDir, 'logs');
  fs.mkdirSync(logs, { recursive: true });
  const log = path.join(logs, 'rollback.log');
  // NAT-LINUXUPD1: inside LXD the variables that reach the user's service manager can be missing.
  const bus: Record<string, string> = process.platform === 'linux' ? linuxUpdate.busEnv(env) : {};
  const childEnv: NodeJS.ProcessEnv = { ...env, ...bus, KRIYA_NODE_BIN: env.KRIYA_NODE_BIN || process.execPath };
  delete childEnv.INVOCATION_ID;
  // The older version starts with this PATH and puts its own commands last: this version's would come before them.
  if (process.platform !== 'win32' && env.PATH) childEnv.PATH = env.PATH.split(':').filter((d) => d !== path.join(paths.appRoot, 'bin', 'kriya-cli')).join(':');
  if (process.platform === 'linux' && env.INVOCATION_ID) {
    const unit = `kriya-rollback-${path.basename(instDir).replace(/[^A-Za-z0-9_-]/g, '_')}-${Date.now()}`;
    const keep = ['PATH', 'HOME', 'KRIYA_NODE_BIN', 'KRIYA_DIR', 'XDG_RUNTIME_DIR', 'LANG'].filter((k) => childEnv[k]).map((k) => `--setenv=${k}=${childEnv[k]}`);
    const quoted = [c.cmd, ...c.args].map((a) => `'${a.replace(/'/g, `'\\''`)}'`).join(' ');
    const child = spawn('systemd-run', ['--user', '--collect', '--quiet', `--unit=${unit}`, ...keep, 'sh', '-c', `exec ${quoted} >>'${log.replace(/'/g, `'\\''`)}' 2>&1`], { stdio: 'ignore', detached: true, env: childEnv });
    child.unref();
    return { log, unit };
  }
  const fd = fs.openSync(log, 'a');
  const child = spawn(c.cmd, c.args, { stdio: ['ignore', fd, fd], detached: true, env: childEnv, windowsHide: true });
  child.unref();
  fs.closeSync(fd);
  return { log };
}

/** The one-liner that updates an install.sh install (0.5.7: Settings said ".deb or AppImage" there too). */
export function installShCommand(instance: string): string {
  return `curl -fsSL https://getkriya.in/install.sh | sh${instance && instance !== 'assistant' ? ` -s -- --name ${instance}` : ''}`;
}

/** NAT-LINUXUPD1: can this install.sh install update itself with one click (looked up at most once a minute: it asks systemd)? */
type OneClick = { ok: boolean; how?: 'systemd' | 'detached'; code?: string; reason?: string };
let oneClickSeen: { at: number; key: string; r: OneClick } | null = null;
export function oneClick(instDir = resolveInstanceDir(), appRoot = paths.appRoot, env: NodeJS.ProcessEnv = process.env, fresh = false): OneClick {
  if (!isNative(env)) return { ok: false, code: 'source', reason: 'This Kriya runs from a source checkout.' };
  const key = `${instDir}\n${appRoot}`;
  if (fresh || !oneClickSeen || oneClickSeen.key !== key || Date.now() - oneClickSeen.at > 60_000) oneClickSeen = { at: Date.now(), key, r: linuxUpdate.canUpdate({ appRoot, instDir, env }) as OneClick };
  return oneClickSeen.r;
}
/** The server's start: an update that was cut off with everything else (a power cut) is finished, undone or reported. */
export function resumeLinuxUpdate(instDir = resolveInstanceDir(), env: NodeJS.ProcessEnv = process.env): void {
  if (process.platform !== 'linux' || !isNative(env) || linuxUpdate.readJob(instDir)?.state !== 'running') return;
  setTimeout(() => {
    try {
      const j = linuxUpdate.reconcile({ inst: instDir, current: oneVersion.version(env), env });
      if (j) console.log(`kriya-native: update ${j.from} -> ${j.to}: ${j.state}${j.reason ? ` (${j.reason})` : ''}`);
    } catch (e) {
      console.error(`kriya-native: the cut-off update could not be looked after: ${(e as Error).message}`);
    }
  }, 20_000).unref();
}

/** Why a Linux copy doesn't update in place, and what does update it: install.sh again, or its package. */
export function packageUpdateMessage(installer: RollbackHow | null, instance: string): string {
  return installer === 'install.sh'
    ? `this Kriya One was installed with the one-line installer: run it again to update (a light backup of your data is taken first): ${installShCommand(instance)}`
    : 'on Linux, Kriya One updates with its package (.deb or AppImage): get the new version from the download page';
}

/** Snapshot of updater state for Settings → System. */
export function status(instDir = resolveInstanceDir(), env: NodeJS.ProcessEnv = process.env, appRoot = paths.appRoot) {
  let previous: PreviousVersion | null = null;
  try {
    previous = previousVersion(instDir, appRoot, env);
  } catch {}
  let installer: RollbackHow | null = null;
  try {
    installer = rollbackHow(appRoot, instDir);
  } catch {}
  let click: OneClick | null = null;
  let job: ReturnType<typeof linuxUpdate.readJob> = null;
  if (process.platform === 'linux' && installer === 'install.sh') {
    try {
      click = oneClick(instDir, appRoot, env);
      job = linuxUpdate.reconcile({ inst: instDir, current: oneVersion.version(env), env });
    } catch {}
  }
  return {
    // NAT-LINUXUPD1: "Update now" on Linux (ok, or why not), and the update running now or the last one's result.
    oneClick: click,
    job: job && { id: job.id, from: job.from, to: job.to, state: job.state, phase: job.phase, text: job.text, done: job.done, total: job.total, startedAt: job.startedAt, endedAt: job.endedAt, reason: job.reason, log: job.log },
    previous,
    // How this copy was installed (install.sh, install-app.sh, install-app.ps1; null: a package or a checkout), and
    // its instance name: Settings → Updates says how to update it.
    installer,
    instance: path.basename(instDir),
    supported: isNative(env) && oneVersion.selfUpdateSupported(),
    current: oneVersion.version(env),
    platform: oneVersion.nativePlatformKey(),
    manifestUrl: oneVersion.nativeManifestUrl(env),
    inFlight,
    lastCheck,
    pending: readPendingState(instDir),
  };
}

type RouteCtx = {
  json: (res: http.ServerResponse, status: number, body: unknown) => void;
  readJson: (req: http.IncomingMessage, limit?: number) => Promise<any>;
  restartSelf: (why: string) => void;
};

/** /api/one/update/* routes (authenticated + panel-token guarded via server/one.ts). */
export async function route(req: http.IncomingMessage, res: http.ServerResponse, p: string, method: string, ctx: RouteCtx): Promise<boolean> {
  if (!p.startsWith('/api/one/update')) return false;
  if (p === '/api/one/update/status' && method === 'GET') {
    return ctx.json(res, 200, status()), true;
  }
  if (!isNative()) {
    throw new UpdaterError('self-updater is only available in Kriya Native mode', 409, 'native_only');
  }
  // NAT-LINUXUPD1: an install.sh install on Linux: the installer does it, in a process that outlives this server's
  // restart. Only the newest release of the channel, never an address or a version from the request.
  if (process.platform === 'linux' && p === '/api/one/update/apply' && method === 'POST') {
    const instDir = resolveInstanceDir();
    const can = oneClick(instDir, paths.appRoot, process.env, true);
    if (can.ok) {
      if (inFlight || linuxUpdate.readJob(instDir)?.state === 'running') throw new UpdaterError('an update is already in progress', 409, 'in_flight');
      inFlight = true;
      try {
        const chk = await checkUpdate();
        if (chk.error) throw new UpdaterError(`update check failed: ${chk.error}`, 502, 'check_failed');
        if (!chk.available || !chk.latest) return ctx.json(res, 200, { ok: true, upToDate: true, current: chk.current, latest: chk.latest }), true;
        if (!chk.asset) throw new UpdaterError(`no native release asset found for platform ${chk.platform}`, 404, 'no_asset');
        let job;
        try {
          job = linuxUpdate.startUpdate({ inst: instDir, appRoot: paths.appRoot, from: chk.current, to: chk.latest, how: can.how! });
        } catch (e) {
          if ((e as { code?: string }).code === 'in_flight') throw new UpdaterError('an update is already in progress', 409, 'in_flight');
          throw new UpdaterError((e as Error).message, 500, 'start_failed');
        }
        return ctx.json(res, 202, { ok: true, started: true, id: job.id, from: job.from, to: job.to }), true;
      } finally {
        inFlight = false;
      }
    }
    if (can.code !== 'package') throw new UpdaterError(`${can.reason} Update it from a terminal on that computer: ${installShCommand(path.basename(instDir))}`, 409, can.code);
  }
  // NAT-LNX3 F3: on Linux the package updates Kriya (a new .deb or AppImage); nothing is swapped in place.
  if (!oneVersion.selfUpdateSupported() && (p === '/api/one/update/apply' || p === '/api/one/update/rollback')) {
    let installer: RollbackHow | null = null;
    try {
      installer = rollbackHow(paths.appRoot, resolveInstanceDir());
    } catch {}
    throw new UpdaterError(packageUpdateMessage(installer, path.basename(resolveInstanceDir())), 409, 'linux_package');
  }
  // NAT-UPDBACKUP1: Settings → Updates → "Roll back to <previous version>" (every native install, Linux too).
  if (p === '/api/one/update/rollback-previous' && method === 'POST') {
    const instDir = resolveInstanceDir();
    const prev = previousVersion(instDir);
    if (!prev) throw new UpdaterError('no previous version to roll back to: it is kept after an update from 0.5.7 on, with a light backup of your data', 404, 'no_previous');
    if (inFlight || linuxUpdate.readJob(instDir)?.state === 'running') throw new UpdaterError('an update is in progress', 409, 'in_flight');
    if (prev.how === 'in-place') {
      const rb = rollbackUpdate(instDir, `rollback to ${prev.version} requested from Settings`);
      const restored = updateBackup.restoreBackup({ instDir, id: prev.id });
      ctx.json(res, 200, { ok: true, how: prev.how, version: prev.version, id: prev.id, restored: restored.restored, movedAside: restored.movedAside, ...rb });
      ctx.restartSelf(`to roll back to ${prev.version}`);
      return true;
    }
    const launched = launchRollback(rollbackCommand(prev, instDir, paths.appRoot), instDir);
    return ctx.json(res, 202, { ok: true, how: prev.how, version: prev.version, id: prev.id, ...launched }), true;
  }
  if (p === '/api/one/update/check' && method === 'POST') {
    const result = await checkUpdate();
    return ctx.json(res, 200, result), true;
  }
  if (p === '/api/one/update/apply' && method === 'POST') {
    if (inFlight) throw new UpdaterError('an update is already in progress', 409, 'in_flight');
    inFlight = true;
    try {
      const body = (await ctx.readJson(req).catch(() => ({}))) ?? {};
      const chk = await checkUpdate({ manifestUrl: typeof body.manifestUrl === 'string' ? body.manifestUrl : undefined });
      if (chk.error) throw new UpdaterError(`update check failed: ${chk.error}`, 502, 'check_failed');
      if (!chk.available && body.force !== true) {
        return ctx.json(res, 200, { ok: true, upToDate: true, current: chk.current, latest: chk.latest }), true;
      }
      if (!chk.asset) {
        throw new UpdaterError(`no native release asset found for platform ${chk.platform}`, 404, 'no_asset');
      }
      const instDir = resolveInstanceDir();
      const dl = await downloadAndVerify(chk.asset, path.join(instDir, STAGING_DIR, 'downloads'));
      // NAT-UPDBACKUP1: the light backup before anything is swapped; no backup, no update.
      if (process.env.KRIYA_UPDATE_BACKUP !== '0') {
        try {
          const made = updateBackup.createBackup({ instDir, fromVersion: chk.current, toVersion: chk.latest!, fromApp: `${paths.appRoot}.prev`, reason: 'in-place update' });
          const out = updateBackup.leftOut(made.skipped);
          if (out) console.log(`update backup ${made.id}: ${out}`);
        } catch (e) {
          throw new UpdaterError(`the light backup of your data before the update failed: nothing was changed (${(e as Error).message})`, 500, 'backup_failed');
        }
      }
      const applied = stageAndApply({
        instDir,
        appDir: paths.appRoot,
        fromVersion: chk.current,
        toVersion: chk.latest!,
        sourcePath: dl.filePath,
        releaseSha256: dl.sha256,
        preserveNodeModules: true,
        onRestart: () => ctx.restartSelf(`to apply update ${chk.latest}`),
      });
      return ctx.json(res, 200, applied), true;
    } finally {
      inFlight = false;
    }
  }
  if (p === '/api/one/update/rollback' && method === 'POST') {
    const instDir = resolveInstanceDir();
    const pending = readPendingState(instDir);
    if (!pending || !fs.existsSync(pending.prevDir)) {
      throw new UpdaterError('no previous version backup available to roll back to', 404, 'no_backup');
    }
    const rb = rollbackUpdate(instDir, 'manual rollback requested from Settings');
    ctx.json(res, 200, { ok: true, ...rb });
    ctx.restartSelf(`to roll back to ${pending.fromVersion}`);
    return true;
  }
  return false;
}
