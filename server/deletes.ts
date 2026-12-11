import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stopApp } from './apps.ts';
import { bus } from './bus.ts';
import * as canvas from './canvas.ts';
import { paths, REPO } from './config.ts';
import { enqueue } from './inbox.ts';
import { defaultSystemPath } from './runtime.ts';
import { asSessionUser } from './safeenv.ts';
import { atomicWrite, newId, now, store, type CanvasItem } from './store.ts';

// CV1 (founder, 7 Dec): deleting canvas items and their files, with an approval. The master's canvas_delete and
// files_delete (verbs.ts) and the panel's "Delete…" on a canvas item's ⋯ menu.
//
// - Only inside the assistant's workspace (deleteRoots: its drafts, workspaces, uploads, public; plus folders the user
//   allowed with UPA_DELETE_ALLOW). Never a protected path (protectedPaths: memory, state, tool-data, .one, skills, the
//   canvas store, the trash …), never a workspace folder itself, nothing given with "..", and nothing that resolves
//   through a symlink to outside the workspace. checkTarget says why a path is refused.
// - The verbs ALWAYS ask first: an approval card with what goes (the folder, its file count, size and a short list).
//   What waits is kept in state/deletes.json (the server's own; the sessions can't read or plant it), bound to that
//   approval: the moment the user approves, exactly those targets go (an unticked one stays), each checked again and
//   only if it is still the same file or folder (device + inode), so one swapped for a symlink after the card is left.
//   An approval the agent asked for itself (request_approval) deletes nothing; one for item A can't delete item B.
// - The panel's own click is the approval: POST /api/canvas/<id>/delete (the panel only, not a shared viewer).
// - The server does it, not the jailed agent: files the sessions made are moved as the session user
//   (UPA_SESSION_USER, through safeenv.asSessionUser), so it works on any install, with or without Kriya Host.
// - Recoverable for 7 days: what goes is moved to UPA_HOME/trash/<id>/ (the canvas item with its stored versions too);
//   Restore (the panel's "Recently deleted" view) brings it back; the purge (hourly, and at boot) removes entries past
//   7 days.

export class DeleteError extends canvas.CanvasError {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export const TRASH_DAYS = 7;
const DAY = 86_400_000;
const LIST_MAX = 10; // files named on a card
const WALK_MAX = 50_000; // entries counted at most per target
const MAX_PATHS = 50;

// ---------------------------------------------------------------- where

export const trashRoot = () => path.join(paths.home, 'trash');
const pendingFile = () => path.join(paths.state, 'deletes.json');
const trashFile = () => path.join(paths.state, 'trash.json');

/** The folders whose contents may be deleted: the assistant's workspace, and folders the user allowed (UPA_DELETE_ALLOW). */
export function deleteRoots(): { path: string; label: string }[] {
  const out = builtinRoots();
  // A mounted shared folder only when the user explicitly allowed it (colon-separated absolute paths); never one that
  // is, holds or sits inside a protected path (UPA_DELETE_ALLOW=/agent/state allows nothing).
  for (const d of (process.env.UPA_DELETE_ALLOW ?? '').split(':').map((s) => s.trim()).filter((s) => path.isAbsolute(s) && !s.split('/').includes('..'))) {
    const p = path.resolve(d);
    if (out.some((r) => r.path === p) || protectedPaths().some((x) => both(p).some((q) => q === x || inside(x, q) || (inside(q, x) && !holdsBuiltin(x))))) continue;
    out.push({ path: p, label: 'allowed by you' });
  }
  return out;
}

const builtinRoots = () =>
  [
    { path: path.join(paths.master, 'drafts'), label: 'drafts' },
    { path: paths.workspaces, label: 'workspaces' },
    { path: paths.uploads, label: 'uploads' },
    { path: paths.public, label: 'public' },
  ].map((r) => ({ ...r, path: path.resolve(r.path) }));
/** A protected path that holds one of the assistant's own workspace folders (UPA_HOME, master/, the home folder): only it, not what is in it, is protected. */
const holdsBuiltin = (p: string) => builtinRoots().some((r) => both(r.path).some((rp) => rp === p || inside(rp, p)));

/** Never deleted, nor anything that contains them; nor anything inside them (unless they hold a workspace folder, as master/ holds drafts/). */
export function protectedPaths(): string[] {
  const home = os.homedir();
  return [
    paths.home,
    paths.master,
    paths.memory,
    paths.workflows,
    path.join(paths.master, 'CLAUDE.md'),
    paths.state,
    path.join(paths.home, '.one'),
    path.join(paths.home, 'tool-data'),
    paths.skills,
    paths.skillsPlugin,
    paths.canvas,
    paths.userTools,
    trashRoot(),
    REPO,
    home,
    path.join(home, '.ssh'),
    path.join(home, '.claude'),
    path.join(home, '.codex'),
    path.join(home, '.gemini'),
    path.join(home, '.kriya-host'),
    '/',
  ].map((p) => path.resolve(p));
}

const inside = (child: string, parent: string) => child !== parent && child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);
const realOr = (p: string) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};
const both = (p: string) => [...new Set([path.resolve(p), realOr(p)])];

