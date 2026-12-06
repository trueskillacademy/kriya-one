import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { tmpDir } from './harness.ts';

// The 5 Dec bug (0.4.14 GX): after a restart the tools' start-up check (toolguard.ts) ran the code-graph tool while the
// gortex daemon was still warming up; `gortex mcp` exited with "gortex daemon is unavailable and embedded MCP mode is
// disabled", the check failed and the tool's update was rolled back. Here a fake gortex whose daemon takes 2 s to come
// up (and whose `mcp` fails like that while it is down): 0.4.13's run.sh is rolled back (the bug, reproduced); the
// 0.4.14 tool passes, with a slow daemon and with one that never comes up.

const HOME = tmpDir('kriya-gxboot-');
process.env.UPA_HOME = HOME;
process.env.UPA_TOOLS = 'none';
process.env.UPA_GORTEX_CHECK_WAIT_MS = '8000';
delete process.env.UPA_SESSION_USER;

const ROOT = path.join(HOME, 'fake');
fs.mkdirSync(ROOT, { recursive: true });
const SOCKD = `const net=require('node:net');const fs=require('node:fs');const s=process.argv[1];try{fs.rmSync(s)}catch{};net.createServer(c=>c.end()).listen(s);setTimeout(()=>{},1e9)`;
const MCP = `let b='';process.stdin.setEncoding('utf8');process.stdin.on('data',d=>{b+=d;let i;while((i=b.indexOf('\\n'))>=0){const l=b.slice(0,i);b=b.slice(i+1);if(!l.trim())continue;const m=JSON.parse(l);if(m.method==='initialize')process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:m.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'gortex',version:'fake'}}})+'\\n');}});`;
fs.writeFileSync(path.join(ROOT, 'sockd.js'), SOCKD);
fs.writeFileSync(path.join(ROOT, 'mcp.js'), MCP);
const FAKE = `#!/bin/sh
C="$HOME/.gortex/cache"; mkdir -p "$C"
alive() { [ -f "$C/daemon.pid" ] && kill -0 "$(cat "$C/daemon.pid")" 2>/dev/null; }
case "$1" in
  daemon) case "$2" in
    status) alive && exit 0; exit 1 ;;
    start) alive && exit 1; [ -f "$HOME/never" ] && { echo 'daemon exited during startup' >&2; exit 1; }
      ( sleep 2; "${process.execPath}" "${ROOT}/sockd.js" "$C/daemon.sock" & echo $! > "$C/daemon.pid" ) >/dev/null 2>&1 &
      echo '[gortex daemon] detached' ;;
    stop) alive && kill "$(cat "$C/daemon.pid")"; rm -f "$C/daemon.pid" "$C/daemon.sock" ;;
  esac ;;
  mcp) [ -S "$C/daemon.sock" ] || { echo 'Error: gortex daemon is unavailable and embedded MCP mode is disabled' >&2; exit 1; }
    exec "${process.execPath}" "${ROOT}/mcp.js" ;;
  repos) echo '[]' ;;
esac
`;
fs.writeFileSync(path.join(ROOT, 'gortex'), FAKE, { mode: 0o755 });
const TGZ = path.join(ROOT, 'g.tgz');
execFileSync('tar', ['-czf', TGZ, '-C', ROOT, 'gortex']);
const SHA = crypto.createHash('sha256').update(fs.readFileSync(TGZ)).digest('hex');
const server = http.createServer((_q, res) => res.writeHead(200).end(fs.readFileSync(TGZ)));

let ct: typeof import('../server/onecodetools.ts');
let guard: typeof import('../server/toolguard.ts');
const TOOL = () => path.join(HOME, 'tools', 'code-graph');
const files = new Map<string, unknown>();
const store = { read: <T>(n: string) => (files.get(n) as T) ?? null, write: (n: string, d: unknown) => void files.set(n, JSON.parse(JSON.stringify(d))) };
const git = (...a: string[]) => spawnSync('git', ['-C', TOOL(), ...a], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } }).stdout.trim();
const result = (rs: { slug: string; result: string }[]) => rs.find((r) => r.slug === 'code-graph')?.result;

before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  ct = await import('../server/onecodetools.ts');
  guard = await import('../server/toolguard.ts');
  (await import('../server/store.ts')).store.load();
  ct._setRelease({ version: '0.0.1', sha256: { [ct.archName()!]: SHA }, url: () => `${base}/g.tgz` });
  ct.init(store);
});
after(async () => {
  await ct.setGortex(false).catch(() => {});
  server.close();
});

const stopDaemon = async () => {
  await ct.stopDaemon();
  ct._stopSupervisor();
};

test('0.4.13\'s tool (run.sh runs gortex mcp itself): a check while the daemon warms up fails and rolls the tool back', async () => {
  await ct.setGortex(true);
  await ct._installRun();
  await stopDaemon();
  // 0.4.13's run.sh, as it was on 5 Dec.
  const old = (extra: string) => `#!/bin/sh\nHOME='${ct.gortexHome()}'; export HOME\n${extra}exec '${ct.gortexBin()}' mcp --tools 'nav,+explain_change_impact' "$@"\n`;
  fs.writeFileSync(path.join(TOOL(), 'run.sh'), old(''));
  await guard.guardTools('boot');
  await stopDaemon();
  fs.writeFileSync(path.join(TOOL(), 'run.sh'), old("cd '/somewhere' 2>/dev/null\n"));
  // The daemon is started (the boot), and the check runs before it is up: 0.4.13 did both at once.
  void ct.startDaemon();
  const preps = await import('../server/toolguard.ts');
  preps.beforeStartCheck('code-graph', async () => {}); // 0.4.13 had no wait
  const r = await guard.guardTools('boot');
  assert.equal(result(r), 'rolled back');
  assert.match(git('log', '-3', '--format=%s'), /Revert/);
});

test('0.4.14: the check waits for the slow daemon (2 s) and passes: no rollback', async () => {
  await stopDaemon();
  // Back to 0.4.14's wait (onecodetools registers it when imported; the test above replaced it).
  ct._registerCheckWait();
  ct.writeTool();
  await guard.guardTools('boot');
  await stopDaemon();
  await ct.addRepo(process.cwd()).catch(() => {}); // a selected repo changes run.sh (as a restart after an update does)
  ct.writeTool();
  fs.appendFileSync(path.join(TOOL(), 'run.sh'), '# changed\n');
  const t = Date.now();
  const r = await guard.guardTools('boot');
  assert.equal(result(r), 'committed', JSON.stringify(r));
  assert.ok(Date.now() - t >= 1500, 'it waited for the daemon');
  assert.equal(ct.supervisorState().state, 'up');
  assert.doesNotMatch(git('log', '-1', '--format=%s'), /Revert/);
});

test('0.4.14: a daemon that never comes up still passes the check (the proxy answers initialize), within the wait', async () => {
  await stopDaemon();
  fs.writeFileSync(path.join(ct.gortexHome(), 'never'), '');
  fs.appendFileSync(path.join(TOOL(), 'run.sh'), '# changed again\n');
  const t = Date.now();
  const r = await guard.guardTools('boot');
  assert.equal(result(r), 'committed', JSON.stringify(r));
  assert.ok(Date.now() - t < 30_000, `${Date.now() - t} ms`);
  fs.rmSync(path.join(ct.gortexHome(), 'never'));
});
