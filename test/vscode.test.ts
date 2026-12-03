import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { tmpDir } from './harness.ts';

// VS Code on the canvas (server/vscode.ts, T-VSC): the folders it may open (an allow-list: /shared, the assistant's
// drafts, micro apps, canvas pages; never the server's state or settings), how code_diff picks its base in a git
// repository (auto, HEAD, last-commit, branch-point, today, a ref), a canvas page's folder against its previous
// version, a folder with neither (said plainly), the command queue the built-in extension polls, the verbs and when
// they are listed, and the idle stop of its backend.

const HOME = tmpDir('upa-vscode-');
const SHARED = tmpDir('upa-vscode-shared-');
const OUTSIDE = tmpDir('upa-vscode-outside-');
const CS = tmpDir('upa-vscode-cs-'); // a stand-in code-server release (only its files are looked at here)
process.env.UPA_HOME = HOME;
process.env.UPA_SHARED_DIR = SHARED;
process.env.UPA_FILE_ROOTS = SHARED;
process.env.UPA_TOOLS = 'vscode';
process.env.KRIYA_CODE_SERVER_DIR = CS;
process.env.UPA_VSCODE_WAIT_MS = '300';
fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
fs.mkdirSync(path.join(HOME, '.one'), { recursive: true });
fs.writeFileSync(path.join(HOME, '.one', 'secrets.json'), '{}');
fs.mkdirSync(path.join(HOME, 'master', 'drafts', 'site'), { recursive: true });
fs.mkdirSync(path.join(HOME, 'tools', 'habit-tracker', 'app'), { recursive: true });

const vs = await import('../server/vscode.ts');
const { loadTools } = await import('../server/tools.ts');
const { verbsFor } = await import('../server/verbs.ts');
const canvas = await import('../server/canvas.ts');
const apps = await import('../server/apps.ts');
const { store } = await import('../server/store.ts');
loadTools();

const g = (cwd: string, args: string[], date?: string) =>
  execFileSync('git', ['-c', 'user.email=t@example.test', '-c', 'user.name=T', '-c', 'commit.gpgsign=false', '-C', cwd, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}) },
  }).trim();

after(() => apps.stopAllApps());

describe('folders VS Code may open', () => {
  test('the shared folder, the drafts, the micro apps; never the server state, settings or anything else', () => {
    const proj = path.join(SHARED, 'working_projects', 'site');
    fs.mkdirSync(proj, { recursive: true });
    assert.equal(vs.allowedFolder(SHARED), fs.realpathSync(SHARED));
    assert.equal(vs.allowedFolder(proj), fs.realpathSync(proj));
    assert.ok(vs.allowedFolder(path.join(HOME, 'master', 'drafts', 'site')));
    assert.ok(vs.allowedFolder(path.join(HOME, 'tools', 'habit-tracker')));
    for (const no of [path.join(HOME, 'state'), path.join(HOME, '.one'), HOME, OUTSIDE, '/etc', 'relative/path', path.join(SHARED, 'missing')]) assert.equal(vs.allowedFolder(no), null, no);
    // A link in /shared to the server's state stays out (its real path counts).
    fs.symlinkSync(path.join(HOME, 'state'), path.join(SHARED, 'sneaky'));
    fs.symlinkSync(OUTSIDE, path.join(SHARED, 'away'));
    assert.equal(vs.allowedFolder(path.join(SHARED, 'sneaky')), null);
    assert.equal(vs.allowedFolder(path.join(SHARED, 'away')), null);
    fs.writeFileSync(path.join(HOME, 'state', 'state-ish.txt'), 'x');
    assert.equal(vs.allowedFile(path.join(SHARED, 'sneaky', 'state-ish.txt')), null);
    assert.equal(vs.allowedFile(path.join(HOME, '.one', 'secrets.json')), null);
  });

  test('the picker: the places first, then a folder’s sub-folders (git ones marked); outside is refused', () => {
    const top = vs.listFolders(null);
    const places = top.places.map((p) => p.path);
    assert.ok(places.includes(fs.realpathSync(SHARED)));
    assert.ok(places.includes(fs.realpathSync(path.join(HOME, 'master'))));
    assert.ok(places.includes(fs.realpathSync(path.join(HOME, 'tools'))));
    assert.ok(!places.some((p) => p.includes(`${path.sep}state`) || p.includes('.one')));
    const repo = path.join(SHARED, 'working_projects', 'gitty');
    fs.mkdirSync(repo, { recursive: true });
    g(repo, ['init', '-q', '-b', 'main']);
    const wp = vs.listFolders(path.join(SHARED, 'working_projects'));
    assert.deepEqual(wp.dirs.map((d) => [d.name, d.git]), [['gitty', true], ['site', false]]);
    assert.equal(wp.parent, fs.realpathSync(SHARED));
    assert.equal(vs.listFolders(SHARED).parent, null, 'a place has no Up');
    assert.throws(() => vs.listFolders(OUTSIDE), (e: any) => e.status === 403);
  });
});

