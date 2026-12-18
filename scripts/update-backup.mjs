#!/usr/bin/env node
// NAT-UPDBACKUP1 · the light backup taken before every update, and its restore for "Roll back".
// An update swaps only the app; a newer version may migrate the data, and a full copy of a real instance (51 GB) took
// over 10 minutes. So before each update every path (deploy/one/install.sh on Linux, install-app.sh / install-app.ps1
// behind the macOS / Windows Update button, server/nativeupdater.ts) copies the important pieces only:
//   kriya-one.env · agent/master (memory, workflows, instructions) · agent/skills · agent/.one (settings, tool and
//   service configs, sign-ins) · agent/state (chat, sessions' state, automations, approvals, secrets.env) ·
//   agent/tools (the user's own tools' configs)
// and never canvas history, workspaces, uploads, public, caches, logs, node_modules, .git or engine transcripts.
// Megabytes, seconds. It goes to <instance>/update-backups/<UTC time>-<from version>/ (0700): files/ and manifest.json;
// the last 3 are kept (KRIYA_UPDATE_BACKUPS_KEEP). A restore puts back exactly the backed-up set: each light file as it
// was, and a light file the newer version added is moved aside (update-backups/<id>/replaced-<time>/), never deleted.
// Plain Node.js, no dependencies, no TypeScript: it runs on the Node.js of the version being replaced (22 or 24).
//   node scripts/update-backup.mjs create  --inst DIR --from-version X [--to-version Y] [--from-app DIR] [--reason T] [--keep N] [--json]
//   node scripts/update-backup.mjs list    --inst DIR [--json]
//   node scripts/update-backup.mjs latest  --inst DIR [--field NAME] [--json]      (exit 3: none)
//   node scripts/update-backup.mjs restore --inst DIR [--id ID|latest] [--dry-run] [--json]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const FORMAT = 'kriya-update-backup-v1';
export const DIR_NAME = 'update-backups';
export const KEEP_DEFAULT = 3;
export const MAX_FILE_BYTES = 64 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 1024 * 1024 * 1024;

/** What is light: these, relative to the instance folder (a missing one is fine). */
export const ROOTS = Object.freeze(['kriya-one.env', 'agent/master', 'agent/skills', 'agent/.one', 'agent/state', 'agent/tools']);
/** Folder names never copied, wherever they are (caches, dependencies, logs, history). */
const SKIP_DIRS = new Set(['node_modules', '.cache', 'cache', 'Cache', 'Code Cache', 'GPUCache', 'Crashpad', 'logs', 'log', 'tmp', '.tmp', '.git', '.venv', 'venv', '__pycache__', 'canvas', 'workspaces', 'uploads', 'public', 'browser-profile', 'chromium', 'ms-playwright', 'update-backups', 'update-staging']);
/** Engine transcripts and history inside a session's home (big, and not needed to run): by path. */
const SKIP_PATHS = [
  /(^|\/)\.claude\/(projects|shell-snapshots|todos|file-history|statsig|ide|debug|plugins\/cache)(\/|$)/,
  /(^|\/)\.codex\/(sessions|archived_sessions|log)(\/|$)/,
  /(^|\/)\.gemini\/(tmp|history)(\/|$)/,
  /(^|\/)\.npm(\/|$)/,
];
const skipDir = (rel, name) => SKIP_DIRS.has(name) || SKIP_PATHS.some((re) => re.test(rel));
const skipFile = (rel) => SKIP_PATHS.some((re) => re.test(rel)) || /\.(sock|lock|pid)$/.test(rel) || /\.tmp$/.test(rel);

const stamp = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
const safeVer = (v) => String(v || 'unknown').replace(/[^0-9A-Za-z._-]/g, '_').slice(0, 40) || 'unknown';
const backupsDir = (instDir) => path.join(path.resolve(instDir), DIR_NAME);