function rootOf(real: string) {
  return deleteRoots().find((r) => both(r.path).some((rp) => inside(real, rp))) ?? null;
}

export interface Target {
  path: string; // the real path that goes
  isDir: boolean;
  dev: number;
  ino: number;
  files: number;
  bytes: number;
  list: string[];
  more: boolean;
  root: string;
}

/** A path that may be deleted, with what it holds; or a DeleteError saying why not. */
export function checkTarget(raw: unknown): Target {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 4096 || raw.includes('\0')) throw new DeleteError('a path is a non-empty string');
  if (!path.isAbsolute(raw)) throw new DeleteError(`${raw}: give an absolute path`);
  if (raw.split(/[\\/]+/).includes('..')) throw new DeleteError(`${raw}: a path with ".." is refused; give the folder's own absolute path`);
  const lex = path.resolve(raw);
  let st: fs.Stats;
  try {
    st = fs.lstatSync(lex);
  } catch {
    throw new DeleteError(`${raw}: no such file or folder`, 404);
  }
  const real = path.join(realOr(path.dirname(lex)), path.basename(lex));
  if (st.isSymbolicLink()) {
    const dest = realOr(lex);
    if (!rootOf(dest)) throw new DeleteError(`${raw} is a symlink to ${dest}, outside the workspace: refused`, 403);
  }
  if (real !== lex && !rootOf(real)) throw new DeleteError(`${raw} resolves through a symlink to ${real}, outside the workspace: refused`, 403);
  const roots = deleteRoots().flatMap((r) => both(r.path));
  for (const pr of protectedPaths()) {
    for (const p of both(pr)) {
      if (real === p || inside(p, real) || (inside(real, p) && !holdsBuiltin(p))) throw new DeleteError(`${raw} is protected (outside the workspace: memory, state, tool-data, settings, skills and the canvas store are never deleted)`, 403);
    }
  }
  const root = rootOf(real);
  if (!root) {
    if (roots.includes(real)) throw new DeleteError(`${raw} is the workspace folder itself: delete what is in it instead`, 403);
    throw new DeleteError(`${raw} is outside the workspace (${deleteRoots().map((r) => r.path).join(', ')}): refused`, 403);
  }
  return { path: real, isDir: st.isDirectory(), dev: st.dev, ino: st.ino, root: root.path, ...summarize(real, st) };
}

