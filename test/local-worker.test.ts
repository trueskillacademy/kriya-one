import assert from 'node:assert/strict';
import { spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { agentPorts, freePort, killTracked, spawnTracked, tmpDir } from './harness.ts';
import { localEnv, seedScript } from '../server/localproto.ts';
// @ts-expect-error: a plain .mjs fixture
import { start as fakeAnthropic } from './fixtures/fake-anthropic.mjs';
import { ownHome } from './ownhome.ts';

// The local harness (item 37 phase 2a, docs/HARNESSES.md): Claude Code on the agent's llm service. Through the real
// server: the master spawns a worker with harness local; a fake `claude` (test/fixtures/fake-claude-local.mjs) in real
// tmux talks to a fake Anthropic Messages endpoint (test/fixtures/fake-anthropic.mjs) at ANTHROPIC_BASE_URL, which
// answers with a progress and a finish tool_use; the fake runs them on the upa MCP server and the result reaches the
// master's inbox. Also: the env it gets (and that none of it is on a command line), no Claude login in its home, the
// usage shown as unknown, and the refusal without an llm service.

const REPO = path.resolve(import.meta.dirname, '..');
const tmp = tmpDir('upa-local-');
const HOME = path.join(tmp, 'home');
const LOG = path.join(tmp, 'anthropic.jsonl');
const SERVICES = path.join(tmp, 'services.json');
const CLAUDE_HOME = path.join(tmp, 'claude-login');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'test-master-token';
const SOCKET = `upa-test-local-${PORT}`;
let server: ChildProcess;
let llm: { port: number; close: () => Promise<void> };

const agent = async (verb: string, args: unknown = {}) => {
  const r = await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return { status: r.status, body: (await r.json()) as any };
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const state = () => JSON.parse(fs.readFileSync(path.join(HOME, 'state', 'state.json'), 'utf8'));
const inbox = (id: string) => ((state().inbox ?? []) as { from: string; text: string }[]).filter((i) => i.from.includes(id));
const requests = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
async function until<T>(what: string, fn: () => Promise<T> | T, ms = 30_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    await sleep(150);
  }
  assert.fail(`timed out: ${what}\ninbox: ${JSON.stringify(state().inbox?.map((i: any) => i.from))}\nrequests: ${requests().length}`);
}
const writeServices = (services: Record<string, unknown>) => {
  // A new inode, as the launchpad writes it.
  fs.writeFileSync(`${SERVICES}.tmp`, JSON.stringify({ schema: 1, services }));
  fs.renameSync(`${SERVICES}.tmp`, SERVICES);
};

before(async () => {
  llm = await fakeAnthropic({
    log: LOG,
    steps: [
      { name: 'mcp__upa__progress', input: { text: 'Counted the lines' } },
      { name: 'mcp__upa__finish', input: { status: 'done', summary: 'The file has 3 lines', verification: 'wc -l by the fake model', outputs: [] } },
    ],
    text: 'All done.',
  });
  writeServices({ holo: { kind: 'vision', label: 'Holo', url: 'http://10.0.0.9:8184', health_path: '/health', default: true } });
  // The host's own Claude login, as the master uses it: a local worker must not see it.
  fs.mkdirSync(CLAUDE_HOME, { recursive: true });
  fs.writeFileSync(path.join(CLAUDE_HOME, '.credentials.json'), '{"claudeAiOauth":{"accessToken":"sk-ant-oat01-fake-test"}}');
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    UPA_HOME: HOME,
    ...agentPorts(PORT),
    UPA_NO_AGENTS: '1',
    UPA_PASSWORD: 'pw-test',
    UPA_TMUX_SOCKET: SOCKET,
    UPA_CLAUDE_BIN: path.join(REPO, 'test', 'fixtures', 'fake-claude-local.mjs'),
    UPA_SERVICES_FILE: SERVICES,
    UPA_TOOLS: 'none',
    CLAUDE_CONFIG_DIR: CLAUDE_HOME,
  };
  delete env.UPA_SESSION_USER;
  delete env.UPA_LAUNCHPAD_URL;
  server = spawnTracked('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
});

after(async () => {
  await killTracked(server);
  await llm?.close();
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('the env of a local session: the llm service, a dummy token, every model alias, no Claude credential, its own home', () => {
  // Saved the OpenAI way (…/v1, as My models suggests): Claude Code adds /v1/messages itself.
  assert.equal(localEnv({ url: 'http://192.0.2.20:8888/v1', model: 'Inkling-2-Mini' }, '/x').ANTHROPIC_BASE_URL, 'http://192.0.2.20:8888');
  const e = localEnv({ url: 'http://10.0.1.2:8186/', model: 'qwen3-coder' }, '/s/w-1/claude-local');
  assert.deepEqual(e, {
    CLAUDE_CONFIG_DIR: '/s/w-1/claude-local',
    ANTHROPIC_BASE_URL: 'http://10.0.1.2:8186',
    ANTHROPIC_AUTH_TOKEN: 'local-no-key',
    ANTHROPIC_MODEL: 'qwen3-coder',
    ANTHROPIC_SMALL_FAST_MODEL: 'qwen3-coder',
    ANTHROPIC_DEFAULT_OPUS_MODEL: 'qwen3-coder',
    ANTHROPIC_DEFAULT_SONNET_MODEL: 'qwen3-coder',
    ANTHROPIC_DEFAULT_HAIKU_MODEL: 'qwen3-coder',
    ANTHROPIC_DEFAULT_FABLE_MODEL: 'qwen3-coder',
    CLAUDE_CODE_SUBAGENT_MODEL: 'qwen3-coder',
    ANTHROPIC_API_KEY: '',
    CLAUDE_CODE_OAUTH_TOKEN: '',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    // Gateways may answer 400 to beta fields they don't know.
    CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: '1',
  });
  assert.equal(localEnv({ url: 'http://x', model: 'm', token: 'svc-token' }, '/c').ANTHROPIC_AUTH_TOKEN, 'svc-token', "the service's own token when it has one");
  // The seed runs in the session's shell: onboarding done, the folder trusted, an existing home kept.
  const dir = path.join(tmp, 'seed');
  for (let i = 0; i < 2; i++) assert.equal(spawnSync('bash', ['-c', `${seedScript(dir, '/work/it')}true`]).status, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, '.claude.json'), 'utf8')), { hasCompletedOnboarding: true, theme: 'dark', projects: { '/work/it': { hasTrustDialogAccepted: true } } });
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
});

