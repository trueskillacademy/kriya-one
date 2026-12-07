import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';

// Kriya One 0.4.15 GX2/GX3/GX4 (server/onecodetools.ts), with a fake gortex (the real one's behaviour, measured on
// 0.64.11 in a temporary HOME: ~/kriya-jobs/host-jobs/0415-gortex-fixes/evidence):
// - GX3: turning on "gortex uses my embedding service" builds the vectors in a shadow daemon (its own HOME, a copy of
//   the store) while the live daemon (embeddings off) keeps answering, then swaps; turned off meanwhile, the shadow
//   goes and the live one is untouched; the card shows n/N and the minutes left. Vendored bundles (three.js & co.,
//   *.bundle.js, vendor*/ …) and files over 256 KB are left out (.gortexignore). A deliberate stop doesn't log "the
//   container was recreated".
// - GX4: a session in a worktree of a selected repo keeps its own folder (gortex overlays the worktree: the branch's
//   own commits are found); the proxy says when an answer is not from the session's own checkout.
// - GX2: the assistant can ask to add a repo (settings_change codetools.gortexRepos): an approval card with the path,
//   size and file count; nothing changes without the approval; workers can't; paths outside the allowed roots are
//   refused before any card.

const ROOT = tmpDir('kriya-gx234-');
const HOME = path.join(ROOT, 'agent');
const ALLOWED = path.join(ROOT, 'allowed');
const OUTSIDE = path.join(ROOT, 'outside');
const CTRL = path.join(ROOT, 'ctrl');
const CALLS = path.join(ROOT, 'calls.log');
const SERVICES = path.join(ROOT, 'services.json');
for (const d of [ALLOWED, OUTSIDE, CTRL, path.join(ROOT, 'tmp')]) fs.mkdirSync(d, { recursive: true });
process.env.UPA_HOME = HOME;
process.env.UPA_TOOLS = 'none';
process.env.KRIYA_MODE = 'one';
process.env.UPA_SERVICES_FILE = SERVICES;
process.env.UPA_GORTEX_REPO_ROOTS = ALLOWED;
process.env.UPA_GORTEX_TMP_ROOTS = path.join(ROOT, 'tmp');
delete process.env.UPA_SESSION_USER;
const writeServices = (model: string) => {
  fs.writeFileSync(`${SERVICES}.tmp`, JSON.stringify({ services: { emb: { kind: 'embedding', url: 'http://127.0.0.1:9/v1', model, default: true } } }));
  fs.renameSync(`${SERVICES}.tmp`, SERVICES);
};
writeServices('embeddinggemma-2');