/** Files (not folders) under a target, their total size and the first few names; never follows a symlink. */
function summarize(p: string, st: fs.Stats) {
  if (!st.isDirectory()) return { files: 1, bytes: st.isFile() ? st.size : 0, list: [path.basename(p)], more: false };
  let files = 0;
  let bytes = 0;
  let seen = 0;
  const list: string[] = [];
  const queue = [''];
  while (queue.length && seen < WALK_MAX) {
    const rel = queue.shift()!;
    let ents: fs.Dirent[];
    try {
      ents = fs.readdirSync(path.join(p, rel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      continue;
    }
    for (const e of ents) {
      if (++seen > WALK_MAX) break;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) queue.push(r);
      else {
        files++;
        if (list.length < LIST_MAX) list.push(r);
        try {
          if (e.isFile()) bytes += fs.lstatSync(path.join(p, r)).size;
        } catch {}
      }
    }
  }
  return { files, bytes, list, more: files > list.length || seen > WALK_MAX };
}

export const fmtSize = (b: number) => (b < 1024 ? `${b} B` : b < 1024 ** 2 ? `${(b / 1024).toFixed(1)} KB` : b < 1024 ** 3 ? `${(b / 1024 ** 2).toFixed(1)} MB` : `${(b / 1024 ** 3).toFixed(2)} GB`);
const fmtCount = (t: Target) => `${t.files}${t.more && t.files >= WALK_MAX ? '+' : ''} file${t.files === 1 ? '' : 's'}, ${fmtSize(t.bytes)}`;
const view = (t: Target) => ({ path: t.path, folder: t.isDir, files: t.files, bytes: t.bytes, size: fmtSize(t.bytes), list: t.list, more: t.more });

// ---------------------------------------------------------------- moving, as the right user

const sessionUser = () => {
  const u = process.env.UPA_SESSION_USER || '';
  return u && u !== os.userInfo().username ? u : '';
};
function run(cmd: string, args: string[]) {
  const c = asSessionUser(cmd, args, { PATH: defaultSystemPath() });
  execFileSync(c.file, c.args, { env: c.env, timeout: 10 * 60_000, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
}
/** Move src to dst (dst not there yet): as the session user when the server runs as another (its files are theirs). */
function move(src: string, dst: string) {
  if (sessionUser()) return run('mv', ['-T', '--', src, dst]);
  try {
    fs.renameSync(src, dst);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
    fs.cpSync(src, dst, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
    fs.rmSync(src, { recursive: true, force: true });
  }
}
function removeTree(dir: string) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {}
  if (fs.existsSync(dir) && sessionUser()) {
    try {
      run('rm', ['-rf', '--one-file-system', '--', dir]);
    } catch {}
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
}
/** A folder the session user can move things into (group-writable, setgid: the server's group, which they are in). */
function mkShared(dir: string) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o2775 });
  try {
    fs.chmodSync(dir, 0o2775);
  } catch {}
}

// ---------------------------------------------------------------- the server's own records

type Plan = { kind: 'canvas'; itemId: string; title: string; deleteFiles: boolean; targets: Target[]; kept: { path: string; reason: string }[] } | { kind: 'files'; paths: string[]; targets: Target[] };
type Result = { ok: boolean; status?: string; deleted: ReturnType<typeof view>[]; skipped: { path: string; reason: string }[]; item_deleted?: boolean; trash_id: string | null; restorable_until: string | null; error?: string };
type Pending = { approval: string; plan: Plan; at: string; done?: Result };
export interface TrashEntry {
  id: string;
  kind: 'canvas' | 'files';
  title: string;
  deletedAt: string;
  purgeAt: string;
  by: 'approval' | 'panel';
  item?: CanvasItem;
  files: { n: number; path: string; folder: boolean; files: number; bytes: number }[];
}

function readJson<T>(file: string): T[] {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(j) ? j : [];
  } catch {
    return [];
  }
}
function writeJson(file: string, l: unknown[]) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  atomicWrite(file, JSON.stringify(l, null, 2), 0o600);
}
const readPending = () => readJson<Pending>(pendingFile());
const writePending = (l: Pending[]) => writeJson(pendingFile(), l.slice(-200));
const readTrash = () => readJson<TrashEntry>(trashFile());
const writeTrash = (l: TrashEntry[]) => writeJson(trashFile(), l);

// ---------------------------------------------------------------- plans