/** Every light file and link now in the instance: [{ path (posix, relative), size, mode, mtimeMs } | { path, link }]. */
export function walkLight(instDir) {
  const inst = path.resolve(instDir);
  const files = [];
  const links = [];
  const visit = (rel) => {
    const abs = path.join(inst, rel);
    let st;
    try {
      st = fs.lstatSync(abs);
    } catch {
      return;
    }
    if (st.isSymbolicLink()) {
      if (!skipFile(rel)) links.push({ path: rel, link: fs.readlinkSync(abs) });
      return;
    }
    if (st.isDirectory()) {
      let ents = [];
      try {
        ents = fs.readdirSync(abs, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of ents.sort((a, b) => (a.name < b.name ? -1 : 1))) {
        const r = `${rel}/${e.name}`;
        if (e.isDirectory() && skipDir(r, e.name)) continue;
        visit(r);
      }
      return;
    }
    if (st.isFile() && !skipFile(rel)) files.push({ path: rel, size: st.size, mode: st.mode & 0o777, mtimeMs: Math.round(st.mtimeMs) });
  };
  for (const r of ROOTS) visit(r);
  return { files, links };
}

function checkRel(rel) {
  const s = String(rel);
  if (!s || s.startsWith('/') || /^[A-Za-z]:/.test(s) || s.includes('\\') || s.split('/').some((p) => p === '..' || p === '' || p === '.')) {
    throw new Error(`refused an unsafe path in the update backup: ${s}`);
  }
  if (!ROOTS.some((r) => s === r || s.startsWith(`${r}/`))) throw new Error(`refused an unsafe path in the update backup (outside the light set): ${s}`);
  return s;
}

const readManifest = (dir) => {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    return m && m.format === FORMAT && typeof m.id === 'string' ? m : null;
  } catch {
    return null;
  }
};

/** The finished backups, newest first. */
export function listBackups(instDir) {
  const root = backupsDir(instDir);
  let names = [];
  try {
    names = fs.readdirSync(root);
  } catch {
    return [];
  }
  const out = [];
  for (const n of names) {
    if (n.endsWith('.partial')) continue;
    const m = readManifest(path.join(root, n));
    if (m && m.id === n) out.push({ ...m, dir: path.join(root, n), files: undefined, links: undefined, fileCount: m.files.length });
  }
  return out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id < b.id ? 1 : -1));
}

export function latestBackup(instDir) {
  return listBackups(instDir)[0] ?? null;
}

/** Remove all but the newest `keep` finished backups, and any interrupted (.partial) one. */
export function pruneBackups(instDir, keep = KEEP_DEFAULT) {
  const root = backupsDir(instDir);
  const removed = [];
  try {
    for (const n of fs.readdirSync(root)) {
      if (n.endsWith('.partial')) {
        fs.rmSync(path.join(root, n), { recursive: true, force: true });
        removed.push(n);
      }
    }
  } catch {}
  for (const b of listBackups(instDir).slice(Math.max(1, keep))) {
    fs.rmSync(b.dir, { recursive: true, force: true });
    removed.push(b.id);
  }
  return removed;
}

const keepFromEnv = (env = process.env) => {
  const n = Number(env.KRIYA_UPDATE_BACKUPS_KEEP);
  return Number.isInteger(n) && n >= 1 ? n : KEEP_DEFAULT;
};

/**
 * Take the light backup of `instDir` now. Returns its manifest (+ dir). Written to <id>.partial first and renamed when
 * complete, so an interrupted one is never restored.
 */
