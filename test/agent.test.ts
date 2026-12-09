import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// The agent-container settings: per-agent cookie, the secrets
// file, UPA_TOOLS, UPA_TOOL_ENV, UPA_ADD_DIRS and CLAUDE_CONFIG_DIR. Boots the real server (agents off).

const REPO = path.resolve(import.meta.dirname, '..');
const HOME = tmpDir('upa-agent-test-');
const RUN = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-agent-run-'));
// A free port picked by the OS (fixed ranges collide with services and other test runs on this box).
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const AGENT = 't-unit';
const PASSWORD = 'from the secrets file';
const SECRETS_FILE = path.join(RUN, 'secrets.json');
const ENV = {
  UPA_HOME: HOME,
  UPA_AGENT_ID: AGENT,
  UPA_AGENT_NAME: 'Unit',
  UPA_COOKIE_NAME: `kriya_auth_${AGENT}`,
  UPA_SECRETS_FILE: SECRETS_FILE,
  UPA_TOOLS: 'file-downloader,music-player',
  UPA_TOOL_ENV: 'TEST_SERVICE_URL,TEST_UNSET_VAR',
  TEST_SERVICE_URL: 'http://service.test:1234',
  UPA_ADD_DIRS: '/srv/one:/srv/two',
  UPA_NODE_MODULES: path.join(REPO, 'node_modules'),
};
let server: ChildProcess;

before(async () => {
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'secrets.env'), 'ONLY_ENV=env\nBOTH=from-env-file\n');
  fs.writeFileSync(SECRETS_FILE, JSON.stringify({ UPA_PASSWORD: PASSWORD, BOTH: 'from-secrets-json', ONLY_JSON: 'json' }));
  // A user tool always loads, whatever UPA_TOOLS says.
  fs.mkdirSync(path.join(HOME, 'tools', 'my-tool'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'tools', 'my-tool', 'manifest.json'), JSON.stringify({ slug: 'my-tool', name: 'Mine', description: 'x', mcp: { command: 'node', args: ['mcp.mjs'] } }));
  const env: NodeJS.ProcessEnv = { ...process.env, ...ENV, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_TMUX_SOCKET: `upa-test-${PORT}` };
  delete env.UPA_PASSWORD;
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
});

after(() => {
  server?.kill();
  spawnSync('tmux', ['-L', `upa-test-${PORT}`, 'kill-server']);
  fs.rmSync(RUN, { recursive: true, force: true });
});

test('/healthz names the agent', async () => {
  const r = await fetch(`${BASE}/healthz`);
  const hz = (await r.json()) as any;
  assert.deepEqual({ ok: hz.ok, agent: hz.agent, version: hz.version, master: hz.master }, { ok: true, agent: AGENT, version: '0.4.17-dev.6', master: 'stopped' });
  // 0.4.14: the event-loop lag, the jobs process and the state file's last write, from memory.
  assert.equal(typeof hz.lag.p99Ms, 'number');
  assert.equal(hz.stateWrite, 'ok');
  assert.equal(typeof hz.jobs.up, 'boolean');
});

test('the password comes from the secrets file and the cookie is per agent', async () => {
  const r = await fetch(`${BASE}/login`, { method: 'POST', body: new URLSearchParams({ password: PASSWORD }), redirect: 'manual' });
  const cookie = (r.headers.get('set-cookie') ?? '').split(';')[0];
  assert.match(cookie, new RegExp(`^kriya_auth_${AGENT}=[a-f0-9]{64}$`));
  assert.equal((await fetch(`${BASE}/api/state`, { headers: { cookie } })).status, 200);
  // The same value under the default name (another upa on this host) doesn't count.
  const other = cookie.replace(`kriya_auth_${AGENT}=`, 'kriya_auth=');
  assert.equal((await fetch(`${BASE}/api/state`, { headers: { cookie: other } })).status, 401);
  assert.equal((await fetch(`${BASE}/login`, { method: 'POST', body: new URLSearchParams({ password: `${PASSWORD}-not` }), redirect: 'manual' })).headers.get('set-cookie'), null);
});

