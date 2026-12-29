import fs from 'node:fs';
import path from 'node:path';
import { config, paths } from './config.ts';
import { hardenedGitArgs, scrubbedEnv } from './safeenv.ts';
import { run, TIERS } from './toolguard.ts';
import type { Tool } from './tools.ts';

// The files of a Live review (livereview.ts): what of an app is code and what is data, the copy of both, the history of the
// changes, and the one step that puts a version into the real app.
//
//   - The history is a git folder of Kriya's own beside the files: neither the worker nor the copy can reach it.
//   - `put` is all or nothing: the version before is backed up, a journal is written, and only then a file is touched. When it
//     was cut off, `mend` (at Kriya's start, before anything runs) puts the version before back.

export class CopyError extends Error {}

/** Never code, whatever a .gitignore says (toolguard.ts keeps the same out of an app's own history). */
const NOT_CODE = ['/state/', '/data/', 'node_modules/', '.venv/', 'venv/', '__pycache__/', '*.log', '.env', '.env.*', '.kriya-new-*'];
const MAX_CODE = 60 * 1024 * 1024;
const MAX_DATA = 2 * 1024 ** 3;
/** The worker's own step for data in another form: it never becomes part of the app. */
export const MIGRATE = 'migrate.mjs';

const exists = (p: string) => !!fs.lstatSync(p, { throwIfNoEntry: false });
const cp = async (from: string, to: string) => {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  await fs.promises.cp(from, to, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true, force: true });
};

// ---------------------------------------------------------------- the history