describe('code_diff in a git repository', () => {
  const repo = path.join(SHARED, 'working_projects', 'app');
  const now = new Date(2026, 11, 3, 15, 0, 0); // 3 Dec 2026, 15:00 local
  const day = (d: number, h: number) => new Date(2026, 11, d, h, 0, 0).toISOString();
  let c1 = '';
  let c2 = '';
  let c3 = '';
  test('setup: main has two commits from yesterday, branch feature one from today', () => {
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    g(repo, ['init', '-q', '-b', 'main']);
    fs.writeFileSync(path.join(repo, 'src', 'a.js'), 'one\n');
    fs.writeFileSync(path.join(repo, 'old.txt'), 'old\n');
    g(repo, ['add', '-A']);
    g(repo, ['commit', '-qm', 'c1'], day(2, 9));
    c1 = g(repo, ['rev-parse', 'HEAD']);
    fs.writeFileSync(path.join(repo, 'src', 'a.js'), 'one\ntwo\n');
    g(repo, ['commit', '-qam', 'c2'], day(2, 18));
    c2 = g(repo, ['rev-parse', 'HEAD']);
    g(repo, ['checkout', '-q', '-b', 'feature']);
    fs.writeFileSync(path.join(repo, 'src', 'b.js'), 'bee\n');
    g(repo, ['add', '-A']);
    g(repo, ['commit', '-qm', 'c3'], day(3, 10));
    c3 = g(repo, ['rev-parse', 'HEAD']);
  });

  test('auto: what the last commit changed when nothing is uncommitted; the last commit when something is', () => {
    const real = fs.realpathSync(repo);
    const clean = vs.resolveBase(real, 'auto', '.', now);
    assert.equal(clean.sha, c2);
    assert.equal(clean.ref, 'HEAD~1');
    assert.deepEqual(vs.gitPairs(real, clean.sha).map((p) => `${p.status} ${p.path}`), ['A src/b.js']);
    fs.writeFileSync(path.join(repo, 'src', 'a.js'), 'one\ntwo\nthree\n');
    fs.rmSync(path.join(repo, 'old.txt'));
    fs.writeFileSync(path.join(repo, 'new.md'), '# new\n');
    const dirty = vs.resolveBase(real, undefined, '.', now);
    assert.equal(dirty.sha, c3);
    assert.equal(dirty.ref, 'HEAD');
    const pairs = vs.gitPairs(real, dirty.sha);
    assert.deepEqual(pairs.map((p) => `${p.status} ${p.path}`), ['A new.md', 'D old.txt', 'M src/a.js']);
    const m = pairs.find((p) => p.path === 'src/a.js')!;
    assert.deepEqual(m.original, { kind: 'git', repo: real, sha: c3, path: 'src/a.js', abs: path.join(real, 'src/a.js') });
    assert.deepEqual(m.modified, { kind: 'file', path: path.join(real, 'src/a.js') });
    assert.equal(pairs.find((p) => p.path === 'new.md')!.original.kind, 'empty', 'an untracked file is an added one');
    assert.equal(pairs.find((p) => p.path === 'old.txt')!.modified.kind, 'empty');
    // A sub-folder only: its own changes.
    assert.deepEqual(vs.gitPairs(real, dirty.sha, 'src').map((p) => p.path), ['src/a.js']);
  });

  test('HEAD, last-commit, branch-point, today, a branch name, a short sha; bad names refused', () => {
    const real = fs.realpathSync(repo);
    assert.equal(vs.resolveBase(real, 'HEAD', '.', now).sha, c3);
    assert.equal(vs.resolveBase(real, 'last-commit', '.', now).sha, c2);
    const bp = vs.resolveBase(real, 'branch-point', '.', now);
    assert.equal(bp.sha, c2);
    assert.match(bp.label, /left main/);
    const today = vs.resolveBase(real, 'today', '.', now);
    assert.equal(today.sha, c2, 'the last commit before midnight');
    assert.equal(vs.resolveBase(real, 'main', '.', now).sha, c2);
    assert.equal(vs.resolveBase(real, c1.slice(0, 8), '.', now).sha, c1);
    assert.throws(() => vs.resolveBase(real, 'no-such-branch', '.', now), /no commit, branch or tag "no-such-branch"/);
    assert.throws(() => vs.resolveBase(real, '--output=/tmp/x', '.', now), /not a commit, branch or tag name/);
    assert.throws(() => vs.resolveBase(real, 'a b', '.', now), /not a commit/);
    // On main itself there is no branch point.
    g(repo, ['stash', '-u', '-q']);
    g(repo, ['checkout', '-q', 'main']);
    assert.throws(() => vs.resolveBase(real, 'branch-point', '.', now), /no branch point/);
    g(repo, ['checkout', '-q', 'feature']);
    g(repo, ['stash', 'pop', '-q']);
  });

  test('a new repository: no commit yet, or one commit only → everything, against the empty tree', () => {
    const fresh = path.join(SHARED, 'working_projects', 'fresh');
    fs.mkdirSync(fresh, { recursive: true });
    g(fresh, ['init', '-q', '-b', 'main']);
    fs.writeFileSync(path.join(fresh, 'x.txt'), 'x\n');
    const real = fs.realpathSync(fresh);
    assert.equal(vs.resolveBase(real, 'auto', '.', now).sha, vs.EMPTY_TREE);
    assert.deepEqual(vs.gitPairs(real, vs.EMPTY_TREE).map((p) => `${p.status} ${p.path}`), ['A x.txt']);
    g(fresh, ['add', '-A']);
    g(fresh, ['commit', '-qm', 'only'], day(3, 11));
    assert.equal(vs.resolveBase(real, 'last-commit', '.', now).sha, vs.EMPTY_TREE);
    assert.equal(vs.resolveBase(real, 'today', '.', now).sha, vs.EMPTY_TREE, 'started today: everything');
    assert.deepEqual(vs.gitPairs(real, vs.EMPTY_TREE).map((p) => `${p.status} ${p.path}`), ['A x.txt']);
  });

  test('diffPlan: a file in the repo opens the repository and shows that file only; a title that says the base', () => {
    const plan = vs.diffPlan({ file: path.join(repo, 'src', 'a.js'), base: 'HEAD' }, now);
    assert.equal(plan.folder, fs.realpathSync(repo));
    assert.deepEqual(plan.pairs.map((p) => p.path), ['src/a.js']);
    assert.match(plan.title, /^a\.js: changes since the last commit/);
    const all = vs.diffPlan({ folder: repo }, now);
    assert.equal(all.total, 3);
  });
});