test('UPA_TOOLS picks the builtin tools; user tools always load', async () => {
  const login = await fetch(`${BASE}/login`, { method: 'POST', body: new URLSearchParams({ password: PASSWORD }), redirect: 'manual' });
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
  const body = (await (await fetch(`${BASE}/api/tools`, { headers: { cookie } })).json()) as any;
  assert.deepEqual(body.tools.map((t: any) => `${t.slug}:${t.source}`).sort(), ['file-downloader:builtin', 'music-player:builtin', 'my-tool:user']);
});

test('tool MCP env, secrets merge, master add-dirs and the transcript path', () => {
  const script = `
    const { loadTools, mcpServersFor, readSecrets } = await import(${JSON.stringify(path.join(REPO, 'server', 'tools.ts'))});
    const { masterSpec } = await import(${JSON.stringify(path.join(REPO, 'server', 'master.ts'))});
    const { transcriptPath } = await import(${JSON.stringify(path.join(REPO, 'server', 'session.ts'))});
    loadTools();
    const s = readSecrets();
    console.log(JSON.stringify({
      servers: mcpServersFor('tok', 'all'),
      secrets: { ONLY_ENV: s.ONLY_ENV, BOTH: s.BOTH, ONLY_JSON: s.ONLY_JSON },
      addDirs: masterSpec().addDirs,
      transcript: transcriptPath('/agent/master', 'abc'),
    }));`;
  const r = spawnSync('node', ['--input-type=module', '-e', script], { env: { ...process.env, ...ENV, CLAUDE_CONFIG_DIR: '/cfg/claude' }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim().split('\n').at(-1)!);
  assert.deepEqual(Object.keys(out.servers).sort(), ['file-downloader', 'music-player', 'my-tool']);
  const env = out.servers['music-player'].env;
  assert.equal(env.TEST_SERVICE_URL, 'http://service.test:1234');
  assert.ok(!('TEST_UNSET_VAR' in env));
  assert.equal(env.UPA_HOME, HOME);
  assert.deepEqual(out.secrets, { ONLY_ENV: 'env', BOTH: 'from-secrets-json', ONLY_JSON: 'json' });
  assert.deepEqual(out.addDirs, [HOME, '/srv/one', '/srv/two']);
  assert.equal(out.transcript, '/cfg/claude/projects/-agent-master/abc.jsonl');
});

test('without the new settings, add-dirs and the transcript path are as before', () => {
  const script = `
    const { masterSpec } = await import(${JSON.stringify(path.join(REPO, 'server', 'master.ts'))});
    const { transcriptPath } = await import(${JSON.stringify(path.join(REPO, 'server', 'session.ts'))});
    console.log(JSON.stringify({ addDirs: masterSpec().addDirs, transcript: transcriptPath('/x/y', 'id') }));`;
  const env: Record<string, string | undefined> = { ...process.env, UPA_HOME: HOME };
  for (const k of ['UPA_ADD_DIRS', 'CLAUDE_CONFIG_DIR', 'UPA_FILE_ROOTS']) delete env[k];
  const r = spawnSync('node', ['--input-type=module', '-e', script], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim().split('\n').at(-1)!);
  assert.deepEqual(out.addDirs, [HOME, os.homedir()]);
  assert.equal(out.transcript, path.join(os.homedir(), '.claude', 'projects', '-x-y', 'id.jsonl'));
});

test('a bundled user tool starts with the SDK from UPA_NODE_MODULES and from the repo', async () => {
  for (const env of [{ UPA_NODE_MODULES: path.join(REPO, 'node_modules') }, {}]) {
    const child = spawn('node', [path.join(REPO, 'tools', 'music-player', 'mcp.mjs')], { env: { PATH: process.env.PATH!, UPA_HOME: HOME, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    child.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } }) + '\n');
    const reply = await new Promise<string>((resolve, reject) => {
      child.stdout!.once('data', (d) => resolve(String(d)));
      child.on('exit', (c) => reject(new Error(`exited ${c}`)));
    });
    child.kill();
    assert.match(reply, /"serverInfo"/);
  }
});