export class History {
  readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
  }
  /** git for the files in `tree`; each place has an index of its own. */
  async git(tree: string, index: string, args: string[], ok = [0]): Promise<{ out: string; status: number }> {
    const env = { ...scrubbedEnv(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_DIR: this.dir, GIT_WORK_TREE: tree, GIT_INDEX_FILE: path.join(this.dir, `${index}.index`) };
    const r = await run('git', [...hardenedGitArgs(), '-c', 'user.name=Kriya', '-c', 'user.email=kriya@localhost', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-c', 'core.quotepath=false', '-c', 'core.symlinks=true', '-C', tree, ...args], env, 120_000);
    if (r.status === null || !ok.includes(r.status)) throw new CopyError(`git ${args[0]}: ${(r.stderr || r.error?.message || `exit ${r.status}`).trim().slice(0, 300)}`);
    return { out: r.stdout, status: r.status };
  }
  async init(tree: string) {
    fs.mkdirSync(this.dir, { recursive: true });
    await this.git(tree, 'work', ['init', '-q']);
    fs.mkdirSync(path.join(this.dir, 'info'), { recursive: true });
    fs.writeFileSync(path.join(this.dir, 'info', 'exclude'), `${NOT_CODE.join('\n')}\n`);
  }
  /** The code in a folder as it is now, as a tree of the history. */
  async treeOf(dir: string): Promise<string> {
    const ix = `look-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      await this.git(dir, ix, ['add', '-A', '.']);
      return (await this.git(dir, ix, ['write-tree'])).out.trim();
    } finally {
      fs.rmSync(path.join(this.dir, `${ix}.index`), { force: true });
    }
  }
  /** Commits what is in work/ now; null: nothing is different. */
  async commit(work: string, message: string): Promise<string | null> {
    await this.git(work, 'work', ['add', '-A', '.']);
    const has = (await this.git(work, 'work', ['rev-parse', '-q', '--verify', 'HEAD'], [0, 1])).status === 0;
    if (has && (await this.git(work, 'work', ['diff', '--cached', '--quiet'], [0, 1])).status === 0) return null;
    await this.git(work, 'work', ['commit', '-q', '--no-verify', '--allow-empty', '-m', message]);
    return this.head(work);
  }
  head = async (work: string) => (await this.git(work, 'work', ['rev-parse', 'HEAD'])).out.trim();
  /** A tree as a commit after `parent`, beside the line of changes. */
  commitTree = async (work: string, tree: string, parent: string) => (await this.git(work, 'work', ['commit-tree', tree, '-p', parent, '-m', 'the app as it is now'])).out.trim();
  treeAt = async (work: string, rev: string) => (await this.git(work, 'work', ['rev-parse', `${rev}^{tree}`])).out.trim();
  /** work/ as it was at the last change: whatever was half done is gone. */
  async clean(work: string) {
    await this.git(work, 'work', ['reset', '-q', '--hard', 'HEAD']);
    await this.git(work, 'work', ['clean', '-q', '-ffdx']);
  }
  /** The code of a version into a folder that also has data: only code is written and removed. */
  async checkout(dir: string, index: string, rev: string) {
    fs.mkdirSync(dir, { recursive: true });
    await this.git(dir, index, ['read-tree', '--reset', '-u', rev]);
    await this.git(dir, index, ['checkout-index', '-a', '-f']); // also what the running app wrote over
  }
  async changed(work: string, a: string, b: string): Promise<{ file: string; gone: boolean }[]> {
    const t = (await this.git(work, 'work', ['diff', '--no-renames', '--name-status', '-z', a, b])).out.split('\0').filter(Boolean);
    const out: { file: string; gone: boolean }[] = [];
    for (let i = 0; i + 1 < t.length; i += 2) out.push({ file: t[i + 1]!, gone: t[i] === 'D' });
    return out;
  }
  private conflicts = async (work: string) => (await this.git(work, 'work', ['diff', '--name-only', '--diff-filter=U', '-z'])).out.split('\0').filter(Boolean);

  /** Takes commits back, the newest first, in work/ (not committed). Null: done, else the files that do not fit; work/ is then as before. */
  async revert(work: string, revs: string[]): Promise<{ rev: string; files: string[] } | null> {
    for (const rev of revs) {
      const r = await this.git(work, 'work', ['revert', '--no-commit', rev], [0, 1, 128]);
      if (r.status === 0) continue;
      const files = await this.conflicts(work);
      await this.settle(work);
      return { rev, files };
    }
    return null;
  }
  /** Brings a version made beside the changes in (three-way). Null: done, else the files that do not fit. */
  async bringIn(work: string, rev: string): Promise<string[] | null> {
    const r = await this.git(work, 'work', ['cherry-pick', '--no-commit', rev], [0, 1, 128]);
    if (r.status === 0) return null;
    const files = await this.conflicts(work);
    await this.settle(work);
    return files.length ? files : ['the app'];
  }
  private async settle(work: string) {
    for (const f of ['REVERT_HEAD', 'CHERRY_PICK_HEAD', 'MERGE_MSG', 'sequencer']) fs.rmSync(path.join(this.dir, f), { recursive: true, force: true });
    await this.clean(work);
  }

  /**
   * What goes when a change is taken back: itself alone when that is clean, else the fewest later ones that make it clean.
   * `line`: the changes that are in now, the oldest first. work/ is left as it was.
   */
  async undoPlan(work: string, line: { id: string; rev: string }[], id: string): Promise<string[]> {
    const at = line.findIndex((c) => c.id === id);
    if (at < 0) throw new CopyError('This change is not in the copy any more.');
    const later = line.slice(at + 1);
    const goes = new Set([id]);
    const tryIt = async (ids: Set<string>) => {
      const bad = await this.revert(work, line.filter((c) => ids.has(c.id)).map((c) => c.rev).reverse());
      if (!bad) await this.settle(work);
      return bad;
    };
    for (;;) {
      if (!(await tryIt(goes))) return line.filter((c) => goes.has(c.id)).map((c) => c.id);
      const rest = later.filter((c) => !goes.has(c.id));
      if (!rest.length) throw new CopyError('This change can’t be taken back by itself. Say what you want instead.');
      let found = '';
      for (const c of rest) if (!(await tryIt(new Set([...goes, c.id])))) (found = c.id);
      goes.add(found || rest.at(-1)!.id);
    }
  }
}

// ---------------------------------------------------------------- the copy

export interface Source {
  kind: 'tool' | 'web';
  /** A tool's slug; of a web app its item on the canvas. */
  slug: string;
  /** The app's folder. */
  root: string;
}
/** Where the app's folder is in the home of a copy. */
export const place = (s: Source) => (s.kind === 'tool' ? path.join('tools', s.slug) : 'app');
/** Its data that is not in its folder: here → in the home of a copy. */
const besides = (s: Source): [string, string][] =>
  s.kind === 'web'
    ? [[path.join(paths.home, 'app-data', s.slug), 'app-data']]
    : [[path.join(paths.home, 'tool-data', s.slug), path.join('tool-data', s.slug)], ...(config.sharedDir ? [[path.join(config.sharedDir, s.slug), path.join('shared', s.slug)] as [string, string]] : [])];
/** The folders that hold only data: the real one, and the same in the home of a copy. */
export const dataFolders = (s: Source, home: string) => [...(s.kind === 'tool' ? (['state', 'data'].map((d) => [path.join(s.root, d), path.join(place(s), d)]) as [string, string][]) : []), ...besides(s)].map(([at, rel]) => ({ at, from: path.join(home, rel) }));

/** Every link in it has to stay in it: a copy must not lead to the real files. Null: fine. */
function strayLink(root: string): string | null {
  const real = fs.realpathSync(root);
  let bad: string | null = null;
  let n = 0;
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (bad || ++n > 200_000) return;
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) {
        const to = path.resolve(d, fs.readlinkSync(p));
        if (path.isAbsolute(fs.readlinkSync(p)) || (to !== real && !to.startsWith(real + path.sep))) bad = path.relative(real, p);
      } else if (e.isDirectory() && e.name !== '.git') walk(p);
      else if (!e.isDirectory() && !e.isFile()) bad = path.relative(real, p);
    }
  };
  walk(real);
  return bad;
}
function sizeOf(p: string, max: number): number {
  let n = 0;
  const walk = (x: string) => {
    const st = fs.lstatSync(x, { throwIfNoEntry: false });
    if (!st || n > max) return;
    if (st.isDirectory()) for (const k of fs.readdirSync(x)) walk(path.join(x, k));
    else n += st.size;
  };
  walk(p);
  return n;
}
/** Can it be copied? The reason in plain words, else null. */
export function whyNoCopy(s: Source): string | null {
  if (!exists(s.root)) return 'The app’s folder is not there.';
  if (fs.lstatSync(s.root).isSymbolicLink()) return 'The app’s folder is only a link to another place, so a copy could reach the real app.';
  const l = strayLink(s.root);
  if (l) return `The app’s folder leads to a place outside it (${l}), so a copy could reach real files.`;
  if ([s.root, ...besides(s).map(([p]) => p)].reduce((n, p) => n + sizeOf(p, MAX_DATA), 0) > MAX_DATA) return 'The app and its data are larger than 2 GB, too much to copy.';
  return null;
}

/** All of the app but its code, as it is this moment, into a home of a copy. The databases whole (toolguard.ts). */
export async function copyData(h: History, s: Source, home: string, tmp: string) {
  const to = path.join(home, place(s));
  fs.mkdirSync(to, { recursive: true });
  if (s.kind === 'tool') {
    const tool = { slug: s.slug, dir: s.root, data: 'sqlite' } as Tool;
    fs.rmSync(tmp, { recursive: true, force: true });
    for (const t of ['files', 'sqlite']) if (await TIERS[t]!.snapshot(tool, path.join(tmp, t))) await TIERS[t]!.restore({ ...tool, dir: to }, path.join(tmp, t));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const others = (await h.git(s.root, 'none', ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'])).out.split('\0').filter(Boolean);
  for (const o of others) {
    const top = o.split('/')[0]!;
    if (['state', 'data', '.git'].includes(top) || /(^|\/)\.env(\.|$)/.test(o.replace(/\/$/, '')) || /\.log$/.test(o)) continue;
    await cp(path.join(s.root, o), path.join(to, o));
  }
  for (const [from, rel] of besides(s)) {
    fs.mkdirSync(path.join(home, path.dirname(rel)), { recursive: true });
    if (exists(from) && !strayLink(from)) await cp(from, path.join(home, rel));
  }
}
/** The code of the real app into work/, and the first commit. */
export async function copyCode(h: History, s: Source, work: string): Promise<string> {
  fs.mkdirSync(work, { recursive: true });
  await h.init(work);
  const tree = await h.treeOf(s.root);
  const size = (await h.git(s.root, 'none', ['ls-tree', '-r', '-l', tree])).out.split('\n').reduce((n, l) => n + (Number(l.split(/\s+/)[3]) || 0), 0);
  if (size > MAX_CODE) throw new CopyError('The app’s code is larger than 60 MB, too much for a review.');
  const first = (await h.git(work, 'work', ['commit-tree', tree, '-m', 'the app as it was'])).out.trim();
  await h.git(work, 'work', ['update-ref', 'HEAD', first]);
  await h.clean(work);
  return first;
}

// ---------------------------------------------------------------- what a review may not change

/** Of the manifest: how it looks and starts. What it may use (secrets, services, addresses, workers, MCP) stays the real one's. */
const FREE = ['name', 'version', 'description', 'summary', 'window'];
/** Puts protected parts back. → what the worker had wanted to change there, in plain words. */
export function protect(work: string, before: Record<string, string | null>): string[] {
  const out: string[] = [];
  const m0 = before['manifest.json'];
  if (m0) {
    const old = JSON.parse(m0);
    const f = path.join(work, 'manifest.json');
    let now: any;
    try {
      now = JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch {
      throw new CopyError('manifest.json is not proper JSON any more.');
    }
    const next = { ...old };
    for (const k of FREE) if (k in now) next[k] = now[k];
    for (const k of ['start', 'static']) {
      const v = now.app?.[k];
      if (old.app?.[k] && typeof v === 'string' && !path.isAbsolute(v) && !v.split(/[\\/]/).includes('..')) next.app = { ...next.app, [k]: v };
    }
    const odd = [...new Set([...Object.keys(old), ...Object.keys(now)])].filter((k) => JSON.stringify(next[k]) !== JSON.stringify(now[k]));
    if (odd.length) {
      out.push(...odd);
      fs.writeFileSync(f, `${JSON.stringify(next, null, 2)}\n`);
    }
  }
  for (const f of ['app.json', '.gitignore', '.gitattributes']) {
    const p = path.join(work, f);
    const now = exists(p) ? fs.readFileSync(p, 'utf8') : null;
    if (now === (before[f] ?? null)) continue;
    out.push(f);
    if (before[f] == null) fs.rmSync(p, { force: true });
    else fs.writeFileSync(p, before[f]!);
  }
  const l = strayLink(work);
  if (l) throw new CopyError(`${l} leads out of the app’s folder.`);
  return out;
}
export const guarded = (dir: string) => Object.fromEntries(['manifest.json', 'app.json', '.gitignore', '.gitattributes'].map((f) => [f, exists(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8') : null]));

// ---------------------------------------------------------------- into the real app, all or nothing

interface Journal {
  root: string;
  /** For whoever mends: what else has to go back (a web app's version on the canvas). */
  note?: unknown;
  backup: string;
  /** Files as they were are in backup/code; `added`: there was none. */
  files: string[];
  added: string[];
  /** Whole folders of data that are replaced: as they were they are in backup/data/<n>. */
  data: { at: string; from: string }[];
}
export const _test: { step: ((name: string) => void) | null } = { step: null };
const step = (n: string) => _test.step?.(n);

function sync(p: string) {
  try {
    const fd = fs.openSync(p, 'r');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
  } catch {} // Windows: no folder can be opened so
}
function write(from: string, to: string) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const t = path.join(path.dirname(to), `.kriya-new-${path.basename(to)}`);
  fs.rmSync(t, { force: true });
  if (fs.lstatSync(from).isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(from), t);
  else fs.copyFileSync(from, t), fs.chmodSync(t, fs.statSync(from).mode & 0o777), sync(t);
  fs.renameSync(t, to);
}
function move(from: string, to: string) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try {
    fs.renameSync(from, to);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
    const part = `${to}.kriya-new-part`;
    fs.rmSync(part, { recursive: true, force: true });
    fs.cpSync(from, part, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
    fs.renameSync(part, to);
    fs.rmSync(from, { recursive: true, force: true });
  }
}
/** A path of the history, never one that leads out of the app. */
function safe(root: string, f: string) {
  const p = path.join(root, f);
  if (!p.startsWith(root + path.sep) || f.split('/').includes('.git')) throw new CopyError(`${f} is no file of the app.`);
  for (let d = path.dirname(p); d !== root; d = path.dirname(d)) if (fs.lstatSync(d, { throwIfNoEntry: false })?.isSymbolicLink()) throw new CopyError(`${f} lies behind a link.`);
  return p;
}

export interface Put {
  root: string;
  /** Where the new files are. */
  from: string;
  files: { file: string; gone: boolean }[];
  data?: { at: string; from: string }[];
  backup: string;
  journal: string;
  note?: unknown;
  /** The app's own check with the new version in place; what is wrong, or null. */
  check: () => Promise<string | null>;
  /** What else goes back when it is put back (mend). */
  back?: (note: any) => void;
}
/** The new version is in and works, or the one before is there as it was, and this throws. */
export async function put(p: Put) {
  const files = p.files.map((f) => f.file);
  const j: Journal = { root: p.root, backup: p.backup, files, added: [], data: p.data ?? [], note: p.note };
  for (const { file } of p.files) {
    const real = safe(p.root, file);
    if (!exists(real)) j.added.push(file);
    else write(real, path.join(p.backup, 'code', file));
  }
  sync(p.backup);
  step('backed-up');
  fs.writeFileSync(`${p.journal}.part`, JSON.stringify(j));
  sync(`${p.journal}.part`);
  fs.renameSync(`${p.journal}.part`, p.journal);
  sync(path.dirname(p.journal));
  step('journal');
  let wrong: string | null;
  try {
    for (const { file, gone } of p.files) {
      if (gone) fs.rmSync(safe(p.root, file), { force: true });
      else write(path.join(p.from, file), safe(p.root, file));
      step(`file ${file}`);
    }
    j.data.forEach((d, i) => {
      if (exists(d.at)) move(d.at, path.join(p.backup, 'data', String(i)));
      step(`data-out ${i}`);
      if (exists(d.from)) move(d.from, d.at);
      step(`data-in ${i}`);
    });
    sync(p.root);
    wrong = await p.check();
    step('checked');
  } catch (e) {
    mend(p.journal, p.back);
    throw e;
  }
  if (wrong) {
    mend(p.journal, p.back);
    throw new CopyError(wrong);
  }
  fs.rmSync(p.journal, { force: true });
  sync(path.dirname(p.journal));
  step('done');
}
/** Puts the version before back when a step was cut off. True: there was something to mend. May itself be cut off and done again. */
export function mend(journal: string, more?: (note: any) => void): boolean {
  fs.rmSync(`${journal}.part`, { force: true });
  if (!exists(journal)) return false;
  const j = JSON.parse(fs.readFileSync(journal, 'utf8')) as Journal;
  j.data.forEach((d, i) => {
    const old = path.join(j.backup, 'data', String(i));
    if (!exists(old)) return;
    fs.rmSync(d.at, { recursive: true, force: true });
    move(old, d.at);
  });
  for (const f of j.files) {
    const real = safe(j.root, f);
    fs.rmSync(path.join(path.dirname(real), `.kriya-new-${path.basename(real)}`), { force: true });
    if (j.added.includes(f)) fs.rmSync(real, { force: true });
    else write(path.join(j.backup, 'code', f), real);
  }
  sync(j.root);
  more?.(j.note);
  fs.rmSync(journal, { force: true });
  return true;
}