export function createBackup(opts) {
  const t0 = Date.now();
  const inst = path.resolve(opts.instDir);
  if (!fs.existsSync(inst)) throw new Error(`no Kriya instance folder at ${inst}`);
  const now = opts.now ?? new Date();
  const root = backupsDir(inst);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  fs.chmodSync(root, 0o700);
  let id = `${stamp(now)}-${safeVer(opts.fromVersion)}`;
  for (let i = 2; fs.existsSync(path.join(root, id)); i++) id = `${stamp(now)}-${safeVer(opts.fromVersion)}-${i}`;
  const part = path.join(root, `${id}.partial`);
  fs.rmSync(part, { recursive: true, force: true });
  const filesDir = path.join(part, 'files');
  fs.mkdirSync(filesDir, { recursive: true, mode: 0o700 });
  const maxFile = opts.maxFileBytes ?? MAX_FILE_BYTES;
  const maxTotal = opts.maxTotalBytes ?? MAX_TOTAL_BYTES;
  const { files, links } = walkLight(inst);
  const copied = [];
  const skipped = [];
  let bytes = 0;
  for (const f of files) {
    if (f.size > maxFile) {
      skipped.push({ path: f.path, size: f.size, why: 'too large' });
      continue;
    }
    if (bytes + f.size > maxTotal) {
      skipped.push({ path: f.path, size: f.size, why: 'over the total limit' });
      continue;
    }
    const dst = path.join(filesDir, ...f.path.split('/'));
    fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
    try {
      fs.copyFileSync(path.join(inst, ...f.path.split('/')), dst);
      fs.chmodSync(dst, f.mode);
    } catch (e) {
      // A file that went away meanwhile (a running Kriya renames its state files atomically): not in the backup.
      if (e && e.code === 'ENOENT') continue;
      throw e;
    }
    copied.push(f);
    bytes += f.size;
  }
  const manifest = {
    format: FORMAT,
    id,
    createdAt: now.toISOString(),
    instance: path.basename(inst),
    instDir: inst,
    fromVersion: String(opts.fromVersion || ''),
    toVersion: String(opts.toVersion || ''),
    fromApp: opts.fromApp ? String(opts.fromApp) : '',
    reason: String(opts.reason || ''),
    bytes,
    ms: 0,
    files: copied,
    links,
    skipped,
  };
  manifest.ms = Date.now() - t0;
  fs.writeFileSync(path.join(part, 'manifest.json'), JSON.stringify(manifest, null, 1) + '\n', { mode: 0o600 });
  fs.renameSync(part, path.join(root, id));
  pruneBackups(inst, opts.keep ?? keepFromEnv());
  return { ...manifest, dir: path.join(root, id) };
}

const sameFile = (a, b) => {
  try {
    const sa = fs.statSync(a);
    const sb = fs.statSync(b);
    if (sa.size !== sb.size) return false;
    return fs.readFileSync(a).equals(fs.readFileSync(b));
  } catch {
    return false;
  }
};

/**
 * Put the light backup `id` ('latest' or omitted: the newest) back into the instance. Kriya must be stopped (the caller
 * does it). Every light file not as it was is moved aside first, into update-backups/<id>/replaced-<time>/.
 */
export function restoreBackup(opts) {
  const inst = path.resolve(opts.instDir);
  const want = !opts.id || opts.id === 'latest' ? latestBackup(inst)?.id : opts.id;
  if (!want) throw new Error(`no update backup in ${backupsDir(inst)}`);
  const dir = path.join(backupsDir(inst), want);
  const m = !String(want).includes('/') && !String(want).includes('..') ? readManifest(dir) : null;
  if (!m || m.id !== want) throw new Error(`no update backup "${want}" in ${backupsDir(inst)}`);
  const inBackup = new Map(m.files.map((f) => [checkRel(f.path), f]));
  const linksIn = new Map((m.links || []).map((l) => [checkRel(l.path), l.link]));
  const leaveAlone = new Set((m.skipped || []).map((s) => s.path));
  const now = walkLight(inst);
  const changes = [];
  const moveAside = [];
  for (const f of now.files) {
    if (leaveAlone.has(f.path)) continue;
    const b = inBackup.get(f.path);
    if (!b) {
      moveAside.push(f.path);
      changes.push(f.path);
    } else if (!sameFile(path.join(inst, ...f.path.split('/')), path.join(dir, 'files', ...f.path.split('/')))) {
      moveAside.push(f.path);
      changes.push(f.path);
    }
  }
  for (const l of now.links) {
    if (linksIn.get(l.path) !== l.link) {
      moveAside.push(l.path);
      changes.push(l.path);
    }
  }
  const present = new Set([...now.files.map((f) => f.path), ...now.links.map((l) => l.path)]);
  const toCopy = [...inBackup.keys()].filter((p) => !present.has(p) || moveAside.includes(p));
  for (const p of toCopy) if (!changes.includes(p)) changes.push(p);
  const toLink = [...linksIn.keys()].filter((p) => !present.has(p) || moveAside.includes(p));
  for (const p of toLink) if (!changes.includes(p)) changes.push(p);
  changes.sort();
  if (opts.dryRun) return { ok: true, dryRun: true, id: m.id, fromVersion: m.fromVersion, changes, restored: toCopy.length + toLink.length, movedAsideCount: moveAside.length };
  const aside = path.join(dir, `replaced-${stamp(new Date())}`);
  for (const p of moveAside) {
    const src = path.join(inst, ...p.split('/'));
    const dst = path.join(aside, ...p.split('/'));
    fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
    fs.renameSync(src, dst);
  }
  for (const p of toCopy) {
    const f = inBackup.get(p);
    const dst = path.join(inst, ...p.split('/'));
    // A file where a folder of the backup's path now is (or the reverse) was moved aside above.
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.join(dir, 'files', ...p.split('/')), dst);
    fs.chmodSync(dst, f.mode);
  }
  for (const p of toLink) {
    const dst = path.join(inst, ...p.split('/'));
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.symlinkSync(linksIn.get(p), dst);
  }
  return {
    ok: true,
    dryRun: false,
    id: m.id,
    fromVersion: m.fromVersion,
    toVersion: m.toVersion,
    fromApp: m.fromApp,
    changes,
    restored: toCopy.length + toLink.length,
    movedAsideCount: moveAside.length,
    movedAside: moveAside.length ? aside : null,
  };
}