// The fake gortex. Every call goes to one log as "<HOME> <args>". `daemon status` answers like 0.64.11: ready:false
// while it warms up; a daemon started with --embeddings in a HOME without vectors warms up for $CTRL/ready-after polls
// (it logs the embedding lines gortex logs), then writes a "vectors" row into its store and is ready.
const FAKE = `#!/bin/sh
CALLS='${CALLS}'; CTRL='${CTRL}'
echo "$HOME $*" >> "$CALLS"
C="$HOME/.gortex/cache"; mkdir -p "$C"
alive() { [ -f "$C/daemon.pid" ] && kill -0 "$(cat "$C/daemon.pid")" 2>/dev/null; }
now() { date +%s; }
case "$1" in
  daemon) case "$2" in
    status)
      alive || { echo 'daemon not reachable' >&2; exit 1; }
      touch "$HOME/repos"; n=0; tr='['; sep=''
      while read -r p; do n=$((n+600)); tr="$tr$sep{\\"path\\":\\"$p\\",\\"nodes\\":600,\\"files\\":3}"; sep=','; done < "$HOME/repos"
      tr="$tr]"; ready=true; vc=''
      if grep -q -- '--embeddings' "$HOME/startargs" 2>/dev/null && [ ! -f "$HOME/vectors-built" ]; then
        polls=$(( $(cat "$HOME/polls" 2>/dev/null || echo 0) + 1 )); echo $polls > "$HOME/polls"
        if [ "$polls" -ge "$(cat "$CTRL/ready-after" 2>/dev/null || echo 3)" ]; then
          node -e "const{DatabaseSync}=require('node:sqlite');new DatabaseSync(process.argv[1]).exec(\\"INSERT INTO meta VALUES('vectors')\\")" "$HOME/.gortex/store/store.sqlite" 2>>"$HOME/err.log"
          echo "{\\"level\\":\\"info\\",\\"ts\\":$(now),\\"msg\\":\\"durable vector corpus published\\",\\"repo\\":\\"b\\",\\"vectors\\":600}" >> "$C/daemon.log"
          echo "{\\"level\\":\\"info\\",\\"ts\\":$(now),\\"msg\\":\\"daemon: graph queryable\\"}" >> "$C/daemon.log"
          touch "$HOME/vectors-built"
        else ready=false; fi
      fi
      grep -q -- '--embeddings' "$HOME/startargs" 2>/dev/null && [ -f "$HOME/vectors-built" ] && vc=",\\"vector_count\\":$n"
      echo "$HOME daemon status ready=$ready" >> "$CALLS"
      echo "{\\"pid\\":$(cat "$C/daemon.pid"),\\"ready\\":$ready,\\"tracked_repos\\":$tr,\\"search_backend\\":{\\"name\\":\\"sqlite-fts5\\"$vc}}" ;;
    start)
      alive && exit 1
      echo "$*" > "$HOME/startargs"; rm -f "$HOME/polls"
      sleep 300 >/dev/null 2>&1 & echo $! > "$C/daemon.pid"
      if echo "$*" | grep -q -- '--embeddings' && [ ! -f "$HOME/vectors-built" ]; then
        echo "{\\"level\\":\\"info\\",\\"ts\\":$(now),\\"msg\\":\\"embedding vector index with a concurrent API pool\\",\\"workers\\":4,\\"batches\\":3}" >> "$C/daemon.log"
        echo "{\\"level\\":\\"info\\",\\"ts\\":$(now),\\"msg\\":\\"durable vector corpus published\\",\\"repo\\":\\"a\\",\\"vectors\\":600}" >> "$C/daemon.log"
      fi
      echo '[gortex daemon] detached' ;;
    stop) alive && kill "$(cat "$C/daemon.pid")"; [ -f "$CTRL/keep-pid" ] || rm -f "$C/daemon.pid"; echo '[gortex daemon] stopped' ;;
  esac ;;
  track) touch "$HOME/repos"; grep -qx "$2" "$HOME/repos" || echo "$2" >> "$HOME/repos"; echo "[gortex] tracked $2" ;;
  untrack) touch "$HOME/repos"; grep -vx "$2" "$HOME/repos" > "$HOME/repos.new"; mv "$HOME/repos.new" "$HOME/repos" ;;
  repos) touch "$HOME/repos"; printf '['; sep=''; while read -r p; do printf '%s{"name":"%s","path":"%s","indexed":true,"stale":false}' "$sep" "$(basename "$p")" "$p"; sep=','; done < "$HOME/repos"; printf ']' ;;
  config) echo "$5" >> "$HOME/excludes.log" ;;
esac
`;
const PKG = path.join(ROOT, 'pkg');
fs.mkdirSync(PKG, { recursive: true });
fs.writeFileSync(path.join(PKG, 'gortex'), FAKE, { mode: 0o755 });
const TGZ = path.join(ROOT, 'g.tar.gz');
execFileSync('tar', ['-czf', TGZ, '-C', PKG, 'gortex']);
const SHA = crypto.createHash('sha256').update(fs.readFileSync(TGZ)).digest('hex');
const server = http.createServer((_q, res) => res.writeHead(200).end(fs.readFileSync(TGZ)));
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

const { store: kstore } = await import('../server/store.ts');
kstore.load();
fs.mkdirSync(path.join(HOME, '.one'), { recursive: true, mode: 0o700 });
const ct = await import('../server/onecodetools.ts');
const { callVerb } = await import('../server/verbs.ts');
const canvas = await import('../server/canvas.ts');
const PROXY = new URL('../server/gortexproxy.mjs', import.meta.url).href;
const proxy = (await import(PROXY)) as { freshnessNote: (r: unknown) => string | null };
const files = new Map<string, unknown>();
const store = { read: <T>(n: string) => (files.get(n) as T) ?? null, write: (n: string, d: unknown) => void files.set(n, JSON.parse(JSON.stringify(d))) };
ct._setRelease({ version: '0.0.1', sha256: { [ct.archName()!]: SHA }, url: () => `${BASE}/g.tar.gz` });
ct._setSupervisor({ tickMs: 100 });
ct._setStagger(0);
ct._setMemAvailable(() => 64_000);