/** What deleting a canvas item takes: the item and its stored versions, and with deleteFiles the files it was published from (inside the workspace). */
export function canvasPlan(itemId: string, deleteFiles: boolean): Extract<Plan, { kind: 'canvas' }> {
  const item = canvas.getItem(itemId);
  const sources = [...new Set(item.versions.map((v) => v.source).filter((s): s is string => typeof s === 'string' && !!s))];
  const targets: Target[] = [];
  const kept: { path: string; reason: string }[] = [];
  for (const s of sources) {
    if (!deleteFiles) {
      if (fs.existsSync(s)) kept.push({ path: s, reason: 'kept: "also delete its files" is off' });
      continue;
    }
    try {
      const t = checkTarget(s);
      // A source inside another one goes with it.
      if (!targets.some((x) => x.path === t.path || inside(t.path, x.path))) targets.push(t);
    } catch (e) {
      if ((e as DeleteError).status !== 404) kept.push({ path: s, reason: `kept: ${(e as Error).message}` });
    }
  }
  return { kind: 'canvas', itemId: item.id, title: item.title, deleteFiles, targets: targets.filter((t) => !targets.some((x) => inside(t.path, x.path))), kept };
}

/** For the panel's confirmation: the item, what of its files would go and what stays. */
export function canvasPlanView(itemId: string) {
  const item = canvas.getItem(itemId);
  const plan = canvasPlan(itemId, true);
  return { item: { id: item.id, title: item.title, kind: item.kind, versions: item.versions.length }, files: plan.targets.map(view), kept: plan.kept, trashDays: TRASH_DAYS };
}

function targetLines(t: Target) {
  return [`${t.path} (${t.isDir ? 'folder, ' : ''}${fmtCount(t)})`, ...t.list.map((f) => `  · ${f}`), ...(t.more ? ['  · …'] : [])];
}

// ---------------------------------------------------------------- the verbs

const ASKED = 'Nothing is deleted until the user approves; then exactly what the card lists goes, by itself. Tell the user what you asked and end your turn; when the approval arrives, call this verb again with the same arguments and approval_id for the result.';

export function canvasDelete(a: { item_id: string; delete_files: boolean; approval_id?: string }) {
  if (a.approval_id) return followUp(a.approval_id, (p) => p.kind === 'canvas' && p.itemId === a.item_id && p.deleteFiles === a.delete_files);
  const item = canvas.getItem(a.item_id);
  const plan = canvasPlan(item.id, a.delete_files);
  const versions = item.kind === 'tool' ? '' : ` (${item.versions.length} stored version${item.versions.length === 1 ? '' : 's'})`;
  const details = [
    `Canvas item ${item.id} “${item.title}”${versions} is removed.`,
    ...(plan.targets.length ? ['', 'Its files go too:', ...plan.targets.flatMap(targetLines)] : a.delete_files ? ['', 'It has no files of its own in the workspace to delete.'] : []),
    ...(plan.kept.length ? ['', ...plan.kept.map((k) => `${k.path}: ${k.reason}`)] : []),
    '',
    `Recoverable for ${TRASH_DAYS} days (Recently deleted, in the canvas ⋯ menu).`,
  ].join('\n');
  const title = `Delete “${item.title.length > 60 ? `${item.title.slice(0, 60)}…` : item.title}”${plan.targets.length ? ' and its files' : ''}`;
  const r = canvas.requestApproval({ title, details, ...(item.closed ? {} : { item_id: item.id }) });
  writePending([...readPending(), { approval: r.approval_id, plan, at: now() }]);
  return { ok: true, approval_id: r.approval_id, status: 'pending', item_id: item.id, files: plan.targets.map(view), kept: plan.kept, note: ASKED };
}

const keyOf = (l: string[]) => [...new Set(l.map((p) => path.resolve(p)))].sort().join('\n');