describe('code_diff without git', () => {
  test('a canvas page’s version folder: against its previous version (or the one named)', () => {
    const src = path.join(HOME, 'master', 'drafts', 'site');
    fs.writeFileSync(path.join(src, 'index.html'), '<h1>v1</h1>');
    fs.writeFileSync(path.join(src, 'gone.css'), 'a{}');
    const v1 = canvas.showPage({ title: 'Site', folder: src });
    fs.writeFileSync(path.join(src, 'index.html'), '<h1>v2</h1>');
    fs.rmSync(path.join(src, 'gone.css'));
    fs.writeFileSync(path.join(src, 'app.js'), 'go()');
    const v2 = canvas.showPage({ title: 'Site', folder: src, item_id: v1.item_id });
    const dir = path.join(HOME, 'canvas', v2.item_id, 'v2');
    const plan = vs.diffPlan({ folder: dir });
    assert.equal(plan.repo, null);
    assert.match(plan.base.label, /version 1 of the canvas page "Site"/);
    assert.deepEqual(plan.pairs.map((p) => `${p.status} ${p.path}`), ['A app.js', 'D gone.css', 'M index.html']);
    assert.deepEqual(plan.pairs.find((p) => p.path === 'index.html')!.original, { kind: 'file', path: path.join(fs.realpathSync(HOME), 'canvas', v2.item_id, 'v1', 'index.html') });
    assert.throws(() => vs.diffPlan({ folder: dir, base: 'v7' }), /has no version v7/);
    // Version 1 has nothing before it, and is no git repository: no diff.
    assert.throws(() => vs.diffPlan({ folder: path.join(HOME, 'canvas', v2.item_id, 'v1') }), (e: any) => e.status === 409);
  });

  test('any other folder without git: refused, saying plainly why and how to get one', () => {
    assert.throws(() => vs.diffPlan({ folder: path.join(HOME, 'master', 'drafts', 'site') }), (e: any) => e.status === 409 && /not a git repository and has no earlier snapshot/.test(e.message) && /git init/.test(e.message));
    assert.throws(() => vs.diffPlan({ folder: OUTSIDE }), (e: any) => e.status === 403);
    assert.throws(() => vs.diffPlan({}), /give folder or file/);
  });
});