const live = () => ct.gortexHome();
const shadow = () => path.join(HOME, 'state', 'gortex-shadow');
const calls = () => (fs.existsSync(CALLS) ? fs.readFileSync(CALLS, 'utf8').trim().split('\n') : []);
const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, stdio: 'pipe' }).toString();
const master = { session: 'master', role: 'master', workerId: null } as const;
const worker = { session: 'w-1', role: 'worker', workerId: 'w1' } as const;
const verb = (name: string, args: Record<string, unknown>, who: any = master) => callVerb(name, args, who, 'mcp') as Promise<any>;
async function until(what: string, f: () => boolean | Promise<boolean>, ms = 10_000) {
  const end = Date.now() + ms;
  while (!(await f())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** A git repo with these files (path → content). */
function mkRepo(dir: string, filesIn: Record<string, string>) {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q');
  for (const [f, c] of Object.entries(filesIn)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), c);
  }
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'i');
  return fs.realpathSync(dir);
}

after(async () => {
  server.close();
  await ct.setGortex(false).catch(() => {});
  ct._stopSupervisor();
});

const THREE = '/**\n * @license\n * Copyright 2010-2026 Three.js Authors\n * SPDX-License-Identifier: MIT\n */\n';
let repoA = '';

test('setup: gortex on, a selected repo, the live store', async () => {
  ct.init(store);
  await ct.setGortex(true);
  await ct._installRun();
  await ct._reconciled();
  repoA = mkRepo(path.join(ALLOWED, 'app'), { 'src/a.ts': 'export const a = 1;\n' });
  await ct.addRepo(repoA);
  await ct._trackIdle();
  const st = path.join(live(), '.gortex', 'store');
  fs.mkdirSync(st, { recursive: true });
  const db = new DatabaseSync(path.join(st, 'store.sqlite'));
  db.exec("CREATE TABLE meta(v TEXT); INSERT INTO meta VALUES('live')");
  db.close();
  assert.equal(await ct.daemonRunning(), true);
});

// ---------------------------------------------------------------- GX3: embeddings without downtime

test('GX3 embeddings on with no vectors: the live daemon keeps serving, the vectors build in a shadow HOME, then swap', async () => {
  ct._setShadowPoll(30);
  fs.writeFileSync(path.join(CTRL, 'ready-after'), '100000');
  const mark = calls().length;
  const r = await ct.setGortexEmbeddings(true);
  assert.match(r.note, /in the background/);
  assert.match(r.note, /answers meanwhile/);
  await until('the shadow daemon', () => calls().some((l) => l.startsWith(`${shadow()} daemon start`)));
  const c = calls().slice(mark);
  assert.ok(!c.some((l) => l.startsWith(`${live()} daemon stop`)), 'the live daemon is not stopped before the shadow is ready');
  assert.ok(c.some((l) => l.startsWith(`${shadow()} daemon start`) && l.includes('--embeddings')), c.join('\n'));
  assert.ok(!c.some((l) => l.startsWith(`${live()} daemon start`)), 'the live daemon keeps running');
  // The store was copied for the shadow (a consistent copy, not the live WAL).
  assert.deepEqual(new DatabaseSync(path.join(shadow(), '.gortex', 'store', 'store.sqlite'), { readOnly: true }).prepare('SELECT v FROM meta').all().map((x: any) => x.v), ['live']);
  // The card: n/N and the minutes left, while the live graph answers.
  await until('progress on the card', async () => ((await ct.cardView()).gortex.embeddings.build?.done ?? 0) > 0);
  const v = await ct.cardView();
  const b = v.gortex.embeddings.build!;
  assert.equal(b.state, 'building');
  assert.equal(b.total, 600, 'N: the nodes of the tracked repos');
  assert.ok(b.done >= 600 || b.done > 0);
  assert.equal(typeof b.etaSec, 'number');
  assert.equal(v.gortex.daemon, true, 'the live daemon is up meanwhile');
  assert.equal(v.gortex.embeddings.on, true);
  // Now the shadow finishes.
  fs.writeFileSync(path.join(CTRL, 'ready-after'), '0');
  await ct._shadowDone();
  const all = calls();
  const iReady = all.findIndex((l) => l.startsWith(`${shadow()} daemon status ready=true`));
  const iStop = all.findIndex((l, i) => i > mark && l.startsWith(`${live()} daemon stop`));
  assert.ok(iReady > 0 && iStop > iReady, `live stop only after shadow ready (${iReady}, ${iStop})`);
  const lastLiveStart = all.filter((l) => l.startsWith(`${live()} daemon start`)).at(-1)!;
  assert.match(lastLiveStart, /--embeddings/, 'the live daemon now runs with the embeddings');
  assert.deepEqual(new DatabaseSync(path.join(live(), '.gortex', 'store', 'store.sqlite'), { readOnly: true }).prepare('SELECT v FROM meta ORDER BY v').all().map((x: any) => x.v), ['live', 'vectors'], 'the shadow store (with the vectors) is the live one now');
  assert.ok(!fs.existsSync(path.join(shadow(), '.gortex', 'store')), 'the shadow folder is cleaned up');
  const after2 = await ct.cardView();
  assert.equal(after2.gortex.embeddings.on, true);
  assert.equal(after2.gortex.embeddings.build?.state ?? 'idle', 'idle');
  await until('the live daemon up', () => ct.daemonRunning());
});