export function filesDelete(a: { paths: string[]; approval_id?: string }) {
  if (!Array.isArray(a.paths) || !a.paths.length) throw new DeleteError('paths: one or more absolute paths');
  if (a.paths.length > MAX_PATHS) throw new DeleteError(`at most ${MAX_PATHS} paths at a time`);
  if (a.approval_id) return followUp(a.approval_id, (p) => p.kind === 'files' && keyOf(p.paths) === keyOf(a.paths));
  // Every path is checked first: one refused refuses the request (nothing is asked).
  const targets: Target[] = [];
  const bad: string[] = [];
  for (const p of a.paths) {
    try {
      const t = checkTarget(p);
      if (!targets.some((x) => x.path === t.path)) targets.push(t);
    } catch (e) {
      bad.push((e as Error).message);
    }
  }
  if (bad.length) throw new DeleteError(`refused, nothing asked: ${bad.join('; ')}`, 403);
  const top = targets.filter((t) => !targets.some((x) => inside(t.path, x.path)));
  const plan: Plan = { kind: 'files', paths: a.paths.map((p) => path.resolve(p)), targets: top };
  const files = top.reduce((n, t) => n + t.files, 0);
  const bytes = top.reduce((n, t) => n + t.bytes, 0);
  const title = top.length === 1 ? `Delete ${path.basename(top[0]!.path)}${top[0]!.isDir ? ' (folder)' : ''}` : `Delete ${top.length} files and folders`;
  const details = [`${top.length === 1 ? 'This goes' : 'These go'} (${files} file${files === 1 ? '' : 's'}, ${fmtSize(bytes)} in all):`, ...top.flatMap(targetLines), '', `Recoverable for ${TRASH_DAYS} days (Recently deleted, in the canvas ⋯ menu).`].join('\n');
  const r = canvas.requestApproval({ title, details, list: top.map((t) => ({ label: t.path, detail: `${t.isDir ? 'folder, ' : ''}${fmtCount(t)}${t.list.length && t.isDir ? `: ${t.list.slice(0, 4).join(', ')}${t.files > 4 ? ', …' : ''}` : ''}` })) });
  writePending([...readPending(), { approval: r.approval_id, plan, at: now() }]);
  return { ok: true, approval_id: r.approval_id, status: 'pending', files: top.map(view), note: ASKED };
}

function followUp(approvalId: string, same: (p: Plan) => boolean): Result | { ok: false; status: string; note: string } {
  const p = readPending().find((x) => x.approval === approvalId);
  if (!p) throw new DeleteError(`no delete waits on approval ${approvalId}: call without approval_id to ask the user`, 404);
  if (!same(p.plan)) throw new DeleteError(`approval ${approvalId} is for another delete: it deletes only what its card listed`, 409);
  if (p.done) return p.done;
  const a = canvas.getApproval(approvalId);
  if (a.status === 'pending') return { ok: false, status: 'pending', note: 'the user has not decided yet: end your turn' };
  onDecided(a);
  return readPending().find((x) => x.approval === approvalId)?.done ?? { ok: false, status: a.status, deleted: [], skipped: [], trash_id: null, restorable_until: null };
}

/** An approval was decided: carry out the delete that waited on it (approved), or record the decision. */
export function onDecided(approval: { id: string; status: string; unticked?: number[] }) {
  if (approval.status === 'pending') return;
  const l = readPending();
  const p = l.find((x) => x.approval === approval.id && !x.done);
  if (!p) return;
  // Recorded before anything moves: a second event for the same approval never runs it twice.
  p.done = { ok: false, status: 'running', deleted: [], skipped: [], trash_id: null, restorable_until: null };
  writePending(l);
  let done: Result;
  if (approval.status !== 'approved') done = { ok: false, status: approval.status, deleted: [], skipped: [], trash_id: null, restorable_until: null };
  else {
    const left = new Set(p.plan.kind === 'files' ? approval.unticked ?? [] : []);
    try {
      done = execute(p.plan, 'approval', left);
    } catch (e) {
      done = { ok: false, status: 'failed', error: (e as Error).message, deleted: [], skipped: [], trash_id: null, restorable_until: null };
    }
  }
  const l2 = readPending();
  const p2 = l2.find((x) => x.approval === approval.id);
  if (p2) p2.done = done;
  writePending(l2);
  if (approval.status === 'approved') enqueue('delete', `Done after approval ${approval.id}: ${resultLine(p.plan, done)}`);
}

function resultLine(plan: Plan, r: Result) {
  const what = [r.item_deleted ? `canvas item ${plan.kind === 'canvas' ? `${plan.itemId} “${plan.title}”` : ''} removed` : '', r.deleted.length ? `moved to the trash: ${r.deleted.map((d) => d.path).join(', ')}` : '', r.skipped.length ? `NOT deleted: ${r.skipped.map((s) => `${s.path} (${s.reason})`).join('; ')}` : ''].filter(Boolean).join('; ');
  return r.ok ? `${what || 'nothing to delete'}${r.trash_id ? ` (restorable until ${r.restorable_until?.slice(0, 10)}, trash ${r.trash_id})` : ''}` : `failed: ${r.error ?? r.status}`;
}

