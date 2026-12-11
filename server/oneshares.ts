import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { config, paths, splitPathList } from './config.ts';
import { isNative, userHomeDir } from './runtime.ts';

// C2 · Native Shared Folders API (`GET/POST/DELETE /api/one/shares`).
// Allows native users to add and remove shared host folders directly from Settings:
// validates host paths (absolute, existing directory, non-secret), persists them in `one.json`
// (and keeps `kriya-one.env` in sync when present), and live-applies them to `process.env.KRIYA_ONE_SHARES`,
// `process.env.UPA_FILE_ROOTS`, and `config.fileRoots` without telling native users to run `kriya-one config`.

export class SharesError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export type NativeShare = {
  name: string;
  host: string;
  path: string;
  mode: 'ro' | 'rw';
};

type Persistence = {
  readShares: () => NativeShare[];
  writeShares: (list: NativeShare[]) => void;
};

let persistence: Persistence | null = null;

const NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

const FORBIDDEN_BASENAMES = new Set([
  '.ssh',
  '.gnupg',
  '.aws',
  '.kube',
  '.docker',
  '.one',
  'Keychains',
]);

function isWithin(candidate: string, parent: string, platform: NodeJS.Platform = process.platform): boolean {
  const c = platform === 'win32' ? candidate.toLowerCase() : candidate;
  const p = platform === 'win32' ? parent.toLowerCase() : parent;
  const sep = platform === 'win32' ? '\\' : '/';
  return c === p || c.startsWith(p.endsWith(sep) ? p : p + sep);
}

/** Validate a host folder path for native sharing: must be absolute, existing directory, and not a credentials/internal dir. */
export function validateShareHostPath(
  rawPath: unknown,
  opts: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; homeDir?: string } = {},
): string {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new SharesError('folder path is required');
  }
  const raw = rawPath.trim();
  if (raw.includes('\0') || /[\r\n|]/.test(raw)) {
    throw new SharesError('folder path contains unsupported characters');
  }
  const platform = opts.platform ?? process.platform;
  const pm = platform === 'win32' ? path.win32 : path;
  const isAbs = platform === 'win32' ? pm.isAbsolute(raw) : path.isAbsolute(raw);
  if (!isAbs) {
    throw new SharesError(`shared folder path must be an absolute path (got "${raw}")`);
  }

  let resolved: string;
  try {
    resolved = fs.realpathSync(raw);
  } catch {
    throw new SharesError(`folder does not exist: ${raw}`, 404);
  }
  const st = fs.statSync(resolved);
  if (!st.isDirectory()) {
    throw new SharesError(`path is not a directory: ${raw}`);
  }

  // Refuse filesystem root (/, C:\) and sensitive credential or server-internal directories.
  const parsed = pm.parse(resolved);
  if (resolved === parsed.root) {
    throw new SharesError('sharing the entire filesystem root is not allowed', 403);
  }
  const parts = resolved.split(/[/\\]+/).filter(Boolean);
  for (const part of parts) {
    if (FORBIDDEN_BASENAMES.has(part)) {
      throw new SharesError(`refused sensitive directory "${part}"`, 403);
    }
  }
  const agentRoot = opts.homeDir ?? paths.home;
  for (const internal of [path.join(agentRoot, '.one'), path.join(agentRoot, 'state')]) {
    const absInternal = fs.existsSync(internal) ? fs.realpathSync(internal) : path.resolve(internal);
    if (isWithin(resolved, absInternal, platform)) {
      throw new SharesError('sharing Kriya internal state/config folders is not allowed', 403);
    }
  }
  const userHome = userHomeDir(opts.env, platform);
  if (path.resolve(resolved) === path.resolve(userHome)) {
    throw new SharesError('sharing the entire user home directory is not allowed; pick a specific subfolder', 403);
  }
  return resolved;
}

/** Normalize or derive a clean share name from an optional input or the folder's basename. */
export function normalizeShareName(rawName: unknown, hostPath: string): string {
  const base =
    typeof rawName === 'string' && rawName.trim()
      ? rawName.trim()
      : path.basename(hostPath).replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^[^a-zA-Z0-9]+/, '') || 'share';
  if (!NAME_RE.test(base)) {
    throw new SharesError('share name must start with a letter or digit and contain only letters, digits, ., _, - (max 64 chars)');
  }
  return base;
}