test('GX3 vectors built before: turning embeddings off and on again is a plain restart (no shadow)', async () => {
  await ct.setGortexEmbeddings(false);
  const mark = calls().length;
  await ct.setGortexEmbeddings(true);
  const c = calls().slice(mark);
  assert.ok(!c.some((l) => l.startsWith(`${shadow()} `)), c.join('\n'));
  assert.ok(c.some((l) => l.startsWith(`${live()} daemon start`) && l.includes('--embeddings')));
});

test('GX3 embeddings turned off during the shadow build: the shadow daemon is stopped, the live one untouched', async () => {
  await ct.setGortexEmbeddings(false);
  writeServices('nomic-embed-text'); // another model: its vectors are not built yet
  fs.writeFileSync(path.join(CTRL, 'ready-after'), '100000');
  for (const f of ['vectors-built', 'polls']) fs.rmSync(path.join(shadow(), f), { force: true });
  await ct.setGortexEmbeddings(true);
  await until('the shadow daemon', () => calls().some((l, i, a) => l.startsWith(`${shadow()} daemon start`) && a.slice(i).length < 50));
  await until('the build running', async () => (await ct.cardView()).gortex.embeddings.build?.state === 'building');
  const mark = calls().length;
  const r = await ct.setGortexEmbeddings(false);
  assert.match(r.note, /stopped/);
  await ct._shadowDone();
  const c = calls().slice(mark);
  assert.ok(c.some((l) => l.startsWith(`${shadow()} daemon stop`)), c.join('\n'));
  assert.ok(!c.some((l) => l.startsWith(`${live()} daemon stop`) || l.startsWith(`${live()} daemon start`)), `the live daemon is untouched:\n${c.join('\n')}`);
  assert.equal(await ct.daemonRunning(), true);
  assert.ok(!fs.existsSync(path.join(shadow(), '.gortex', 'store')));
  assert.equal((await ct.cardView()).gortex.embeddings.build?.state ?? 'idle', 'idle');
  writeServices('embeddinggemma-2');
});

test('GX3 a deliberate stop then start: no "the container was recreated" in the log', async () => {
  const logs: string[] = [];
  const orig = console.log;
  console.log = (...a: unknown[]) => void logs.push(a.join(' '));
  try {
    fs.writeFileSync(path.join(CTRL, 'keep-pid'), ''); // 0.64.11 leaves daemon.pid behind after `daemon stop`
    await ct.stopDaemon();
    await ct.startDaemon();
  } finally {
    fs.rmSync(path.join(CTRL, 'keep-pid'), { force: true });
    console.log = orig;
  }
  assert.ok(!logs.some((l) => /container was recreated/.test(l)), logs.join('\n'));
  // A pid file from before a container restart (not the daemon Kriya stopped) still says so.
  const cache = path.join(live(), '.gortex', 'cache');
  const pidNow = fs.readFileSync(path.join(cache, 'daemon.pid'), 'utf8');
  fs.writeFileSync(path.join(cache, 'daemon.pid'), '999999\n');
  console.log = (...a: unknown[]) => void logs.push(a.join(' '));
  try {
    assert.equal(ct.clearStalePid(), true);
  } finally {
    console.log = orig;
  }
  assert.match(logs.at(-1)!, /container was recreated/);
  fs.writeFileSync(path.join(cache, 'daemon.pid'), pidNow);
});