bus.on('event', (e: any) => {
  if (e?.type !== 'approval' || !e.approval || e.approval.status === 'pending') return;
  try {
    onDecided(e.approval);
  } catch (err) {
    console.error(`deletes: approval ${e.approval?.id}: ${(err as Error).message}`);
  }
});

// ---------------------------------------------------------------- doing it

/** Moves exactly the plan's targets (each checked again: still the same file, still inside the workspace) and the canvas item to a new trash entry. */
function execute(plan: Plan, by: TrashEntry['by'], unticked = new Set<number>()): Result {
  const id = newId('t');
  const dir = path.join(trashRoot(), id);
  mkShared(trashRoot());
  mkShared(dir);
  const deleted: Result['deleted'] = [];
  const skipped: Result['skipped'] = [];
  const entry: TrashEntry = { id, kind: plan.kind, title: '', deletedAt: now(), purgeAt: new Date(Date.now() + TRASH_DAYS * DAY).toISOString(), by, files: [] };
  let itemDeleted = false;
  if (plan.kind === 'canvas') {
    const item = store.state.canvas.items.find((i) => i.id === plan.itemId);
    if (item) {
      for (const v of item.versions) stopApp(`canvas-${item.id}-v${v.n}`);
      const cdir = path.join(paths.canvas, item.id);
      if (fs.existsSync(cdir)) fs.renameSync(cdir, path.join(dir, 'canvas'));
      store.update((s) => {
        s.canvas.items = s.canvas.items.filter((i) => i.id !== item.id);
        if (s.canvas.focus === item.id) s.canvas.focus = s.canvas.items.filter((i) => !i.closed).at(-1)?.id ?? null;
      });
      entry.item = { ...item, approvalId: null };
      itemDeleted = true;
      canvas.publishCanvas();
    } else skipped.push({ path: `canvas item ${plan.itemId}`, reason: 'already gone' });
    entry.title = plan.title;
  }
  mkShared(path.join(dir, 'files'));
  plan.targets.forEach((t, i) => {
    if (unticked.has(i)) return void skipped.push({ path: t.path, reason: 'unticked on the card' });
    let now_: Target;
    try {
      now_ = checkTarget(t.path);
    } catch (e) {
      return void skipped.push({ path: t.path, reason: (e as Error).message });
    }
    if (now_.path !== t.path || now_.dev !== t.dev || now_.ino !== t.ino) return void skipped.push({ path: t.path, reason: 'it changed since the card was shown (not the same file or folder)' });
    try {
      const n = entry.files.length;
      move(t.path, path.join(dir, 'files', String(n)));
      entry.files.push({ n, path: t.path, folder: t.isDir, files: t.files, bytes: t.bytes });
      deleted.push(view(t));
    } catch (e) {
      skipped.push({ path: t.path, reason: `could not move it: ${String((e as Error).message).split('\n')[0].slice(0, 200)}` });
    }
  });
  if (plan.kind === 'files') entry.title = entry.files.map((f) => path.basename(f.path)).join(', ');
  if (!itemDeleted && !entry.files.length) {
    removeTree(dir);
    return { ok: true, deleted, skipped, item_deleted: false, trash_id: null, restorable_until: null };
  }
  writeTrash([...readTrash(), entry]);
  bus.publish({ type: 'trash' });
  return { ok: true, deleted, skipped, item_deleted: itemDeleted, trash_id: id, restorable_until: entry.purgeAt };
}

/** The panel's Delete (the user's own click is the approval): the item now, and its workspace files with deleteFiles. */
export function deleteFromPanel(itemId: string, deleteFiles: boolean) {
  const plan = canvasPlan(itemId, deleteFiles);
  const r = execute(plan, 'panel');
  const line = resultLine(plan, r);
  store.postChat('event', `Deleted “${plan.title}”${r.deleted.length ? ' and its files' : ''}${r.trash_id ? ` (Recently deleted keeps it ${TRASH_DAYS} days)` : ''}`, { kind: 'deleted', trashId: r.trash_id });
  enqueue('panel', `The user deleted a canvas item in the panel: ${line}`);
  return r;
}