/** Format shares for `KRIYA_ONE_SHARES` (`host:name:mode` joined by `|`). */
export function formatSharesEnv(list: NativeShare[]): string {
  return list.map((s) => `${s.host}:${s.name}:${s.mode}`).join('|');
}

/** Parse shares from `KRIYA_ONE_SHARES` env string. */
export function parseSharesEnv(raw: string | undefined): NativeShare[] {
  const out: NativeShare[] = [];
  for (const entry of (raw ?? '').split('|').filter(Boolean)) {
    const m = entry.match(/^(.*):([^:]+):(ro|rw)$/);
    if (!m) continue;
    out.push({ host: m[1]!, path: m[1]!, name: m[2]!, mode: m[3] as 'ro' | 'rw' });
  }
  return out;
}

/** Apply native shares live to `process.env.KRIYA_ONE_SHARES`, `process.env.UPA_FILE_ROOTS`, and `config.fileRoots`. */
export function applySharesLive(
  list: NativeShare[],
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const delim = platform === 'win32' ? ';' : ':';
  if (list.length) env.KRIYA_ONE_SHARES = formatSharesEnv(list);
  else delete env.KRIYA_ONE_SHARES;

  const sharedBase = env.UPA_SHARED_DIR || env.KRIYA_SHARED_ROOT || config.sharedDir || '';
  const roots: string[] = [];
  const pushUnique = (p: string) => {
    const clean = p.trim();
    if (!clean) return;
    if (!roots.includes(clean)) roots.push(clean);
  };
  if (sharedBase) pushUnique(sharedBase);
  for (const s of list) pushUnique(s.host);

  env.UPA_FILE_ROOTS = roots.join(delim);
  if (env === process.env) {
    config.fileRoots = roots.map((r) => path.resolve(r));
  }
  return roots;
}