// ---------------------------------------------------------------- GX3: vendored bundles

test('GX3 GORTEX_EXCLUDES v2 covers unminified vendored bundles, not hand-written code', () => {
  for (const f of ['lib/three.core.js', 'lib/three.module.js', 'web/vendor/three.cjs', 'vendor-x/a.js', 'static/vendors/b.js', 'dist/app.bundle.js', 'x/jquery-3.7.1.js', 'x/y.umd.js', 'a.min.mjs', 'lib/foo-min.js'])
    assert.ok(ct._excluded(f), f);
  for (const f of ['src/app.ts', 'lib/small.js', 'web/three.ts', 'server/vendors.ts', 'src/bundle.ts', 'lib/module.js']) assert.ok(!ct._excluded(f), f);
  assert.ok(ct.GORTEX_EXCLUDES.includes('**/three.core.js'));
});

test('GX3 a repo with a vendored library: lib/three.core.js (1.4 MB, @license three.js) and a 300 KB file are left out, named in the note; .gortexignore written and kept out of git status', async () => {
  const repo = mkRepo(path.join(ALLOWED, 'farmhouse'), {
    'index.html': '<script type=module src=lib/three.module.js></script>\n',
    'lib/three.core.js': THREE + 'x'.repeat(1_400_000),
    'lib/vendored-lib.js': '/*! @license lodash 4.17.21 lodash.com/license */\n' + 'var a = 1;\n'.repeat(3000),
    'src/app.js': 'export function main() { return 1; }\n',
    'data/big.json': `[${'1,'.repeat(150_000)}1]`,
  });
  const r = await ct.addRepo(repo);
  assert.match(r.note, /lib\/three\.core\.js/);
  assert.match(r.note, /left out/);
  const ig = fs.readFileSync(path.join(repo, '.gortexignore'), 'utf8').split('\n');
  for (const f of ['/lib/three.core.js', '/data/big.json', '/lib/vendored-lib.js']) assert.ok(ig.includes(f), `${f} in\n${ig.join('\n')}`);
  for (const f of ['/index.html', '/src/app.js']) assert.ok(!ig.includes(f), f);
  assert.equal(git(repo, 'status', '--porcelain'), '', 'Kriya\'s .gortexignore does not show up in git status (.git/info/exclude)');
  // Again (a re-track), with the user's own lines added meanwhile: the same block once, their lines kept.
  fs.appendFileSync(path.join(repo, '.gortexignore'), '# mine\ntmp/\n');
  await ct.removeRepo(repo);
  await ct.addRepo(repo);
  const ig2 = fs.readFileSync(path.join(repo, '.gortexignore'), 'utf8').split('\n');
  assert.equal(ig2.filter((l) => l === '/lib/three.core.js').length, 1);
  assert.ok(ig2.includes('tmp/'), `the user's own lines stay:\n${ig2.join('\n')}`);
  await ct.removeRepo(repo);
  await ct._trackIdle();
});

// ---------------------------------------------------------------- GX4: worktrees

test('GX4 a session in a worktree of a selected repo keeps its folder (gortex overlays it); elsewhere it gets the repo selected last', async () => {
  const wt = path.join(ROOT, 'wts', 'app-wt1');
  fs.mkdirSync(path.dirname(wt), { recursive: true });
  git(repoA, 'worktree', 'add', '-q', '-b', 'feat', wt);
  fs.writeFileSync(path.join(wt, 'timelineview.ts'), 'export const timelineView = 1;\n');
  git(wt, 'add', '-A');
  git(wt, 'commit', '-qm', 'tl');
  ct.writeTool();
  const sh = fs.readFileSync(path.join(HOME, 'tools', 'code-graph', 'run.sh'), 'utf8').replace(/^exec .*$/m, 'pwd -P');
  const runIn = (cwd: string) => execFileSync('sh', ['-c', sh], { cwd, env: { PATH: process.env.PATH! } }).toString().trim();
  const wtReal = fs.realpathSync(wt);
  assert.equal(runIn(wtReal), wtReal, 'the worktree: its own folder (gortex\'s automatic overlay has its commits)');
  fs.mkdirSync(path.join(wtReal, 'sub'), { recursive: true });
  assert.equal(runIn(path.join(wtReal, 'sub')), path.join(wtReal, 'sub'));
  assert.equal(runIn(repoA), repoA);
  assert.equal(runIn(OUTSIDE), repoA, 'not a selected repo: the repo selected last');
  const t = await ct.track(wtReal);
  assert.equal(t.folder, repoA);
  assert.equal((t as any).worktree, wtReal);
  assert.match(t.note, /worktree/);
  assert.match(t.note, /overlay/);
  assert.ok(!calls().some((l) => l.endsWith(`track ${wtReal}`)), 'a worktree is never tracked by itself');
});