test('without an llm service, spawn_worker with harness local is refused and says where to add one', async () => {
  const r = await agent('spawn_worker', { name: 'no-llm', task: 'x', folder: path.join(tmp, 'work', 'no-llm'), harness: 'local' });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.error, /Settings → Services/);
});

test('a local worker: brief → progress → finish → the master inbox, on the llm service, with no Claude login and nothing on a command line', { timeout: 60_000 }, async () => {
  writeServices({
    holo: { kind: 'vision', label: 'Holo', url: 'http://10.0.0.9:8184', health_path: '/health', default: true },
    spark: { kind: 'llm', label: 'Spark local', url: `http://127.0.0.1:${llm.port}`, model: 'fake-local', health_path: '/health', default: true },
  });
  const folder = path.join(tmp, 'work', 'lines');
  fs.mkdirSync(folder, { recursive: true });
  const r = await agent('spawn_worker', { name: 'lines', task: 'Count the lines of notes.txt.', folder, harness: 'local' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.harness, 'local');
  assert.equal(r.body.model, 'fake-local', "the llm service's model when none is named");
  const id = r.body.worker_id;

  const done = await until('the finished item', () => inbox(id).find((i) => /finished: done/.test(i.from)));
  assert.equal(done.from, `worker "lines" (${id}) finished: done`);
  assert.match(done.text, /^Summary: The file has 3 lines\nVerification: wc -l by the fake model/);
  const w = await until('the turn ended', async () => {
    const v = (await agent('get_worker', { worker_id: id })).body;
    return v.status === 'done' && v.progress.length ? v : null;
  });
  assert.equal(w.harness, 'local');
  assert.equal(w.harnessLabel, 'Local · fake-local');
  assert.deepEqual(w.progress.map((p: any) => p.text), ['Counted the lines']);
  // The status line's cost and context are Claude's estimates: unknown for a local model; no plan wait.
  assert.equal(w.costUsd, null);
  assert.equal(w.contextPct, null);
  assert.equal(w.waitingForReset, null);

  // What the fake claude was started with.
  const dir = path.join(HOME, 'state', 'sessions', `w-${id}`);
  const f = JSON.parse(fs.readFileSync(path.join(dir, 'fake-env.json'), 'utf8'));
  assert.deepEqual(f.env, {
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${llm.port}`,
    ANTHROPIC_AUTH_TOKEN: 'local-no-key',
    ANTHROPIC_MODEL: 'fake-local',
    ANTHROPIC_SMALL_FAST_MODEL: 'fake-local',
    ANTHROPIC_DEFAULT_SONNET_MODEL: 'fake-local',
    ANTHROPIC_API_KEY: '',
    CLAUDE_CODE_OAUTH_TOKEN: '',
    CLAUDE_CONFIG_DIR: path.join(dir, 'claude-local'),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  });
  assert.equal(f.loginInHome, false, 'its Claude Code home has no login');
  assert.equal(f.seeded?.hasCompletedOnboarding, true);
  assert.equal(f.cwd, folder);
  assert.equal(f.argv[f.argv.indexOf('--model') + 1], 'fake-local');
  const argv = f.argv.join(' ');
  assert.doesNotMatch(argv, /ANTHROPIC|local-no-key|127\.0\.0\.1:\d+|claude-local/, 'no env on its command line');
  // Nor on tmux's: the env file is read and removed by the session's shell.
  assert.ok(!fs.existsSync(path.join(dir, 'env')));
  const panes = spawnSync('tmux', ['-L', SOCKET, 'list-panes', '-a', '-F', '#{pane_start_command}']).stdout.toString();
  assert.doesNotMatch(panes, /ANTHROPIC|local-no-key/);

  // What reached the model: the dummy token, never the Claude login; the brief, then the tool results.
  const msgs = requests().filter((q) => q.path === '/v1/messages');
  assert.deepEqual(msgs.map((q) => q.answered), ['mcp__upa__progress', 'mcp__upa__finish', 'text']);
  for (const q of msgs) {
    assert.equal(q.authorization, 'Bearer local-no-ke');
    assert.equal(q.oauth, false);
    assert.equal(q.model, 'fake-local');
  }
});

// Kriya One (item 1): the user adds the local model in Settings → Models & services (its address; Fetch models),
// chooses "all workers by default", and a worker the master starts without naming a harness runs on it. The real
// server in KRIYA_MODE=one on a fresh home, the same fake claude and fake Anthropic endpoint.
test('Kriya One: a local model added in Settings and "all workers by default": a worker started without a harness runs on it', { timeout: 90_000 }, async () => {
  const HOME1 = path.join(tmp, 'one');
  const PORT1 = await freePort(2);
  const BASE1 = `http://127.0.0.1:${PORT1}`;
  const SOCKET1 = `upa-test-local-one-${PORT1}`;
  fs.mkdirSync(path.join(HOME1, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME1, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  const env: Record<string, string> = { ...(process.env as Record<string, string>), KRIYA_MODE: 'one', KRIYA_ONE_SETUP_CODE: 'ABCD-2345', UPA_HOME: HOME1, ...ownHome(HOME1), UPA_PORT: String(PORT1), UPA_CANVAS_PORT: String(PORT1 + 1), UPA_NO_AGENTS: '1', UPA_TMUX_SOCKET: SOCKET1, UPA_CLAUDE_BIN: path.join(REPO, 'test', 'fixtures', 'fake-claude-local.mjs'), UPA_TOOLS: 'none', CLAUDE_CONFIG_DIR: CLAUDE_HOME };
  for (const k of ['UPA_SESSION_USER', 'UPA_LAUNCHPAD_URL', 'UPA_PASSWORD', 'UPA_SERVICES_FILE', 'UPA_SECRETS_FILE', 'UPA_MASTER_HARNESS', 'UPA_ASR_URL', 'UPA_TTS_URL']) delete env[k];
  const one = spawnTracked('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    await new Promise<void>((resolve, reject) => {
      one.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
      one.on('exit', (c) => reject(new Error(`server exited ${c}`)));
    });
    let cookie = '';
    const page = () =>
      new Promise<string>((resolve, reject) =>
        http.get(`${BASE1}/setup`, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(cookie ? { cookie } : {}) } }, (r) => {
          let s = '';
          r.setEncoding('utf8');
          r.on('data', (c) => (s += c));
          r.on('end', () => resolve(s.match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? ''));
        }).on('error', reject));
    const panel = async (p: string, body?: unknown) => {
      const token = await page();
      const r = await fetch(BASE1 + p, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-upa-panel': token, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
      const set = r.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0]!;
      return { status: r.status, body: (await r.json()) as any };
    };
    assert.equal((await panel('/api/one/setup/password', { code: 'ABCD-2345', password: 'local models pw' })).status, 200);
    assert.equal((await panel('/api/one/setup/finish', {})).status, 200);
    // Settings → Models & services: the address; what it is comes from the probe.
    const add = await panel('/api/one/services', { url: `127.0.0.1:${llm.port}` });
    assert.equal(add.status, 200, JSON.stringify(add.body));
    assert.equal(add.body.service.kind, 'llm');
    assert.equal(add.body.service.api, 'anthropic');
    assert.equal(add.body.service.engineReady, true);
    const fetched = await panel(`/api/one/services/${add.body.service.id}/models`);
    assert.deepEqual(fetched.body.models, ['fake-local']);
    // Use it for: all workers by default.
    const m = await panel('/api/one/models', { workerDefault: 'local' });
    assert.equal(m.status, 200, JSON.stringify(m.body));
    assert.equal(m.body.harness, 'local');

    const folder = path.join(tmp, 'work', 'one-lines');
    fs.mkdirSync(folder, { recursive: true });
    const before = requests().filter((q) => q.path === '/v1/messages').length;
    const r = await fetch(`${BASE1}/api/agent/spawn_worker`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'one-lines', task: 'Count the lines of notes.txt.', folder, model: 'sonnet' }) });
    const w = (await r.json()) as any;
    assert.equal(r.status, 200, JSON.stringify(w));
    assert.equal(w.harness, 'local', 'no harness named: the local model, as the user chose');
    assert.equal(w.model, 'fake-local', 'a Claude alias means nothing to a local model: its own');
    const state1 = () => JSON.parse(fs.readFileSync(path.join(HOME1, 'state', 'state.json'), 'utf8'));
    const end = Date.now() + 45_000;
    let done: any = null;
    while (!done && Date.now() < end) {
      done = (state1().inbox ?? []).find((i: any) => i.from.includes(w.worker_id) && /finished: done/.test(i.from));
      if (!done) await sleep(150);
    }
    assert.ok(done, 'the worker finished');
    assert.match(done.text, /^Summary: The file has 3 lines/);
    const msgs = requests().filter((q) => q.path === '/v1/messages').slice(before);
    assert.ok(msgs.length >= 2, 'it ran on the local model');
    for (const q of msgs) {
      assert.equal(q.model, 'fake-local');
      assert.equal(q.oauth, false, 'never the Claude login');
    }
    // The worker's own env: the betas off for a gateway that would 400 on them, nothing of Claude's login.
    const f = JSON.parse(fs.readFileSync(path.join(HOME1, 'state', 'sessions', `w-${w.worker_id}`, 'fake-env.json'), 'utf8'));
    assert.equal(f.env.ANTHROPIC_BASE_URL, `http://127.0.0.1:${llm.port}`);
    assert.equal(f.loginInHome, false);
  } finally {
    await killTracked(one);
    spawnSync('tmux', ['-L', SOCKET1, 'kill-server']);
  }
});
