import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';

// Kriya One 0.4.14 GX (server/onecodetools.ts), with a fake gortex:
// - gortex indexes ONLY the repos the user selected (Settings → Code tools → Repos gortex indexes): a worktree or
//   another checkout of a selected repo uses that repo's graph and is never tracked itself; anything else is refused;
// - the upgrade from 0.4.13 keeps the main checkouts it tracked and drops /tmp checkouts, worktrees and missing ones;
// - code_graph_track answers at once (it used to hold the tool call for up to 90 s); boot reconciles (untracks what
//   wasn't selected, tracks what's missing, one at a time) instead of re-tracking every repo;
// - dependencies and build output are excluded; a repo over the file cap is refused with a warning;
// - the daemon runs with GOMEMLIMIT under a supervisor: over the hard limit it is killed and restarted with backoff,
//   and it waits for free memory before a start;
// - the card answers fast whatever gortex does; the savings by repo come from gortex's ledger.

const ROOT = tmpDir('kriya-gxrepos-');
const HOME = path.join(ROOT, 'agent');
process.env.UPA_HOME = HOME;
process.env.UPA_TOOLS = 'none';
delete process.env.UPA_SESSION_USER;
delete process.env.UPA_SERVICES_FILE;
// The temporary folders (/tmp, /var/tmp in real life): here a folder of the test's own, since the test itself is in /tmp.
const TMPS = path.join(ROOT, 'tmp');
fs.mkdirSync(TMPS, { recursive: true });
process.env.UPA_GORTEX_TMP_ROOTS = TMPS;