/** Keep `kriya-one.env` in the native instance dir synced with updated `KRIYA_ONE_SHARES` (best-effort). */
function syncInstanceEnvFile(list: NativeShare[], env: NodeJS.ProcessEnv = process.env): void {
  try {
    const agentRoot = env.KRIYA_AGENT_ROOT || env.UPA_HOME || paths.home;
    const envFile = path.join(path.dirname(path.resolve(agentRoot)), 'kriya-one.env');
    if (!fs.existsSync(envFile)) return;
    const lines = fs.readFileSync(envFile, 'utf8').split(/\r?\n/).filter((l) => !l.startsWith('KRIYA_ONE_SHARES='));
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    if (list.length) {
      const val = formatSharesEnv(list).replace(/'/g, "'\\''");
      lines.push(`KRIYA_ONE_SHARES='${val}'`);
    }
    const tmp = `${envFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, lines.join('\n') + '\n', { mode: 0o600 });
    fs.renameSync(tmp, envFile);
  } catch {}
}

/** Initialize persistence bridge backed by `one.json` (called by `server/one.ts` during `init()`). */
export function init(p: Persistence, env: NodeJS.ProcessEnv = process.env): void {
  persistence = p;
  if (!isNative(env)) return;
  const saved = p.readShares();
  if (saved.length) {
    applySharesLive(saved, env);
  } else if (env.KRIYA_ONE_SHARES) {
    const fromEnv = parseSharesEnv(env.KRIYA_ONE_SHARES);
    if (fromEnv.length) {
      p.writeShares(fromEnv);
      applySharesLive(fromEnv, env);
    }
  }
}

/** Read current native shares (from `one.json` persistence, else `KRIYA_ONE_SHARES` / `UPA_FILE_ROOTS`). */
export function listShares(env: NodeJS.ProcessEnv = process.env): NativeShare[] {
  if (persistence) return persistence.readShares();
  const fromEnv = parseSharesEnv(env.KRIYA_ONE_SHARES);
  if (fromEnv.length) return fromEnv;
  const sharedBase = env.UPA_SHARED_DIR || env.KRIYA_SHARED_ROOT || '';
  return splitPathList(env.UPA_FILE_ROOTS)
    .filter((r) => r && r !== sharedBase)
    .map((r) => ({ name: path.basename(r) || r, host: r, path: r, mode: 'rw' as const }));
}

/** Add a validated host folder share in native mode, persist to `one.json`, and live-apply to `UPA_FILE_ROOTS`. */
export function addShare(
  input: { path?: unknown; name?: unknown; mode?: unknown },
  opts: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; homeDir?: string } = {},
): { share: NativeShare; shares: NativeShare[]; fileRoots: string[] } {
  const env = opts.env ?? process.env;
  if (!isNative(env)) {
    throw new SharesError('adding shared folders from Settings is only available in Kriya Native mode', 409);
  }
  const host = validateShareHostPath(input.path, opts);
  const name = normalizeShareName(input.name, host);
  const mode: 'ro' | 'rw' = input.mode === 'ro' ? 'ro' : input.mode === undefined || input.mode === 'rw' ? 'rw' : (() => { throw new SharesError('mode must be "ro" or "rw"'); })();

  const current = listShares(env);
  if (current.some((s) => s.name.toLowerCase() === name.toLowerCase())) {
    throw new SharesError(`a shared folder named "${name}" already exists`, 409);
  }
  if (current.some((s) => path.resolve(s.host) === path.resolve(host))) {
    throw new SharesError(`folder "${host}" is already shared`, 409);
  }

  const share: NativeShare = { name, host, path: host, mode };
  const next = [...current, share];
  persistence?.writeShares(next);
  const fileRoots = applySharesLive(next, env, opts.platform);
  syncInstanceEnvFile(next, env);
  return { share, shares: next, fileRoots };
}

/** Remove a shared folder by name in native mode, persist to `one.json`, and live-apply to `UPA_FILE_ROOTS`. */
export function removeShare(
  rawName: unknown,
  opts: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform } = {},
): { removed: NativeShare; shares: NativeShare[]; fileRoots: string[] } {
  const env = opts.env ?? process.env;
  if (!isNative(env)) {
    throw new SharesError('removing shared folders from Settings is only available in Kriya Native mode', 409);
  }
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  if (!name) throw new SharesError('share name is required');
  const current = listShares(env);
  const idx = current.findIndex((s) => s.name === name);
  if (idx < 0) throw new SharesError(`no shared folder named "${name}"`, 404);
  const removed = current[idx]!;
  const next = current.filter((_, i) => i !== idx);
  persistence?.writeShares(next);
  const fileRoots = applySharesLive(next, env, opts.platform);
  syncInstanceEnvFile(next, env);
  return { removed, shares: next, fileRoots };
}

type RouteCtx = {
  json: (res: http.ServerResponse, status: number, body: unknown) => void;
  readJson: (req: http.IncomingMessage, limit?: number) => Promise<any>;
};

/** /api/one/shares (GET, POST, DELETE) and /api/one/shares/<name> (DELETE). */
export async function route(req: http.IncomingMessage, res: http.ServerResponse, p: string, method: string, ctx: RouteCtx): Promise<boolean> {
  if (p === '/api/one/shares' && method === 'GET') {
    return ctx.json(res, 200, { editable: isNative(), shares: listShares(), fileRoots: config.fileRoots }), true;
  }
  if (p === '/api/one/shares' && method === 'POST') {
    const b = await ctx.readJson(req);
    const out = addShare({ path: b?.path, name: b?.name, mode: b?.mode });
    return ctx.json(res, 200, { ok: true, ...out }), true;
  }
  if (p === '/api/one/shares' && method === 'DELETE') {
    const b = (await ctx.readJson(req).catch(() => ({}))) ?? {};
    const out = removeShare(b?.name);
    return ctx.json(res, 200, { ok: true, ...out }), true;
  }
  const m = p.match(/^\/api\/one\/shares\/([^/]+)$/);
  if (m && method === 'DELETE') {
    const out = removeShare(decodeURIComponent(m[1]!));
    return ctx.json(res, 200, { ok: true, ...out }), true;
  }
  return false;
}