test('GX4 the proxy says when an answer is not from the session\'s own checkout (exact:false) or not caught up yet (fresh:false)', () => {
  const ok = { content: [{ type: 'text', text: '{}' }], _meta: { freshness: { exact: true, fresh: true, actual_view: 'worktree:1' } } };
  assert.equal(proxy.freshnessNote(ok), null);
  assert.equal(proxy.freshnessNote({ content: [] }), null);
  const sub = proxy.freshnessNote({ content: [], _meta: { freshness: { exact: false, requested_view: 'auto', actual_view: 'graph:main' } } });
  assert.match(sub!, /not from your checkout/);
  assert.match(sub!, /graph:main/);
  assert.match(sub!, /require_exact/);
  const late = proxy.freshnessNote({ content: [], _meta: { freshness: { exact: true, fresh: false, actual_view: 'worktree:1' } } });
  assert.match(late!, /catching up/);
  assert.match(late!, /require_fresh/);
});

// ---------------------------------------------------------------- GX2: the assistant asks to add a repo

test('GX2 settings_change codetools.gortexRepos: an approval card with the path, size and file count; added only when approved', async () => {
  const repo = mkRepo(path.join(ALLOWED, 'notes-app'), { 'a.ts': 'export const a = 1;\n', 'b.ts': 'export const b = 2;\n', 'lib/three.core.js': THREE + 'y'.repeat(400_000) });
  const before = files.get('codetools.json');
  const r = await verb('settings_change', { key: 'codetools.gortexRepos', value: { [repo]: true }, reason: 'the founder asked for the code graph on notes-app' });
  assert.equal(r.status, 'pending');
  const a = canvas.getApproval(r.approval_id);
  assert.match(a.title, /notes-app/);
  assert.ok(a.details.includes(repo), a.details);
  assert.match(a.details, /3 files/);
  assert.match(a.details, /MB|KB/);
  assert.match(a.details, /lib\/three\.core\.js/, 'what is left out as vendored');
  assert.match(a.details, /founder asked/);
  // No approval, no change.
  assert.ok(!ct.selectedRepos().some((x) => x.path === repo));
  assert.deepEqual(files.get('codetools.json'), before);
  assert.equal((await verb('settings_change', { key: 'codetools.gortexRepos', value: { [repo]: true }, reason: 'x', approval_id: r.approval_id })).status, 'pending');
  assert.ok(!ct.selectedRepos().some((x) => x.path === repo));
  canvas.decide(r.approval_id, 'approve', null);
  await until('applied', () => ct.selectedRepos().some((x) => x.path === repo));
  const done = await verb('settings_change', { key: 'codetools.gortexRepos', value: { [repo]: true }, reason: 'x', approval_id: r.approval_id });
  assert.equal(done.ok, true, JSON.stringify(done));
  await ct._trackIdle();
  assert.ok(calls().some((l) => l.endsWith(`track ${repo}`)));
  // Remove, the same way; rejected: nothing changes.
  const rm = await verb('settings_change', { key: 'codetools.gortexRepos', value: { [repo]: false }, reason: 'done with it' });
  canvas.decide(rm.approval_id, 'changes', 'no, keep it');
  await new Promise((res) => setTimeout(res, 50));
  assert.ok(ct.selectedRepos().some((x) => x.path === repo), 'rejected: still there');
  assert.equal((await verb('settings_change', { key: 'codetools.gortexRepos', value: { [repo]: false }, reason: 'x', approval_id: rm.approval_id })).ok, false);
});

