import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { paths } from './config.ts';
import * as oneVersion from './oneversion.ts';

// O5 · Portable Backup / Export & Restore (+ Clean Native Uninstall helper).
// Exports and restores Kriya's portable, non-secret state (`agent/.one` non-secret config, skills, memory,
// instructions) with strict size limits and path-traversal protection. Never exports or overwrites secrets,
// vault keys, OAuth tokens, passwords, or cookies.

export const BACKUP_FORMAT = 'kriya-backup-v1' as const;
export const MAX_BACKUP_BYTES = 25 * 1024 * 1024; // 25 MiB total uncompressed payload
export const MAX_ENTRY_BYTES = 5 * 1024 * 1024; // 5 MiB per file
export const MAX_ENTRIES = 2000;

export class BackupError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status = 400, code?: string) {
    super(message);
    this.status = status;
    if (code) this.code = code;
  }
}

export type BackupEntry = {
  path: string;
  encoding: 'utf8' | 'base64';
  content: string;
  size: number;
};

export type BackupBundle = {
  format: typeof BACKUP_FORMAT;
  version: string;
  createdAt: string;
  stats: { files: number; bytes: number; skippedSecrets: number };
  entries: BackupEntry[];
};

export type RestoreResult = {
  ok: true;
  dryRun: boolean;
  restored: string[];
  skipped: string[];
  bytes: number;
};

/** Non-secret `.one/` config files eligible for portable backup. */
const ONE_ALLOWLIST = new Set([
  'one.json',
  'services.json',
  'skills.json',
  'codetools.json',
  'filesearch.json',
  'network.json',
  'models.json',
  'oss.json',
  'vocab.json',
  'coach-layouts.json',
]);

/** Patterns that must NEVER be exported or restored through portable backup. */
const SECRET_PATH_PATTERNS = [
  /(^|\/)\.one\/(secrets\.json|vault\.json|vault\.key|shutdown\.token|telegram\.json|phones\.json|github\.json|mail\.json|publish[^/]*|gcloud[^/]*|gcloud\/.*|gh(\/|$)|https(\/|$)|coach\.json)$/i,
  /(^|\/)state(\/|$)/i,
  /(^|\/)\.env(\.|$)/i,
  /\.(pem|key|p12|pfx|jks)$/i,
];

/** Top-level relative directories/files allowed inside a backup bundle. */
function isAllowedBackupRelPath(rel: string): boolean {
  if (rel.startsWith('.one/')) {
    const rest = rel.slice('.one/'.length);
    if (ONE_ALLOWLIST.has(rest)) return true;
    if (rest.startsWith('brand/') && !rest.includes('..')) return true;
    return false;
  }
  if (rel.startsWith('skills/')) return true;
  if (rel.startsWith('master/memory/')) return true;
  if (rel.startsWith('master/workflows/')) return true;
  if (rel === 'master/CLAUDE.md' || rel === 'master/AGENTS.md' || rel === 'master/INSTRUCTIONS.md') return true;
  return false;
}

/** Validate a relative entry path strictly: rejects traversal, absolute paths, drive letters, NUL bytes, and secret paths. */
export function validateBackupRelPath(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new BackupError('backup entry path must be a non-empty string', 400, 'invalid_path');
  }
  if (raw.includes('\0') || /[\r\n]/.test(raw)) {
    throw new BackupError(`unsafe backup path (control characters): ${raw}`, 400, 'path_traversal');
  }
  if (raw.startsWith('/') || raw.startsWith('\\') || /^[a-zA-Z]:/.test(raw)) {
    throw new BackupError(`unsafe backup path (absolute path rejected): ${raw}`, 400, 'path_traversal');
  }
  const norm = raw.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\.\//, '');
  const parts = norm.split('/');
  if (parts.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    throw new BackupError(`unsafe backup path (path traversal rejected): ${raw}`, 400, 'path_traversal');
  }
  if (SECRET_PATH_PATTERNS.some((re) => re.test(norm))) {
    throw new BackupError(`refused secret path in backup: ${norm}`, 400, 'secret_rejected');
  }
  if (!isAllowedBackupRelPath(norm)) {
    throw new BackupError(`path not allowed in portable backup: ${norm}`, 400, 'disallowed_path');
  }
  return norm;
}