// ---------------------------------------------------------------- the trash

export function trashList() {
  return readTrash().map((e) => ({ id: e.id, kind: e.kind, title: e.title, deletedAt: e.deletedAt, purgeAt: e.purgeAt, by: e.by, itemId: e.item?.id ?? null, paths: e.files.map((f) => f.path), files: e.files.reduce((n, f) => n + f.files, 0), bytes: e.files.reduce((n, f) => n + f.bytes, 0), dir: path.join(trashRoot(), e.id) }));
}

/** Put a trash entry back where it was: refused, with nothing moved, when something is in the way. */
export function restore(id: string) {
  const l = readTrash();
  const e = l.find((x) => x.id === id);
  if (!e) throw new DeleteError(`nothing in the trash with id ${id}`, 404);
  const dir = path.join(trashRoot(), e.id);
  if (e.item && store.state.canvas.items.some((i) => i.id === e.item!.id)) throw new DeleteError(`canvas item ${e.item.id} is already on the canvas`, 409);
  if (e.item && fs.existsSync(path.join(paths.canvas, e.item.id))) throw new DeleteError(`canvas/${e.item.id} already exists`, 409);
  for (const f of e.files) {
    if (fs.existsSync(f.path) || isLink(f.path)) throw new DeleteError(`${f.path} already exists: move it away first, then restore`, 409);
    const parent = path.dirname(f.path);
    if (!fs.existsSync(parent)) throw new DeleteError(`${parent} is gone: make it again first, then restore`, 409);
    // Back only inside the workspace, and not through a symlink planted since.
    const real = path.join(realOr(parent), path.basename(f.path));
    if (real !== f.path || !rootOf(real)) throw new DeleteError(`${f.path} now resolves outside the workspace: refused`, 403);
  }
  for (const f of e.files) move(path.join(dir, 'files', String(f.n)), f.path);
  if (e.item) {
    const cdir = path.join(dir, 'canvas');
    if (fs.existsSync(cdir)) {
      fs.mkdirSync(paths.canvas, { recursive: true });
      fs.renameSync(cdir, path.join(paths.canvas, e.item.id));
    }
    const item = { ...e.item, closed: false, approvalId: null };
    store.update((s) => {
      s.canvas.items.push(item);
      s.canvas.focus = item.id;
    });
    canvas.publishCanvas();
  }
  writeTrash(readTrash().filter((x) => x.id !== e.id));
  removeTree(dir);
  bus.publish({ type: 'trash' });
  enqueue('panel', `The user restored “${e.title}” from Recently deleted${e.item ? ` (canvas item ${e.item.id} is back)` : ''}${e.files.length ? `: ${e.files.map((f) => f.path).join(', ')}` : ''}.`);
  return { ok: true, id: e.id, item_id: e.item?.id ?? null, paths: e.files.map((f) => f.path) };
}
const isLink = (p: string) => {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};

/** Remove the trash entries past their 7 days; returns their ids. */
export function purgeTrash(at = Date.now()): string[] {
  const l = readTrash();
  const old = l.filter((e) => Date.parse(e.purgeAt) <= at);
  if (!old.length) return [];
  for (const e of old) removeTree(path.join(trashRoot(), e.id));
  writeTrash(readTrash().filter((x) => !old.some((o) => o.id === x.id)));
  bus.publish({ type: 'trash' });
  return old.map((e) => e.id);
}

let timer: NodeJS.Timeout | null = null;
/** Boot: purge now, then hourly. */
export function startTrashPurge() {
  const tick = () => {
    try {
      const gone = purgeTrash();
      if (gone.length) console.log(`trash: purged ${gone.length} entr${gone.length === 1 ? 'y' : 'ies'} past ${TRASH_DAYS} days`);
    } catch (e) {
      console.error(`trash: ${(e as Error).message}`);
    }
  };
  tick();
  timer ??= setInterval(tick, 60 * 60_000);
  timer.unref?.();
}
