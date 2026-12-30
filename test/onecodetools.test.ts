import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';

// Kriya One's code tools (server/onecodetools.ts): gortex installed from a local fake release (a tar.gz served on
// 127.0.0.1 with its sha256; a wrong sha256 is refused and nothing is installed), the code-graph tool's manifest
// written (and in the sessions' mcp.json) and removed again, its daemon started and stopped, code_graph_track on a
// git repo, the master's CLAUDE.md section, and the settings registered with the right approvals.

const ROOT = tmpDir('kriya-codetools-');
const HOME = path.join(ROOT, 'agent');
process.env.UPA_HOME = HOME;
process.env.UPA_TOOLS = 'none';
delete process.env.UPA_SESSION_USER;
delete process.env.UPA_SERVICES_FILE;

// A fake gortex: answers the commands Kriya runs, keeps its "daemon" and repos as files in its HOME, logs each call.
const FAKE = `#!/bin/sh
echo "$*" >> "$HOME/calls.log"
case "$1" in
  daemon) case "$2" in
    status) [ -f "$HOME/running" ] && { echo '{"pid":1}'; exit 0; }; echo 'daemon not reachable' >&2; exit 1 ;;
    start) [ -f "$HOME/running" ] && exit 1; if [ -f "$HOME/race" ]; then rm "$HOME/race"; (sleep 0.3; touch "$HOME/running") & echo 'daemon exited during startup' >&2; exit 1; fi; touch "$HOME/running"; mkdir -p "$HOME/.gortex/cache"; sleep 300 >/dev/null 2>&1 & echo $! > "$HOME/.gortex/cache/daemon.pid"; echo '[gortex daemon] detached' ;;
    stop) rm -f "$HOME/running"; [ -f "$HOME/.gortex/cache/daemon.pid" ] && kill "$(cat "$HOME/.gortex/cache/daemon.pid")" 2>/dev/null; rm -f "$HOME/.gortex/cache/daemon.pid"; echo '[gortex daemon] stopped' ;;
  esac ;;
  track) echo "start $2" >> "$HOME/order"; [ -f "$HOME/slow" ] && sleep 0.2; echo "$2" >> "$HOME/repos"; echo "end $2" >> "$HOME/order"; echo "[gortex] tracked $2" ;;
  untrack) grep -vx "$2" "$HOME/repos" > "$HOME/repos.new"; mv "$HOME/repos.new" "$HOME/repos" ;;
  repos) printf '['; sep=''; while read -r p; do printf '%s{"name":"%s","path":"%s","indexed":true,"stale":false,"last_indexed":"2026-11-29T06:00:00Z"}' "$sep" "$(basename "$p")" "$p"; sep=','; done < "$HOME/repos"; printf ']' ;;
  version) echo 'gortex v0.0.1-fake' ;;
esac
`;
const PKG = path.join(ROOT, 'pkg');
fs.mkdirSync(PKG, { recursive: true });
fs.writeFileSync(path.join(PKG, 'gortex'), FAKE, { mode: 0o755 });
fs.writeFileSync(path.join(PKG, 'README.md'), 'fake');
const TGZ = path.join(ROOT, 'gortex_linux_test.tar.gz');
execFileSync('tar', ['-czf', TGZ, '-C', PKG, 'gortex', 'README.md']);
const SHA = crypto.createHash('sha256').update(fs.readFileSync(TGZ)).digest('hex');
let served = 0;
const server = http.createServer((req, res) => {
  served++;
  if (req.url === '/v0.0.1/gortex.tar.gz') return res.writeHead(200, { 'content-length': fs.statSync(TGZ).size }).end(fs.readFileSync(TGZ));
  res.writeHead(404).end();
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

const ct = await import('../server/onecodetools.ts');
const tools = await import('../server/tools.ts');
const reg = await import('../server/onesettingsreg.ts');
const { paths } = await import('../server/config.ts');
const files = new Map<string, unknown>();
const store = { read: <T>(n: string) => (files.get(n) as T) ?? null, write: (n: string, d: unknown) => void files.set(n, JSON.parse(JSON.stringify(d))) };
const arch = ct.archName()!;
const release = (sha: string) => ct._setRelease({ version: '0.0.1', sha256: { [arch]: sha }, url: (v) => `${BASE}/v${v}/gortex.tar.gz` });
const calls = () => fs.readFileSync(path.join(ct.gortexHome(), 'calls.log'), 'utf8').trim().split('\n');
const toolManifest = () => path.join(paths.userTools, 'code-graph', 'manifest.json');

after(() => server.close());

test('the settings: registered with the right approvals and categories', () => {
  const s = Object.fromEntries(reg.oneSettings().map((x) => [x.key, x]));
  assert.equal(s['codetools.graphviz']?.approval, 'none');
  assert.equal(s['codetools.gortex']?.approval, 'ask', 'it downloads and runs a program');
  assert.equal(s['codetools.gortexEmbeddings']?.approval, 'ask', 'it sends code to a service');
  assert.equal(s['files.search']?.approval, 'ask', 'it sends file text to the embedding service');
  assert.equal(s['files.folders']?.approval, 'ask');
  assert.equal(s['files.promptStyle']?.approval, 'none');
  assert.equal(s['files.dims']?.approval, 'none');
  for (const k of ['codetools.graphviz', 'codetools.gortex', 'files.search', 'files.folders', 'files.promptStyle', 'files.dims']) assert.equal(s[k]!.category, 'code', k);
  ct.init(store);
  assert.equal(s['codetools.graphviz']!.get(), true, 'Graphviz on by default');
  assert.equal(s['codetools.gortex']!.get(), false, 'gortex off by default');
  assert.match(ct.codeToolsSection(), /dot -Tsvg/);
  assert.doesNotMatch(ct.codeToolsSection(), /code_graph_track/);
});

test('the pinned release: a version and a sha256 for both Linux architectures', () => {
  assert.match(ct.GORTEX_VERSION, /^\d+\.\d+\.\d+$/);
  for (const a of ['amd64', 'arm64']) assert.match(ct.GORTEX_SHA256[a]!, /^[0-9a-f]{64}$/, a);
});

test('a wrong sha256: refused, nothing installed, no tool', async () => {
  release('0'.repeat(64));
  const r = await ct.setGortex(true);
  assert.match(r.note, /Downloading gortex 0\.0\.1/);
  await ct._installRun();
  const v = await ct.cardView();
  assert.equal(v.gortex.install.phase, 'error');
  assert.match(v.gortex.install.error!, /checksum is wrong .*refused and deleted/);
  assert.equal(v.gortex.installed, false);
  assert.ok(!fs.existsSync(ct.gortexBin()));
  assert.ok(!fs.existsSync(toolManifest()));
  assert.deepEqual(fs.readdirSync(path.join(HOME, 'opt', 'gortex')), [], 'the partial download is deleted');
  await ct.setGortex(false);
});

test('the right sha256: downloaded, verified, unpacked; the code-graph tool in the sessions; the daemon started', async () => {
  release(SHA);
  await ct.setGortex(true);
  await ct._installRun();
  const v = await ct.cardView();
  assert.equal(v.gortex.install.error, null);
  assert.equal(v.gortex.install.phase, 'ready');
  assert.equal(v.gortex.installed, true);
  assert.equal(v.gortex.daemon, true);
  assert.equal(fs.statSync(ct.gortexBin()).mode & 0o777, 0o755);
  assert.equal(ct.gortexBin(), path.join(HOME, 'opt', 'gortex', '0.0.1', 'gortex'));
  const m = JSON.parse(fs.readFileSync(toolManifest(), 'utf8'));
  assert.equal(m.slug, 'code-graph');
  assert.equal(m.workers, true);
  assert.deepEqual(m.mcp, { command: 'sh', args: ['run.sh'] });
  assert.match(m.description, /how code is organised/);
  const sh = fs.readFileSync(path.join(paths.userTools, 'code-graph', 'run.sh'), 'utf8');
  assert.ok(sh.includes(`HOME='${ct.gortexHome()}'`));
  assert.match(sh, /GORTEX_TELEMETRY=0; DO_NOT_TRACK=1/);
  // 0.4.14: through the proxy (gortexproxy.mjs: "warming up / unavailable" at once), with gortex's memory limit.
  assert.ok(sh.includes(`gortexproxy.mjs' '${ct.gortexBin()}' mcp --tools 'nav,+explain_change_impact'`), sh);
  assert.match(sh, /GOMEMLIMIT=1536MiB; export GOMEMLIMIT/);
  assert.ok(!/ init| install/.test(sh), 'MCP only: never gortex init / install (no hooks)');
  // In the sessions' mcp.json: the master's and, by default, workers'.
  const all = tools.mcpServersFor('tok', 'all');
  // TL1: like every tool in this folder, through the runner that reads its manifest and restarts it when it changed.
  assert.equal(all['code-graph']?.command, process.execPath);
  assert.deepEqual(all['code-graph']?.args, [paths.toolRun, path.join(paths.userTools, 'code-graph')]);
  assert.ok(tools.workerDefaultTools().includes('code-graph'));
  assert.ok(calls().includes(`daemon start --detach --tools nav,+explain_change_impact`), calls().join(' | '));
  // A second turn-on downloads nothing again.
  const before = served;
  await ct.setGortex(true);
  await ct._installRun();
  assert.equal(served, before);
});

test('code_graph_track: a selected repo is tracked (in the background) and listed; another folder, or a missing one, is refused; remove', async () => {
  const repo = path.join(ROOT, 'work', 'kriya');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  await assert.rejects(ct.track(repo), /not one of the repos the user picked/, '0.4.14: only the repos the user selected');
  await ct.addRepo(repo);
  const r = await ct.track(repo);
  assert.equal(r.folder, fs.realpathSync(repo));
  await ct._trackIdle();
  assert.ok(calls().includes(`track ${fs.realpathSync(repo)}`), 'no --wait: nobody waits for the index');
  await assert.rejects(ct.addRepo(path.join(ROOT, 'work')), /not a git repo/);
  await assert.rejects(ct.track(path.join(ROOT, 'work')), /not one of the repos/);
  // GIT_CEILING_DIRECTORIES stops gitInfo() from climbing past a ceiling directory.
  const nested = path.join(repo, 'sub');
  fs.mkdirSync(nested, { recursive: true });
  const prevCeiling = process.env.GIT_CEILING_DIRECTORIES;
  process.env.GIT_CEILING_DIRECTORIES = repo;
  try {
    assert.equal(ct.gitInfo(nested), null);
  } finally {
    if (prevCeiling === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
    else process.env.GIT_CEILING_DIRECTORIES = prevCeiling;
  }
  await assert.rejects(ct.track(path.join(ROOT, 'nope')), /doesn't exist/);
  await assert.rejects(ct.track('relative/path'), /absolute path/);
  const v = await ct.cardView();
  assert.deepEqual(v.gortex.repos.map((x) => [x.name, x.indexed]), [['kriya', true]]);
  assert.match(ct.codeToolsSection(), /code_graph_track\(\{folder\}\)/);
  const sh = fs.readFileSync(path.join(paths.userTools, 'code-graph', 'run.sh'), 'utf8');
  assert.ok(sh.includes('unset XDG_CACHE_HOME XDG_RUNTIME_DIR'), 'an OpenCode worker\'s XDG folders don\'t hide the daemon');
  const k = fs.realpathSync(repo);
  // 0.4.15 GX4: a worktree of a selected repo stays in its own folder (gortex overlays it); elsewhere: the repo.
  assert.ok(sh.includes(`case "$PWD/" in '${k}/'*) ;; *) case "$main/" in '${k}/'*) ;; *) cd '${k}' 2>/dev/null ;; esac ;; esac`), sh);
  await ct.untrack(k);
  await ct._trackIdle();
  assert.ok(calls().includes(`untrack ${k} --confirm`));
  assert.deepEqual((await ct.cardView()).gortex.repos, []);
  await ct.addRepo(repo);
});

test('tracks run one at a time (three workers spawned together must not race gortex\'s index)', async () => {
  const repos = ['a', 'b', 'c'].map((n) => path.join(ROOT, 'work', `par-${n}`));
  for (const r of repos) fs.mkdirSync(path.join(r, '.git'), { recursive: true });
  const home = ct.gortexHome();
  fs.writeFileSync(path.join(home, 'slow'), '');
  fs.rmSync(path.join(home, 'order'), { force: true });
  await Promise.all(repos.map((r) => ct.addRepo(r)));
  await ct._trackIdle();
  fs.rmSync(path.join(home, 'slow'));
  const order = fs.readFileSync(path.join(home, 'order'), 'utf8').trim().split('\n').map((l) => l.split(' ')[0]);
  assert.ok(order.length >= 6 && order.every((x, i) => x === (i % 2 ? 'end' : 'start')), `no two tracks overlap: ${order.join(' ')}`);
  // A failed one doesn't stop the queue.
  await assert.rejects(ct.track(path.join(ROOT, 'nope')), /doesn't exist/);
  await ct.track(repos[0]!);
  for (const r of repos) await ct.untrack(fs.realpathSync(r));
  await ct._trackIdle();
});

test('the routes: GET the card, POST graphviz off, a bad value is a 400', async () => {
  const out: { status: number; body: any }[] = [];
  const ctx = { json: (_r: unknown, status: number, body: unknown) => void out.push({ status, body }), readJson: async (req: any) => req.body };
  const res = {} as http.ServerResponse;
  assert.equal(await ct.route({} as http.IncomingMessage, res, '/api/one/codetools', 'GET', ctx), true);
  assert.equal(out.at(-1)!.body.gortex.on, true);
  await ct.route({ body: { graphviz: false } } as any, res, '/api/one/codetools', 'POST', ctx);
  assert.equal(out.at(-1)!.body.state.graphviz.on, false);
  assert.doesNotMatch(ct.codeToolsSection(), /dot -Tsvg/);
  await ct.route({ body: { graphviz: 'maybe' } } as any, res, '/api/one/codetools', 'POST', ctx);
  assert.equal(out.at(-1)!.status, 400);
  assert.equal(await ct.route({} as any, res, '/api/one/codetools/nope', 'GET', ctx), false);
  await ct.route({ body: { graphviz: true } } as any, res, '/api/one/codetools', 'POST', ctx);
});

test('turned off: the tool leaves the next session\'s mcp.json, the daemon stops, the download stays; Remove download', async () => {
  const r = await ct.setGortex(false);
  assert.match(r.note, /gortex is off/);
  assert.ok(!fs.existsSync(toolManifest()));
  assert.equal(tools.mcpServersFor('tok', 'all')['code-graph'], undefined);
  assert.ok(calls().includes('daemon stop'));
  assert.ok(fs.existsSync(ct.gortexBin()), 'the binary is kept');
  assert.doesNotMatch(ct.codeToolsSection(), /code_graph_track/);
  assert.deepEqual(store.read<{ gortex: boolean }>('codetools.json')!.gortex, false);
  await ct.removeDownload();
  assert.ok(!fs.existsSync(path.join(HOME, 'opt', 'gortex')));
  await assert.rejects(ct.track(path.join(ROOT, 'work', 'kriya')), /gortex\) is off/);
});

test('the setting through the registry (what settings_change calls)', async () => {
  const s = reg.oneSetting('codetools.gortex')!;
  await assert.rejects(Promise.resolve().then(() => s.set!('sometimes')), /on or off/);
  const g = reg.oneSetting('codetools.graphviz')!;
  assert.match((await g.set!('off')).note!, /off/);
  assert.equal(g.get(), false);
  await g.set!(true);
});

test('a start that loses the race to a session\'s own gortex mcp: waits for that daemon, no error', async () => {
  release(SHA);
  ct._setDaemonWait(100);
  await ct.setGortex(true);
  await ct._installRun();
  await ct.stopDaemon();
  fs.writeFileSync(path.join(ct.gortexHome(), 'race'), '');
  await ct.startDaemon();
  assert.equal(await ct.daemonRunning(), true);
  await ct.setGortex(false);
});