/** Strip credentials/secrets from `.one/one.json` and `.one/services.json` before export. */
function sanitizeConfigContent(rel: string, rawText: string): string {
  try {
    const obj = JSON.parse(rawText);
    if (!obj || typeof obj !== 'object') return rawText;
    if (rel === '.one/one.json') {
      const copy = { ...obj };
      delete copy.password;
      delete copy.cookieKey;
      if (copy.voice && typeof copy.voice === 'object') {
        const v = { ...copy.voice };
        if (v.asr && typeof v.asr === 'object') {
          const a = { ...v.asr };
          delete a.token;
          v.asr = a;
        }
        if (v.tts && typeof v.tts === 'object') {
          const t = { ...v.tts };
          delete t.token;
          v.tts = t;
        }
        copy.voice = v;
      }
      return JSON.stringify(copy, null, 2) + '\n';
    }
    if (rel === '.one/services.json' && obj.services && typeof obj.services === 'object') {
      const services: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(obj.services)) {
        if (val && typeof val === 'object') {
          const svc = { ...(val as Record<string, unknown>) };
          delete svc.token;
          delete svc.apiKey;
          services[k] = svc;
        } else {
          services[k] = val;
        }
      }
      return JSON.stringify({ ...obj, services }, null, 2) + '\n';
    }
  } catch {}
  return rawText;
}

const TEXT_EXTS = new Set(['.json', '.md', '.txt', '.yaml', '.yml', '.toml', '.svg', '.js', '.mjs', '.ts', '.css', '.html', '.csv']);