describe('the command queue the extension polls', () => {
  test('a command goes only to windows with its folder open, once to each, until one reports it done', async () => {
    vs._reset();
    const c = vs.enqueue('/shared/a', { type: 'open', file: '/shared/a/x.js', line: 3 });
    assert.deepEqual(await vs.takeFor('/shared/b', 50, 'w1'), []);
    const got = await vs.takeFor('/shared/a', 50, 'w1');
    assert.deepEqual(got, [{ id: c.id, type: 'open', file: '/shared/a/x.js', line: 3 }]);
    assert.deepEqual(await vs.takeFor('/shared/a', 50, 'w1'), [], 'once to a window');
    assert.deepEqual(await vs.outcome(c, 30), { state: 'taken' });
    // A tab closed leaves its window running unseen for a while: the window the user has gets it too.
    assert.equal((await vs.takeFor('/shared/a', 50, 'w2')).length, 1);
    assert.ok(vs.report(c.id, { ok: true, opened: '/shared/a/x.js' }));
    assert.deepEqual(await vs.outcome(c, 30), { state: 'done', result: { ok: true, opened: '/shared/a/x.js' } });
    assert.deepEqual(await vs.takeFor('/shared/a', 50, 'w3'), [], 'done: no other window gets it');
    assert.equal(vs.report('nope', {}), false);
  });

  test('a poll waiting for its folder wakes as soon as a command comes', async () => {
    vs._reset();
    const t0 = Date.now();
    const waiting = vs.takeFor('/shared/a', 5000);
    setTimeout(() => vs.enqueue('/shared/a', { type: 'diff', title: 't', pairs: [] }), 100);
    const got = await waiting;
    assert.equal(got.length, 1);
    assert.ok(Date.now() - t0 < 2000);
  });

  test('the panel’s theme: answered at once to a window that has another one applied, with every answer', async () => {
    vs._reset();
    assert.deepEqual(await vs.poll('/shared/a', 10, '', 'w1'), { commands: [], theme: 'system' }, 'a new window gets it at once');
    const t0 = Date.now();
    const waiting = vs.poll('/shared/a', 5000, 'system', 'w1');
    setTimeout(() => vs.setTheme('dark'), 100);
    assert.deepEqual(await waiting, { commands: [], theme: 'dark' });
    assert.ok(Date.now() - t0 < 2000);
    assert.throws(() => vs.setTheme('purple'), /system, light or dark/);
  });

  test('old commands expire (10 minutes)', async () => {
    vs._reset();
    vs.enqueue('/shared/a', { type: 'open', file: 'x' }, Date.now() - 11 * 60_000);
    assert.deepEqual(await vs.takeFor('/shared/a', 10), []);
  });
});