test('GX2 red team: a worker can\'t; outside the allowed roots, Kriya\'s own state, a symlink out, not a repo: refused before any card', async () => {
  const pendingBefore = kstore.state.approvals.filter((x: any) => x.status === 'pending').length;
  const out = mkRepo(path.join(OUTSIDE, 'secret-repo'), { 'a.ts': 'x\n' });
  await assert.rejects(verb('settings_change', { key: 'codetools.gortexRepos', value: { [out]: true }, reason: 'x' }, worker), /isn't available to a worker/);
  await assert.rejects(verb('settings_list', {}, worker), /isn't available to a worker/);
  await assert.rejects(verb('settings_change', { key: 'codetools.gortexRepos', value: { [out]: true }, reason: 'x' }), /not inside/);
  fs.symlinkSync(out, path.join(ALLOWED, 'link-out'));
  await assert.rejects(verb('settings_change', { key: 'codetools.gortexRepos', value: { [path.join(ALLOWED, 'link-out')]: true }, reason: 'x' }), /not inside/);
  await assert.rejects(verb('settings_change', { key: 'codetools.gortexRepos', value: { [path.join(ALLOWED, 'app', '..', '..', 'outside', 'secret-repo')]: true }, reason: 'x' }), /not inside/);
  const stateRepo = mkRepo(path.join(HOME, 'state', 'sneaky'), { 'a.ts': 'x\n' });
  await assert.rejects(verb('settings_change', { key: 'codetools.gortexRepos', value: { [stateRepo]: true }, reason: 'x' }), /not inside/);
  fs.mkdirSync(path.join(ALLOWED, 'plain'), { recursive: true });
  await assert.rejects(verb('settings_change', { key: 'codetools.gortexRepos', value: { [path.join(ALLOWED, 'plain')]: true }, reason: 'x' }), /not a git repo/);
  await assert.rejects(verb('settings_change', { key: 'codetools.gortexRepos', value: { 'relative/x': true }, reason: 'x' }), /absolute/);
  await assert.rejects(verb('settings_change', { key: 'codetools.gortexRepos', value: [repoA], reason: 'x' }), /\{ "<repo folder>": true/);
  assert.equal(kstore.state.approvals.filter((x: any) => x.status === 'pending').length, pendingBefore, 'no approval card for a refused one');
  assert.ok(!ct.selectedRepos().some((x) => x.path === out));
  // The settings route the panel uses stays the owner's (the panel only): its own add still works for any repo the
  // owner types, but the assistant's path can't reach it. An approved value is checked again when it applies.
  const later = mkRepo(path.join(ALLOWED, 'later'), { 'a.ts': 'x\n' });
  const r = await verb('settings_change', { key: 'codetools.gortexRepos', value: { [later]: true }, reason: 'x' });
  fs.rmSync(path.join(ALLOWED, 'later'), { recursive: true });
  fs.symlinkSync(out, path.join(ALLOWED, 'later'));
  canvas.decide(r.approval_id, 'approve', null);
  await new Promise((res) => setTimeout(res, 100));
  const res2 = await verb('settings_change', { key: 'codetools.gortexRepos', value: { [later]: true }, reason: 'x', approval_id: r.approval_id });
  assert.equal(res2.ok, false);
  assert.match(res2.error, /not inside/);
  assert.ok(!ct.selectedRepos().some((x) => x.path === out || x.path === later));
});

test('GX2 code_graph_track on an unpicked git repo: the refusal tells the master it can ask (and how)', async () => {
  const other = mkRepo(path.join(ALLOWED, 'unpicked'), { 'a.ts': 'x\n' });
  await assert.rejects(ct.track(other), (e: Error) => /not one of the repos the user picked/.test(e.message) && /settings_change/.test(e.message) && /codetools\.gortexRepos/.test(e.message) && e.message.includes(other));
  assert.match(ct.codeGraphHint(other)!, /codetools\.gortexRepos/);
  assert.equal(ct.codeGraphHint(repoA), null, 'a picked repo: no hint');
  assert.equal(ct.codeGraphHint(path.join(ALLOWED, 'plain')), null, 'not a git repo: no hint');
  assert.match(ct.codeToolsSection(), /codetools\.gortexRepos/);
  // A worker spawned there: the spawn result says why it has no code-graph tool, and what the master can do.
  const { codeGraphNote } = await import('../server/workers.ts');
  assert.match(codeGraphNote(['read', 'code-graph'], other)!, /settings_change/);
  assert.equal(codeGraphNote(['read'], other), null, 'no code-graph asked for: nothing to say');
  assert.equal(codeGraphNote(['code-graph'], repoA), null);
});