const human = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${(n / 1024).toFixed(1)} KB`);

function cli(argv) {
  const [cmd, ...rest] = argv;
  const o = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--json' || a === '--dry-run') o[a.slice(2)] = true;
    else if (a.startsWith('--')) o[a.slice(2)] = rest[++i];
    else throw new Error(`unknown argument: ${a}`);
  }
  if (!o.inst) throw new Error('--inst DIR is needed');
  const print = (v, text) => process.stdout.write(o.json ? JSON.stringify(v, null, 1) + '\n' : text + '\n');
  switch (cmd) {
    case 'create': {
      const m = createBackup({ instDir: o.inst, fromVersion: o['from-version'], toVersion: o['to-version'], fromApp: o['from-app'], reason: o.reason, keep: o.keep ? Number(o.keep) : undefined });
      const name = m.instance;
      print({ ...m, files: m.files.length, links: m.links.length }, `Kriya One: light backup of "${name}" before ${m.fromVersion || '?'} → ${m.toVersion || '?'}: ${m.files.length} files, ${human(m.bytes)} in ${(m.ms / 1000).toFixed(1)} s (${m.dir})${m.skipped.length ? `; ${m.skipped.length} large file(s) left out: ${m.skipped.map((s) => s.path).join(', ')}` : ''}`);
      return 0;
    }
    case 'list': {
      const l = listBackups(o.inst);
      print(l, l.length ? l.map((b) => `${b.id}  ${b.fromVersion} → ${b.toVersion || '?'}  ${b.fileCount} files, ${human(b.bytes)}  ${b.fromApp || ''}`).join('\n') : 'no update backups');
      return 0;
    }
    case 'latest': {
      const b = latestBackup(o.inst);
      if (!b) return 3;
      if (o.field) process.stdout.write(`${b[o.field] ?? ''}\n`);
      else print(b, `${b.id}  ${b.fromVersion} → ${b.toVersion || '?'}  ${b.fromApp || ''}`);
      return 0;
    }
    case 'restore': {
      const r = restoreBackup({ instDir: o.inst, id: o.id, dryRun: o['dry-run'] });
      print(r, r.dryRun ? `would restore the light backup ${r.id} (${r.fromVersion}): ${r.changes.length} change(s)${r.changes.length ? `:\n  ${r.changes.join('\n  ')}` : ''}` : `Kriya One: restored the light backup ${r.id} (${r.fromVersion}): ${r.restored} file(s) put back, ${r.movedAsideCount} moved aside${r.movedAside ? ` to ${r.movedAside}` : ''}`);
      return 0;
    }
    default:
      throw new Error(`usage: update-backup.mjs create|list|latest|restore --inst DIR …`);
  }
}

const isMain = () => {
  try {
    return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};
if (isMain()) {
  try {
    process.exitCode = cli(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`update-backup: ${e?.message ?? e}\n`);
    process.exitCode = 1;
  }
}