describe('the verbs', () => {
  test('not listed while there is no code-server to run; listed for the master (not workers) once there is', () => {
    const names = () => verbsFor('master').map(([n]) => n);
    assert.ok(!names().includes('code_open'));
    fs.mkdirSync(path.join(CS, 'out', 'node'), { recursive: true });
    fs.writeFileSync(path.join(CS, 'out', 'node', 'entry.js'), '');
    fs.writeFileSync(path.join(CS, 'package.json'), JSON.stringify({ version: '4.146.0' }));
    assert.equal(vs.codeServerVersion(), '4.146.0');
    assert.ok(vs.available());
    for (const v of ['code_open', 'code_diff', 'code_focus']) assert.ok(names().includes(v), v);
    assert.ok(!verbsFor('worker').some(([n]) => n === 'code_open'));
  });

  test('code_focus before anything is open says so; code_open puts the folder on the canvas, in front, one item', async () => {
    vs._reset();
    assert.throws(() => vs.codeFocus(), /not on the canvas yet/);
    const app = path.join(HOME, 'tools', 'habit-tracker');
    const r = await vs.codeOpen({ folder: app });
    const item = store.state.canvas.items.find((i) => i.id === r.item_id)!;
    assert.equal(item.tool, 'vscode');
    assert.deepEqual(item.state, { folder: fs.realpathSync(app) });
    assert.equal(store.state.canvas.focus, item.id);
    assert.equal(canvas.itemUrl(item), `/tools/vscode/app/?folder=${encodeURIComponent(fs.realpathSync(app))}&item=${item.id}`);
    // A file in another folder: the same item, now on that file's folder, and the file queued for it.
    const f = path.join(SHARED, 'working_projects', 'app', 'src', 'a.js');
    const o = await vs.codeOpen({ file: f, line: 2 });
    assert.equal(o.item_id, item.id);
    assert.equal(o.folder, fs.realpathSync(path.join(SHARED, 'working_projects', 'app')), 'its repository');
    assert.equal(o.delivery, 'queued');
    assert.match(o.note, /queued/);
    const [cmd] = await vs.takeFor(o.folder, 10);
    assert.deepEqual({ ...cmd, id: undefined }, { id: undefined, type: 'open', file: fs.realpathSync(f), line: 2 });
    canvas.focusItem(null);
    assert.equal(vs.codeFocus().item_id, item.id);
    assert.equal(store.state.canvas.focus, item.id);
    await assert.rejects(vs.codeOpen({ folder: path.join(HOME, 'state') }), (e: any) => e.status === 403);
    await assert.rejects(vs.codeOpen({ file: path.join(HOME, '.one', 'secrets.json') }), (e: any) => e.status === 403);
  });

  test('code_diff queues the pairs for the folder and says the files; no changes → nothing queued', async () => {
    vs._reset();
    const repo = path.join(SHARED, 'working_projects', 'app');
    const d = await vs.codeDiff({ folder: repo, base: 'HEAD' });
    assert.deepEqual(d.files, ['A new.md', 'D old.txt', 'M src/a.js']);
    const [cmd] = await vs.takeFor(fs.realpathSync(repo), 10);
    assert.equal(cmd!.type, 'diff');
    assert.equal((cmd!.pairs as unknown[]).length, 3);
    g(repo, ['add', '-A']);
    g(repo, ['commit', '-qm', 'c4']);
    const none = await vs.codeDiff({ folder: repo, base: 'HEAD' });
    assert.deepEqual(none.files, []);
    assert.match(none.note, /no changes since/);
    assert.deepEqual(await vs.takeFor(fs.realpathSync(repo), 10), []);
  });
});

describe('the backend stops when idle', () => {
  test('stopWhenIdle: stopped after its idle time with nothing open; a tool app that didn’t opt in keeps running', async () => {
    const dir = tmpDir('upa-vscode-app-');
    const script = path.join(dir, 'start.sh');
    fs.writeFileSync(script, `exec node -e "require('http').createServer((q,s)=>{if(q.url==='/slow')return;s.end('ok')}).listen(process.env.PORT,'127.0.0.1')"\n`);
    const port = await apps.ensureApp('tool-idle-test', script);
    apps.stopWhenIdle('tool-idle-test', 60_000);
    assert.deepEqual(apps.stopIdleApps(Date.now() + 30_000), [], 'not idle long enough');
    assert.ok(apps.runningApps().includes('tool-idle-test'));
    assert.deepEqual(apps.stopIdleApps(Date.now() + 61_000), ['tool-idle-test']);
    assert.ok(!apps.runningApps().includes('tool-idle-test'));
    // A tool app that didn't opt in keeps running.
    await apps.ensureApp('tool-other', script);
    assert.deepEqual(apps.stopIdleApps(Date.now() + 3600_000), []);
    void port;
  });
});
