import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';

// 0.4.14 GX, gortex for host workers on joined machines (server/hosts/gortexhost.ts, hostlink.ts, enginehost.ts):
// a machine's gortexSetup caps are cleaned; its workers get Kriya Host's `gortex-mcp` proxy as the code-graph MCP
// server only while the code graph is on here and some repo is selected; the engines' configs use that command (with
// KRIYA_HOST_HOME for a second Kriya Host); an older Kriya Host's bare path still works for the old shapes.

const ROOT = tmpDir('kriya-gxhosts-');
process.env.UPA_HOME = path.join(ROOT, 'agent');
process.env.UPA_TOOLS = 'none';
delete process.env.UPA_SESSION_USER;

const FAKE = `#!/bin/sh
C="$HOME/.gortex/cache"; mkdir -p "$C"
case "$1 $2" in
  "daemon status") [ -f "$C/daemon.pid" ] && kill -0 "$(cat "$C/daemon.pid")" 2>/dev/null && exit 0; exit 1 ;;
  "daemon start") sleep 300 >/dev/null 2>&1 & echo $! > "$C/daemon.pid" ;;
  "daemon stop") [ -f "$C/daemon.pid" ] && kill "$(cat "$C/daemon.pid")" 2>/dev/null; rm -f "$C/daemon.pid" ;;
esac
case "$1" in repos) echo '[]' ;; esac
`;
const PKG = path.join(ROOT, 'pkg');
fs.mkdirSync(PKG, { recursive: true });
fs.writeFileSync(path.join(PKG, 'gortex'), FAKE, { mode: 0o755 });
const TGZ = path.join(ROOT, 'g.tgz');
execFileSync('tar', ['-czf', TGZ, '-C', PKG, 'gortex']);
const SHA = crypto.createHash('sha256').update(fs.readFileSync(TGZ)).digest('hex');
const server = http.createServer((_q, res) => res.writeHead(200).end(fs.readFileSync(TGZ)));
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));

const ct = await import('../server/onecodetools.ts');
const hostlink = await import('../server/hosts/hostlink.ts');
const gh = await import('../server/hosts/gortexhost.ts');
const { engineFiles } = await import('../server/hosts/enginehost.ts');
const files = new Map<string, unknown>();
ct._setRelease({ version: '0.0.1', sha256: { [ct.archName()!]: SHA }, url: () => `http://127.0.0.1:${(server.address() as { port: number }).port}/g` });
ct.init({ read: <T>(n: string) => (files.get(n) as T) ?? null, write: (n, d) => void files.set(n, d) });
after(async () => {
  await ct.setGortex(false);
  server.close();
});

const SETUP = { path: '/home/u/.kriya-host/harnesses/bin/gortex', version: '0.64.11', by: 'kriya', pinned: '0.64.11', supported: true, mcp: ['/home/u/.local/bin/kriya-host', 'gortex-mcp'], daemon: { state: 'up', pid: 42, rssMB: 900, peakMB: 1500, restarts: 1, lastKill: 'it used 3400 MB (limit 3072 MB)' } };

test('the caps: gortexSetup cleaned (bad states, control characters and odd argv dropped); absent from an older Kriya Host', () => {
  const c = hostlink.cleanGortexSetup({ ...SETUP, version: 'v0.64.11', daemon: { ...SETUP.daemon, state: 'exploding' }, install: { state: 'running', version: '0.64.11', bytes: 10, total: 100, error: 'a\u0007b' } })!;
  assert.equal(c.version, '0.64.11');
  assert.equal(c.daemon!.state, 'off');
  assert.equal(c.install!.error, 'a b');
  assert.deepEqual(c.mcp, SETUP.mcp);
  assert.equal(hostlink.cleanGortexSetup({ ...SETUP, mcp: ['x\nrm -rf /'] })!.mcp, null);
  assert.equal(hostlink.cleanGortexSetup(null), null);
  const old = hostlink.cleanHarnessSetup({ node: '', npm: false, prefix: '/p', native: true, gortex: '/usr/bin/gortex', installs: [] })!;
  assert.equal('gortexSetup' in old, false);
});

test('the code-graph server for a worker there: only with the code graph on here, a repo selected, and Kriya Host\'s gortex', async () => {
  const j = { caps: { harnessSetup: { gortexSetup: SETUP } } } as any;
  assert.equal(gh.codeGraphServer(j, '/home/u/.kriya-host'), null, 'the code graph is off here');
  await ct.setGortex(true);
  await ct._installRun();
  assert.equal(gh.codeGraphServer(j, '/home/u/.kriya-host'), null, 'no repo selected');
  const repo = path.join(ROOT, 'kriya-one-public');
  fs.mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: repo });
  execFileSync('git', ['remote', 'add', 'origin', 'git@github.com:TrueSkillAcademy/kriya-one.git'], { cwd: repo });
  await ct.addRepo(repo);
  assert.deepEqual(gh.selectedRemotes(), ['github.com/trueskillacademy/kriya-one']);
  assert.deepEqual(gh.codeGraphServer(j, '/home/u/.kriya-host'), { command: '/home/u/.local/bin/kriya-host', args: ['gortex-mcp'], env: { KRIYA_HOST_HOME: '/home/u/.kriya-host' } });
  assert.equal(gh.codeGraphServer({ caps: { harnessSetup: { gortexSetup: { ...SETUP, mcp: null } } } } as any, null), null, 'the user\'s own gortex: not through Kriya');
  assert.equal(gh.codeGraphServer({ caps: { harnessSetup: { gortex: '/usr/bin/gortex' } } } as any, null), null, 'an older Kriya Host');
});

test('the engines\' configs there use the proxy command; an older Kriya Host\'s bare path keeps the old shape', () => {
  const W = { id: 'hw1', allow: [], extraDirs: [], endpoint: { url: 'http://192.0.2.20:8888/v1', api: 'openai', model: 'Inkling-2-Mini' } } as any;
  const cmd = { command: '/k/kriya-host', args: ['gortex-mcp'], env: { KRIYA_HOST_HOME: '/k/.kriya-host' } };
  const oc = JSON.parse(engineFiles('opencode', W, 'http://k/hw/mcp', cmd)[0]!.content);
  assert.deepEqual(oc.mcp.gortex, { type: 'local', command: ['/k/kriya-host', 'gortex-mcp'], environment: { KRIYA_HOST_HOME: '/k/.kriya-host' }, enabled: true });
  const pi = JSON.parse(engineFiles('pi', W, 'http://k/hw/mcp', cmd).find((f) => f.name === 'pi/mcp.json')!.content);
  assert.equal(pi.mcpServers['code-graph'].command, '/k/kriya-host');
  assert.deepEqual(pi.mcpServers['code-graph'].args, ['gortex-mcp']);
  const qw = JSON.parse(engineFiles('qwen', W, 'http://k/hw/mcp', cmd)[0]!.content);
  assert.equal(qw.mcpServers['code-graph'].command, '/k/kriya-host');
  const old = JSON.parse(engineFiles('opencode', W, 'http://k/hw/mcp', '/opt/gortex')[0]!.content);
  assert.deepEqual(old.mcp.gortex.command, ['/opt/gortex', 'mcp', '--tools', 'nav,+explain_change_impact']);
});