/** Export portable non-secret Kriya state (`.one` config, skills, memory, instructions) with size limits. */
export function exportBackup(opts: {
  homeDir?: string;
  maxBytes?: number;
  maxEntryBytes?: number;
  maxEntries?: number;
} = {}): BackupBundle {
  const homeDir = path.resolve(opts.homeDir ?? paths.home);
  const maxBytes = opts.maxBytes ?? MAX_BACKUP_BYTES;
  const maxEntryBytes = opts.maxEntryBytes ?? MAX_ENTRY_BYTES;
  const maxEntries = opts.maxEntries ?? MAX_ENTRIES;

  const entries: BackupEntry[] = [];
  let totalBytes = 0;
  let skippedSecrets = 0;

  const addFile = (absPath: string, rel: string) => {
    if (entries.length >= maxEntries) {
      throw new BackupError(`backup exceeds maximum file count (${maxEntries})`, 413, 'too_many_entries');
    }
    let st: fs.Stats;
    try {
      st = fs.lstatSync(absPath);
    } catch {
      return;
    }
    if (!st.isFile() || st.isSymbolicLink()) return;
    if (SECRET_PATH_PATTERNS.some((re) => re.test(rel))) {
      skippedSecrets++;
      return;
    }
    if (!isAllowedBackupRelPath(rel)) return;

    const rawBuf = fs.readFileSync(absPath);
    const ext = path.extname(rel).toLowerCase();
    const isText = TEXT_EXTS.has(ext) && !rawBuf.subarray(0, 4096).includes(0);

    let outBuf = rawBuf;
    let encoding: 'utf8' | 'base64' = 'base64';
    let content: string;
    if (isText) {
      const cleaned = sanitizeConfigContent(rel, rawBuf.toString('utf8'));
      outBuf = Buffer.from(cleaned, 'utf8');
      encoding = 'utf8';
      content = cleaned;
    } else {
      content = rawBuf.toString('base64');
    }

    if (outBuf.length > maxEntryBytes) {
      throw new BackupError(`file ${rel} exceeds maximum backup file size (${outBuf.length} > ${maxEntryBytes})`, 413, 'entry_too_large');
    }
    if (totalBytes + outBuf.length > maxBytes) {
      throw new BackupError(`backup exceeds maximum total size (${maxBytes} bytes)`, 413, 'backup_too_large');
    }
    totalBytes += outBuf.length;
    entries.push({ path: rel, encoding, content, size: outBuf.length });
  };

  const walkDir = (dirPath: string, relPrefix: string) => {
    if (!fs.existsSync(dirPath)) return;
    const st = fs.lstatSync(dirPath);
    if (!st.isDirectory() || st.isSymbolicLink()) return;
    for (const ent of fs.readdirSync(dirPath, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (ent.name === '.git' || ent.name === 'node_modules' || ent.name.endsWith('.tmp')) continue;
      const full = path.join(dirPath, ent.name);
      const rel = `${relPrefix}/${ent.name}`;
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        if (SECRET_PATH_PATTERNS.some((re) => re.test(rel))) {
          skippedSecrets++;
          continue;
        }
        walkDir(full, rel);
      } else if (ent.isFile()) {
        addFile(full, rel);
      }
    }
  };

  // 1. Non-secret .one config files + brand/
  const oneDir = path.join(homeDir, '.one');
  if (fs.existsSync(oneDir)) {
    for (const ent of fs.readdirSync(oneDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = `.one/${ent.name}`;
      if (SECRET_PATH_PATTERNS.some((re) => re.test(rel))) {
        skippedSecrets++;
        continue;
      }
      if (ent.isFile() && ONE_ALLOWLIST.has(ent.name)) {
        addFile(path.join(oneDir, ent.name), rel);
      } else if (ent.isDirectory() && ent.name === 'brand') {
        walkDir(path.join(oneDir, 'brand'), '.one/brand');
      }
    }
  }

  // 2. Skills, memory, and master instructions/workflows
  walkDir(path.join(homeDir, 'skills'), 'skills');
  walkDir(path.join(homeDir, 'master', 'memory'), 'master/memory');
  walkDir(path.join(homeDir, 'master', 'workflows'), 'master/workflows');
  for (const doc of ['CLAUDE.md', 'AGENTS.md', 'INSTRUCTIONS.md']) {
    addFile(path.join(homeDir, 'master', doc), `master/${doc}`);
  }

  return {
    format: BACKUP_FORMAT,
    version: oneVersion.version(),
    createdAt: new Date().toISOString(),
    stats: { files: entries.length, bytes: totalBytes, skippedSecrets },
    entries,
  };
}

/**
 * Validate and restore a portable backup bundle into `homeDir`.
 * Validates EVERY entry (format, paths, traversal, size limits) BEFORE writing any file to disk.
 * For `.one/one.json`, preserves existing `password` and `cookieKey` so restoring never locks the user out.
 */
export function restoreBackup(
  rawBundle: unknown,
  opts: { homeDir?: string; dryRun?: boolean; maxBytes?: number; maxEntryBytes?: number; maxEntries?: number } = {},
): RestoreResult {
  if (!rawBundle || typeof rawBundle !== 'object') {
    throw new BackupError('backup payload must be a JSON object', 400, 'invalid_bundle');
  }
  const b = rawBundle as Record<string, unknown>;
  if (b.format !== BACKUP_FORMAT) {
    throw new BackupError(`unsupported backup format "${String(b.format ?? '')}" (expected ${BACKUP_FORMAT})`, 400, 'unsupported_format');
  }
  if (!Array.isArray(b.entries)) {
    throw new BackupError('backup payload is missing entries array', 400, 'invalid_bundle');
  }

  const maxBytes = opts.maxBytes ?? MAX_BACKUP_BYTES;
  const maxEntryBytes = opts.maxEntryBytes ?? MAX_ENTRY_BYTES;
  const maxEntries = opts.maxEntries ?? MAX_ENTRIES;
  if (b.entries.length > maxEntries) {
    throw new BackupError(`backup exceeds maximum entry count (${b.entries.length} > ${maxEntries})`, 413, 'too_many_entries');
  }

  const homeDir = path.resolve(opts.homeDir ?? paths.home);
  const validated: { rel: string; dest: string; buf: Buffer }[] = [];
  let totalBytes = 0;

  // Phase 1: Validate every entry completely before touching disk.
  for (const item of b.entries) {
    if (!item || typeof item !== 'object') {
      throw new BackupError('backup entry must be an object', 400, 'invalid_entry');
    }
    const e = item as Record<string, unknown>;
    const rel = validateBackupRelPath(e.path);
    const enc = e.encoding === 'base64' ? 'base64' : e.encoding === 'utf8' ? 'utf8' : null;
    if (!enc || typeof e.content !== 'string') {
      throw new BackupError(`invalid encoding or content for ${rel}`, 400, 'invalid_entry');
    }
    const buf = Buffer.from(e.content, enc);
    if (buf.length > maxEntryBytes) {
      throw new BackupError(`entry ${rel} exceeds maximum file size (${buf.length} > ${maxEntryBytes})`, 413, 'entry_too_large');
    }
    totalBytes += buf.length;
    if (totalBytes > maxBytes) {
      throw new BackupError(`backup exceeds maximum total size (${maxBytes} bytes)`, 413, 'backup_too_large');
    }
    const dest = path.resolve(homeDir, ...rel.split('/'));
    if (dest !== homeDir && !dest.startsWith(homeDir + path.sep)) {
      throw new BackupError(`resolved path escapes target directory: ${rel}`, 400, 'path_traversal');
    }
    validated.push({ rel, dest, buf });
  }

  const restored: string[] = [];
  const skipped: string[] = [];
  if (opts.dryRun) {
    return { ok: true, dryRun: true, restored: validated.map((v) => v.rel), skipped, bytes: totalBytes };
  }

  // Phase 2: Write entries atomically.
  for (const { rel, dest, buf } of validated) {
    const parent = path.dirname(dest);
    fs.mkdirSync(parent, { recursive: true, mode: rel.startsWith('.one/') ? 0o700 : 0o750 });

    let finalBuf = buf;
    // Preserve live authentication fields (password, cookieKey) when restoring .one/one.json.
    if (rel === '.one/one.json' && fs.existsSync(dest)) {
      try {
        const cur = JSON.parse(fs.readFileSync(dest, 'utf8'));
        const incoming = JSON.parse(buf.toString('utf8'));
        const merged = {
          ...incoming,
          ...(cur.password ? { password: cur.password } : {}),
          ...(cur.cookieKey ? { cookieKey: cur.cookieKey } : {}),
        };
        finalBuf = Buffer.from(JSON.stringify(merged, null, 2) + '\n', 'utf8');
      } catch {
        skipped.push(rel);
        continue;
      }
    }

    const mode = rel.startsWith('.one/') ? 0o600 : 0o644;
    const tmp = `${dest}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, finalBuf, { mode });
    fs.renameSync(tmp, dest);
    restored.push(rel);
  }

  return { ok: true, dryRun: false, restored, skipped, bytes: totalBytes };
}

/** Plan a clean native uninstall: lists artifacts to remove and preserves data unless `purge` is true. */
export function planNativeUninstall(opts: {
  instanceDir: string;
  name?: string;
  purge?: boolean;
  platform?: NodeJS.Platform;
  homeDir?: string;
}): {
  instanceDir: string;
  purge: boolean;
  serviceArtifacts: string[];
  dataPreserved: boolean;
} {
  const instanceDir = path.resolve(opts.instanceDir);
  const name = opts.name || path.basename(instanceDir) || 'assistant';
  const platform = opts.platform ?? process.platform;
  const home = opts.homeDir || process.env.HOME || process.env.USERPROFILE || '';
  const serviceArtifacts: string[] = [];

  if (platform === 'darwin') {
    serviceArtifacts.push(path.posix.join(home || '~', 'Library', 'LaunchAgents', `in.getkriya.one.${name}.plist`));
  } else if (platform === 'linux') {
    serviceArtifacts.push(path.posix.join(home || '~', '.config', 'systemd', 'user', `kriya-one-${name}.service`));
  } else if (platform === 'win32') {
    serviceArtifacts.push(`ScheduledTask:KriyaOneNative-${name}`, `StartupVBS:KriyaOneNative-${name}.vbs`);
  }

  return {
    instanceDir,
    purge: opts.purge === true,
    serviceArtifacts,
    dataPreserved: opts.purge !== true,
  };
}

type RouteCtx = {
  json: (res: http.ServerResponse, status: number, body: unknown) => void;
  readJson: (req: http.IncomingMessage, limit?: number) => Promise<any>;
  fromPanel: (req: http.IncomingMessage) => boolean;
};

/** /api/one/backup/export (GET/POST) and /api/one/backup/restore (POST) — authenticated & panel-guarded. */
export async function route(req: http.IncomingMessage, res: http.ServerResponse, p: string, method: string, ctx: RouteCtx): Promise<boolean> {
  if (!p.startsWith('/api/one/backup')) return false;
  if (!ctx.fromPanel(req)) {
    throw new BackupError('only the Kriya One settings page itself can access backups', 403, 'panel_required');
  }
  if (p === '/api/one/backup/export' && (method === 'GET' || method === 'POST')) {
    const bundle = exportBackup();
    return ctx.json(res, 200, bundle), true;
  }
  if (p === '/api/one/backup/restore' && method === 'POST') {
    const body = await ctx.readJson(req, MAX_BACKUP_BYTES + 1024 * 1024);
    const dryRun = body?.dryRun === true;
    const bundle = body?.bundle ?? body;
    const result = restoreBackup(bundle, { dryRun });
    // NAT-MIG2: a backup's .one/services.json (a 0.4 backup has no registry.json): its services join the registry now,
    // else one.ts would write services.json again from the registry and the restored services would be gone.
    if (!dryRun && result.restored.includes('.one/services.json')) {
      try {
        const svc = await import('./oneservices.ts');
        const data = JSON.parse(fs.readFileSync(path.join(paths.home, '.one', 'services.json'), 'utf8'));
        return ctx.json(res, 200, { ...result, services: svc.importServices(data) }), true;
      } catch (e) {
        return ctx.json(res, 200, { ...result, servicesError: `the services in the backup could not be added: ${(e as Error).message}` }), true;
      }
    }
    return ctx.json(res, 200, result), true;
  }
  return false;
}