const FAKE = `#!/bin/sh
echo "$*" >> "$HOME/calls.log"
C="$HOME/.gortex/cache"; mkdir -p "$C"
alive() { [ -f "$C/daemon.pid" ] && kill -0 "$(cat "$C/daemon.pid")" 2>/dev/null; }
case "$1" in
  daemon) case "$2" in
    status) alive && { echo '{"pid":1}'; exit 0; }; echo 'daemon not reachable' >&2; exit 1 ;;
    start) alive && exit 1; echo "GOMEMLIMIT=$GOMEMLIMIT" >> "$HOME/env.log"; sleep 300 >/dev/null 2>&1 & echo $! > "$C/daemon.pid"; echo '[gortex daemon] detached' ;;
    stop) alive && kill "$(cat "$C/daemon.pid")"; rm -f "$C/daemon.pid"; echo '[gortex daemon] stopped' ;;
  esac ;;
  track) [ -f "$HOME/slow" ] && sleep 3; echo "$2" >> "$HOME/repos"; echo "[gortex] tracked $2" ;;
  untrack) touch "$HOME/repos"; grep -vx "$2" "$HOME/repos" > "$HOME/repos.new"; mv "$HOME/repos.new" "$HOME/repos" ;;
  repos) [ -f "$HOME/slowrepos" ] && sleep 5; touch "$HOME/repos"; printf '['; sep=''; while read -r p; do printf '%s{"name":"%s","path":"%s","indexed":true,"stale":false,"last_indexed":"2026-12-06T06:00:00Z"}' "$sep" "$(basename "$p")" "$p"; sep=','; done < "$HOME/repos"; printf ']' ;;
  config) echo "$5" >> "$HOME/excludes.log" ;;
  savings) echo '{"tokens_saved":10000,"tokens_returned":2000,"calls_counted":5,"cost_avoided_usd":{"claude-opus-5":0.5,"gpt-5.5":0.3}}' ;;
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

const ct = await import('../server/onecodetools.ts');
const { paths } = await import('../server/config.ts');
const files = new Map<string, unknown>();
const store = { read: <T>(n: string) => (files.get(n) as T) ?? null, write: (n: string, d: unknown) => void files.set(n, JSON.parse(JSON.stringify(d))) };
ct._setRelease({ version: '0.0.1', sha256: { [ct.archName()!]: SHA }, url: () => `${BASE}/g.tar.gz` });
const gh = () => ct.gortexHome();
const calls = () => (fs.existsSync(path.join(gh(), 'calls.log')) ? fs.readFileSync(path.join(gh(), 'calls.log'), 'utf8').trim().split('\n') : []);
const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, stdio: 'pipe' }).toString();

/** A real git repo with `n` files and an origin. */
function repo(name: string, n = 2, origin: string | null = null) {
  const d = path.join(ROOT, 'work', name);
  fs.mkdirSync(d, { recursive: true });
  git(d, 'init', '-q');
  for (let i = 0; i < n; i++) fs.writeFileSync(path.join(d, `f${i}.ts`), `export const x${i} = ${i};\n`);
  git(d, 'add', '-A');
  git(d, 'commit', '-qm', 'i');
  if (origin) git(d, 'remote', 'add', 'origin', origin);
  return fs.realpathSync(d);
}

after(async () => {
  server.close();
  await ct.setGortex(false).catch(() => {});
  ct._stopSupervisor();
});

test('remotes: one name for the https, ssh and scp forms', () => {
  assert.equal(ct.normRemote('https://github.com/ExampleOrg/app.git'), 'github.com/exampleorg/app');
  assert.equal(ct.normRemote('git@github.com:exampleorg/app.git'), 'github.com/exampleorg/app');
  assert.equal(ct.normRemote('ssh://git@github.com/exampleorg/app/'), 'github.com/exampleorg/app');
  assert.equal(ct.normRemote('https://user:tok@github.com/a/b'), 'github.com/a/b', 'never a credential');
  assert.equal(ct.normRemote(''), null);
});

test('the upgrade from 0.4.13: main checkouts carried over; /tmp checkouts, worktrees and missing folders dropped', () => {
  const main = repo('house', 1);
  const wtParent = path.join(ROOT, 'work', 'wts');
  fs.mkdirSync(wtParent, { recursive: true });
  git(main, 'worktree', 'add', '-q', path.join(wtParent, 'house-wt'));
  const tmpRepo = fs.mkdtempSync(path.join(TMPS, 'kriya-main-'));
  fs.mkdirSync(path.join(tmpRepo, '.git'));
  ct._reset();
  store.write('codetools.json', { graphviz: true, gortex: false, gortexEmbeddings: false, tracked: [main, path.join(wtParent, 'house-wt'), tmpRepo, path.join(ROOT, 'gone')] });
  ct.init(store);
  const v = ct.view();
  assert.equal(v.tracked, 1);
  const saved = store.read<any>('codetools.json');
  assert.deepEqual(saved.repos.map((r: any) => [r.path, r.by]), [[main, 'upgrade']]);
  assert.deepEqual(saved.tracked, [main], 'tracked stays (a rollback to 0.4.13 reads it)');
  assert.deepEqual(saved.dropped.sort(), [path.join(wtParent, 'house-wt'), tmpRepo, path.join(ROOT, 'gone')].sort());
  fs.rmSync(tmpRepo, { recursive: true, force: true });
});

test('turned on: excludes added once, the daemon under GOMEMLIMIT, the tool through the proxy; boot untracks what was not selected', async () => {
  // gortex already tracks stale things from 0.4.13 (auto-tracked worktrees, /tmp): boot untracks them.
  fs.mkdirSync(gh(), { recursive: true });
  const main = fs.realpathSync(path.join(ROOT, 'work', 'house'));
  // parallel-safe: '/tmp/kriya-main' is only a string in gortex's fake repo list (a 0.4.13 /tmp checkout); nothing is made there
  fs.writeFileSync(path.join(gh(), 'repos'), ['/tmp/kriya-main', path.join(ROOT, 'work', 'wts', 'house-wt')].join('\n') + '\n');
  ct._setStagger(10);
  await ct.setGortex(true);
  await ct._installRun();
  await ct._reconciled();
  const c = calls();
  for (const p of ['_vendor/', 'third_party/', '*.min.js', '**/package-lock.json', '*.generated.*']) assert.ok(fs.readFileSync(path.join(gh(), 'excludes.log'), 'utf8').split('\n').includes(p), p);
  assert.ok(c.includes('untrack /tmp/kriya-main --confirm'), c.join(' | '));
  assert.ok(c.includes(`untrack ${path.join(ROOT, 'work', 'wts', 'house-wt')} --confirm`));
  assert.ok(c.includes(`track ${main}`), 'the selected repo gortex lacked is tracked (no --wait)');
  assert.equal(c.filter((x) => x.startsWith('config exclude add')).length, ct.GORTEX_EXCLUDES.length);
  assert.match(fs.readFileSync(path.join(gh(), 'env.log'), 'utf8'), /GOMEMLIMIT=1536MiB/);
  const sh = fs.readFileSync(path.join(paths.userTools, 'code-graph', 'run.sh'), 'utf8');
  assert.ok(sh.includes('gortexproxy.mjs'), sh);
  assert.ok(sh.includes(`'${ct.gortexBin()}' mcp --tools 'nav,+explain_change_impact'`));
  assert.match(sh, /GOMEMLIMIT=1536MiB/);
  assert.match(sh, /git-common-dir/, 'a worktree of a selected repo gets that repo');
  // A second start (a restart of Kriya) neither adds the excludes again nor re-tracks what gortex has.
  fs.writeFileSync(path.join(gh(), 'calls.log'), '');
  ct._reset();
  ct.init(store);
  await ct._installRun();
  await ct._reconciled();
  assert.deepEqual(calls().filter((x) => x.startsWith('track') || x.startsWith('config')), [], calls().join(' | '));
});

test('Repos gortex indexes: add (a worktree adds its main checkout), refuse a non-repo or one over the file cap, remove', async () => {
  const kriya = repo('kriya-one-public', 3, 'git@github.com:exampleorg/app.git');
  const r = await ct.addRepo(kriya);
  assert.equal(r.folder, kriya);
  assert.match(r.note, /indexing/);
  await ct._trackIdle();
  assert.ok(calls().includes(`track ${kriya}`));
  git(kriya, 'worktree', 'add', '-q', path.join(ROOT, 'work', 'wts', 'kriya-0414'));
  const viaWt = await ct.addRepo(path.join(ROOT, 'work', 'wts', 'kriya-0414'));
  assert.equal(viaWt.folder, kriya, 'the main checkout, once');
  assert.equal(ct.view().tracked, 2);
  await assert.rejects(ct.addRepo(path.join(ROOT, 'work')), /not a git repo/);
  await assert.rejects(ct.addRepo('relative'), /absolute path/);
  ct._setMaxFiles(2);
  const big = repo('big', 3);
  await assert.rejects(ct.addRepo(big), /3 files.*more than the 2 gortex indexes per repo/);
  ct._setMaxFiles(null);
  await ct.removeRepo(path.join(ROOT, 'work', 'house'));
  assert.equal(ct.view().tracked, 1);
});

test('selectedFor: the repo itself, a folder in it, its worktree, another clone (same origin) yes; anything else no', () => {
  const kriya = fs.realpathSync(path.join(ROOT, 'work', 'kriya-one-public'));
  assert.equal(ct.selectedFor(kriya)?.path, kriya);
  fs.mkdirSync(path.join(kriya, 'server'), { recursive: true });
  assert.equal(ct.selectedFor(path.join(kriya, 'server'))?.path, kriya);
  assert.equal(ct.selectedFor(path.join(ROOT, 'work', 'wts', 'kriya-0414'))?.path, kriya);
  const clone = repo('other-clone', 1, 'https://github.com/ExampleOrg/app');
  assert.equal(ct.selectedFor(clone)?.path, kriya, 'same origin');
  assert.equal(ct.selectedFor(repo('house-threejs', 1)), null);
  assert.equal(ct.selectedFor(path.join(ROOT, 'work')), null);
  assert.equal(ct.selectedFor('/'), null);
});

test('code_graph_track answers at once (gortex indexes in the background) and only for a selected repo', async () => {
  const kriya = fs.realpathSync(path.join(ROOT, 'work', 'kriya-one-public'));
  fs.writeFileSync(path.join(gh(), 'slow'), '');
  fs.writeFileSync(path.join(gh(), 'repos'), '');
  const t = Date.now();
  const r = await ct.track(path.join(ROOT, 'work', 'wts', 'kriya-0414'));
  assert.ok(Date.now() - t < 1000, `${Date.now() - t} ms`);
  assert.equal(r.folder, kriya);
  assert.match(r.note, /indexing in the background/);
  await assert.rejects(ct.track(path.join(ROOT, 'work', 'house-threejs')), (e: any) => e.status === 409 && /not one of the repos .*Repos gortex indexes/.test(e.message));
  fs.rmSync(path.join(gh(), 'slow'));
  await ct._trackIdle();
  assert.ok(!calls().some((c) => c.includes('kriya-0414')), 'the worktree itself is never tracked');
});

test('the card answers fast while gortex is slow, and shows the daemon\'s state and memory', async () => {
  fs.writeFileSync(path.join(gh(), 'slowrepos'), '');
  ct._clearCaches();
  const t = Date.now();
  const v = await ct.cardView();
  assert.ok(Date.now() - t < 2500, `cardView took ${Date.now() - t} ms`);
  fs.rmSync(path.join(gh(), 'slowrepos'));
  assert.equal(typeof v.gortex.supervisor.state, 'string');
  assert.equal(v.gortex.limits.goMemLimitMB, 1536);
  assert.equal(v.gortex.limits.maxMB, 3072);
});

test('the supervisor: over the hard limit the daemon is killed and restarted with backoff; low memory waits', async () => {
  ct._setSupervisor({ tickMs: 50, backoffMs: 100 });
  ct._stopSupervisor(); // ticked by hand here
  await ct._supervisorTick();
  const pid1 = Number(fs.readFileSync(path.join(gh(), '.gortex', 'cache', 'daemon.pid'), 'utf8'));
  assert.ok(pid1 > 0);
  ct._setRss(() => 4000);
  await ct._supervisorTick();
  const s = ct.supervisorState();
  assert.equal(s.state, 'backoff');
  assert.match(s.lastKill!, /used 4000 MB \(limit 3072 MB\)/);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(await ct._alive(pid1), false, 'the old daemon is gone');
  const st = JSON.parse(fs.readFileSync(path.join(gh(), 'kriya-state.json'), 'utf8'));
  assert.equal(st.state, 'backoff', 'the proxy reads why');
  ct._setRss(() => 200);
  await new Promise((r) => setTimeout(r, 150));
  await ct._supervisorTick();
  assert.equal(ct.supervisorState().state, 'up');
  assert.equal(ct.supervisorState().restarts, 1);
  // The next kill waits twice as long.
  ct._setRss(() => 5000);
  await ct._supervisorTick();
  assert.ok(ct.supervisorState().nextTryAt! - Date.now() > 120, 'backoff doubled');
  // Not enough free memory: it waits instead of starting.
  ct._setRss(null);
  ct._setMemAvailable(() => 500);
  await new Promise((r) => setTimeout(r, 250));
  await ct._supervisorTick();
  assert.equal(ct.supervisorState().state, 'memory');
  ct._setMemAvailable(null);
  ct._setSupervisor(null);
});

test('savings by repo: from gortex\'s ledger, the $ from its price for the model', async () => {
  const kriya = fs.realpathSync(path.join(ROOT, 'work', 'kriya-one-public'));
  fs.writeFileSync(path.join(gh(), 'repos'), kriya + '\n');
  const db = new DatabaseSync(path.join(gh(), '.gortex', 'sidecar.sqlite'));
  db.exec(`CREATE TABLE savings_events (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL DEFAULT 0, session_id TEXT NOT NULL DEFAULT '', tool TEXT NOT NULL DEFAULT '', repo TEXT NOT NULL DEFAULT '', language TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', client TEXT NOT NULL DEFAULT '', returned INTEGER NOT NULL DEFAULT 0, saved INTEGER NOT NULL DEFAULT 0)`);
  const ins = db.prepare('INSERT INTO savings_events (tool, repo, returned, saved) VALUES (?, ?, ?, ?)');
  ins.run('explore', 'kriya-one-public', 1000, 7500);
  ins.run('get_symbol_source', 'kriya-one-public', 500, 500);
  ins.run('explore', 'house-threejs', 500, 2000);
  db.close();
  ct._clearCaches();
  const s = await ct.savings();
  assert.equal(s.model, 'claude-opus-5');
  assert.equal(s.total.saved, 10000);
  assert.equal(s.total.usd, 0.5);
  const k = s.byRepo.find((r) => r.repo === 'kriya-one-public')!;
  assert.deepEqual([k.saved, k.returned, k.calls, k.path], [8000, 1500, 2, kriya]);
  assert.equal(k.usd, 0.4, '8000 of 10000 tokens of $0.50');
  assert.equal(s.byRepo[0]!.repo, 'kriya-one-public', 'most saved first');
});

test('workers: the code-graph tool only for a folder in a selected repo (a worktree of one included), never elsewhere', async () => {
  const w = await import('../server/workers.ts');
  const kriya = fs.realpathSync(path.join(ROOT, 'work', 'kriya-one-public'));
  assert.deepEqual(w.codeGraphOnlyInSelected(['code-graph', 'browser'], kriya), ['code-graph', 'browser']);
  assert.deepEqual(w.codeGraphOnlyInSelected(['code-graph', 'browser'], path.join(ROOT, 'work', 'wts', 'kriya-0414')), ['code-graph', 'browser']);
  assert.deepEqual(w.codeGraphOnlyInSelected(['code-graph', 'browser'], path.join(ROOT, 'work', 'house-threejs')), ['browser']);
  assert.deepEqual(w.codeGraphOnlyInSelected(['code-graph'], path.join(ROOT, 'tmp')), []);
});
