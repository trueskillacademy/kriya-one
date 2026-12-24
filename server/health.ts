import fs from 'node:fs';
import path from 'node:path';
import { paths } from './config.ts';
import { isNative } from './runtime.ts';

// L8 · Cross-OS Event-Loop Stall Diagnostics.
// Writes stall diagnostic reports using Node's cross-OS `process.report.writeReport()` into `<instDir>/logs/`
// in native mode (or `state/diagnostics/` in container mode) instead of relying on POSIX-only `SIGUSR2`!
// On POSIX, `SIGUSR2` remains an optional belt-and-suspenders fallback; on Windows, `SIGUSR2` is never configured.

export const DEFAULT_MAX_REPORTS = 10;
export const DEFAULT_STALL_COOLDOWN_MS = 60_000;

export type StallReportResult = {
  ok: boolean;
  file: string | null;
  dir: string;
  reason: string;
  stallMs: number;
  at: string;
  error?: string;
};

let lastReportAt = 0;
let lastReportFile: string | null = null;

/** Resolve the stall diagnostic report directory: `<instDir>/logs` in native mode, `state/diagnostics` in container mode. */
export function resolveDiagnosticsDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.KRIYA_DIAGNOSTICS_DIR?.trim()) return path.resolve(env.KRIYA_DIAGNOSTICS_DIR.trim());
  if (isNative(env)) {
    const agentRoot = env.KRIYA_AGENT_ROOT || env.UPA_HOME || paths.home;
    return path.join(path.dirname(path.resolve(agentRoot)), 'logs');
  }
  return path.join(paths.state, 'diagnostics');
}

/**
 * Configure `process.report` safely across Windows, macOS, and Linux.
 * Never sets POSIX-only `SIGUSR2` on Windows (`platform === 'win32'`).
 */
export function configureStallDiagnostics(opts: {
  dir?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  reportObj?: typeof process.report;
} = {}): { dir: string; signalEnabled: boolean } {
  const platform = opts.platform ?? process.platform;
  const dir = opts.dir ?? resolveDiagnosticsDir(opts.env);
  const rep = opts.reportObj ?? process.report;

  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  let signalEnabled = false;
  if (rep) {
    rep.directory = dir;
    rep.excludeEnv = true;
    if (platform !== 'win32') {
      rep.signal = 'SIGUSR2';
      rep.reportOnSignal = true;
      signalEnabled = true;
    } else {
      rep.reportOnSignal = false;
    }
  }
  return { dir, signalEnabled };
}

/** Prune older `kriya-stall-*.json` reports so the logs folder stays bounded. */
function pruneOldReports(dir: string, maxReports: number): void {
  try {
    const files = fs
      .readdirSync(dir)
      .filter((f) => /^kriya-stall-.*\.json$/.test(f))
      .sort();
    while (files.length > maxReports) {
      const oldest = files.shift()!;
      fs.rmSync(path.join(dir, oldest), { force: true });
    }
  } catch {}
}

/**
 * Write a Node diagnostic report using the cross-OS `process.report.writeReport()` API.
 * Works identically on Windows, macOS, and Linux without POSIX signals.
 */
export function writeStallReport(opts: {
  reason?: string;
  stallMs?: number;
  dir?: string;
  env?: NodeJS.ProcessEnv;
  maxReports?: number;
  cooldownMs?: number;
  force?: boolean;
  writeReportFn?: (filename?: string) => string;
} = {}): StallReportResult {
  const dir = opts.dir ?? resolveDiagnosticsDir(opts.env);
  const reason = opts.reason || 'event-loop stall';
  const stallMs = Math.round(opts.stallMs ?? 0);
  const at = new Date().toISOString();
  const cooldownMs = opts.cooldownMs ?? DEFAULT_STALL_COOLDOWN_MS;
  const now = Date.now();

  if (!opts.force && lastReportAt > 0 && now - lastReportAt < cooldownMs) {
    return { ok: false, file: lastReportFile, dir, reason, stallMs, at, error: 'cooldown active' };
  }

  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stamp = at.replace(/[:.]/g, '-');
    const basename = `kriya-stall-${stamp}-${process.pid}.json`;
    let written = '';
    if (opts.writeReportFn) {
      written = opts.writeReportFn(basename) || '';
    } else {
      // Node's process.report.writeReport(filename) joins process.report.directory + filename;
      // passing an absolute path when directory is set opens <dir>/<dir>/file (errno 2).
      const prevDir = process.report.directory;
      process.report.directory = dir;
      try {
        written = process.report.writeReport(basename) || '';
      } finally {
        process.report.directory = prevDir;
      }
    }
    if (!written) {
      return { ok: false, file: null, dir, reason, stallMs, at, error: 'process.report.writeReport returned empty path' };
    }
    const fullPath = path.isAbsolute(written) ? written : path.join(dir, written);
    lastReportAt = now;
    lastReportFile = fullPath;
    pruneOldReports(dir, opts.maxReports ?? DEFAULT_MAX_REPORTS);
    return { ok: true, file: fullPath, dir, reason, stallMs, at };
  } catch (e) {
    return { ok: false, file: null, dir, reason, stallMs, at, error: (e as Error).message };
  }
}

/** Reset internal cooldown state (tests). */
export function _resetStallState(): void {
  lastReportAt = 0;
  lastReportFile = null;
}

/** Current stall diagnostics status for health/settings views. */
export function diagnosticsStatus(env: NodeJS.ProcessEnv = process.env) {
  return {
    dir: resolveDiagnosticsDir(env),
    platform: process.platform,
    lastReportAt: lastReportAt ? new Date(lastReportAt).toISOString() : null,
    lastReportFile,
  };
}
