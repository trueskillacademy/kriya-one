import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// EN1 on machines joined with Kriya Host: OpenCode's protocol (hosts/opencodehost.ts: its config, its JSON events as
// opencode-ai 1.19.6 prints them, verified against a real run on Inkling), the harness inventory and Install state a
// machine reports (hostlink.ts), the files an engine turn writes there (enginehost.ts) and engines named
// `<harness>:<llm service>` (engineresolve.ts).

const ROOT = tmpDir('kriya-en1-hosts-');
const SERVICES = path.join(ROOT, 'services.json');
fs.writeFileSync(SERVICES, JSON.stringify({ services: { inkling: { kind: 'llm', label: 'Inkling 2 Mini', url: 'http://192.0.2.20:8888', model: 'Inkling-2-Mini' }, tts: { kind: 'tts', url: 'http://x:1' } } }));
process.env.UPA_SERVICES_FILE = SERVICES;

const oc = await import('../server/hosts/opencodehost.ts');
const hostlink = await import('../server/hosts/hostlink.ts');
const { engineFiles, codexEndpointToml } = await import('../server/hosts/enginehost.ts');
const { resolveEngine, endpointUrl } = await import('../server/engineresolve.ts');
const { HARNESS_PINS } = await import('../server/harnesspins.ts');

// From a real `opencode run --format json` (1.19.6) on Inkling-2-Mini: a write tool, then the answer.
const REAL = [
  '{"type":"step_start","timestamp":1796353791989,"sessionID":"ses_dc0f873b9ffexq8V6pu9ejJM5v","part":{"id":"prt_1","messageID":"msg_1","sessionID":"ses_dc0f873b9ffexq8V6pu9ejJM5v","type":"step-start"}}',
  '{"type":"tool_use","timestamp":1796353794478,"sessionID":"ses_dc0f873b9ffexq8V6pu9ejJM5v","part":{"type":"tool","tool":"write","callID":"call_9ea0","state":{"status":"completed","input":{"content":"hi","filePath":"/w/hello.txt"},"output":"Wrote file successfully."},"id":"prt_2"}}',
  '{"type":"step_finish","timestamp":1796353794478,"sessionID":"ses_dc0f873b9ffexq8V6pu9ejJM5v","part":{"id":"prt_3","reason":"tool-calls","type":"step-finish","tokens":{"total":8386,"input":8222,"output":62,"reasoning":102,"cache":{"write":0,"read":0}},"cost":0}}',
  '{"type":"step_start","timestamp":1796353831668,"sessionID":"ses_dc0f873b9ffexq8V6pu9ejJM5v","part":{"id":"prt_4","type":"step-start"}}',
  '{"type":"text","timestamp":1796353831668,"sessionID":"ses_dc0f873b9ffexq8V6pu9ejJM5v","part":{"id":"prt_5","type":"text","text":"done"}}',
  '{"type":"step_finish","timestamp":1796353831668,"sessionID":"ses_dc0f873b9ffexq8V6pu9ejJM5v","part":{"id":"prt_6","reason":"stop","type":"step-finish","tokens":{"total":8410,"input":173,"output":8,"reasoning":8,"cache":{"write":0,"read":8221}},"cost":0}}',
];

test('OpenCode events: the session, the tool, the answer, the tokens; done only at a step that stops', () => {
  const p = new oc.OpencodeParser();
  const events = REAL.slice(0, 3).flatMap((l) => p.feed(l));
  assert.deepEqual(
    events.map((e) => e.kind),
    ['tool', 'tool_result'],
  );
  assert.equal(events[0]!.kind === 'tool' && events[0]!.summary, 'write /w/hello.txt');
  assert.equal(p.completed, false, 'a step that ends in tool calls is not the end of the turn');
  for (const l of REAL.slice(3)) p.feed(l);
  assert.equal(p.threadId, 'ses_dc0f873b9ffexq8V6pu9ejJM5v');
  assert.equal(p.lastText, 'done');
  assert.equal(p.completed, true);
  assert.deepEqual(p.usage, { input_tokens: 8222 + 173 + 8221, output_tokens: 62 + 102 + 8 + 8 });
  const ok = oc.turnOutcome({ reason: 'done', parser: p, code: 0, stderr: '' });
  assert.deepEqual(ok, { ok: true, reached: true, text: 'done', kind: 'done' });
  const screen = oc.renderEvents(REAL);
  assert.match(screen, /⎿ write \/w\/hello\.txt\n● done\n\[opencode session ses_dc0f/);
  assert.match(screen, /\[turn done: \d+ in \/ \d+ out tokens\]/);
});

test('OpenCode failures: its error event, or its stderr, in its own words', () => {
  const p = new oc.OpencodeParser();
  p.feed('{"type":"step_start","sessionID":"ses_x"}');
  p.feed('{"type":"error","sessionID":"ses_x","error":{"name":"APIError","data":{"message":"Cannot connect to API: connect ECONNREFUSED 192.0.2.20:8888"}}}');
  const o = oc.turnOutcome({ reason: 'done', parser: p, code: 1, stderr: '' }, 'OpenCode on gpu-box');
  assert.equal(o.ok, false);
  assert.equal(o.error, 'OpenCode on gpu-box: Cannot connect to API: connect ECONNREFUSED 192.0.2.20:8888');
  const silent = oc.turnOutcome({ reason: 'done', parser: new oc.OpencodeParser(), code: 2, stderr: 'line 1\nError: model not found\n' });
  assert.equal(silent.ok, false);
  assert.match(silent.error!, /model not found/);
  assert.equal(oc.turnOutcome({ reason: 'timeout', parser: new oc.OpencodeParser(), code: null, stderr: '' }).kind, 'timeout');
});

test('opencode.json: the endpoint as provider kriya, its key from the env, the upa MCP server, gortex, the folder guard', () => {
  const c = oc.opencodeConfig({ endpoint: { url: 'http://192.0.2.20:8888/v1/', api: 'openai', model: 'Inkling-2-Mini', key: 'sk-secret' }, upaUrl: 'http://k:7800/hw/mcp', open: false, gortex: { bin: '/home/u/.local/bin/gortex', tools: 'nav' } }) as any;
  assert.equal(c.model, 'kriya/Inkling-2-Mini');
  assert.equal(c.provider.kriya.npm, '@ai-sdk/openai-compatible');
  assert.equal(c.provider.kriya.options.baseURL, 'http://192.0.2.20:8888/v1');
  assert.equal(c.provider.kriya.options.apiKey, '{env:KRIYA_ENGINE_KEY}');
  assert.ok(!JSON.stringify(c).includes('sk-secret'), 'the key is never in the file');
  assert.deepEqual(c.mcp.upa, { type: 'remote', url: 'http://k:7800/hw/mcp', enabled: true, headers: { Authorization: 'Bearer {env:HW_TOKEN}' } });
  assert.deepEqual(c.mcp.gortex.command, ['/home/u/.local/bin/gortex', 'mcp', '--tools', 'nav']);
  assert.equal(c.permission.external_directory, 'deny');
  assert.equal(c.autoupdate, false);
  const a = oc.opencodeConfig({ endpoint: { url: 'http://h:4000', api: 'anthropic', model: 'm' }, upaUrl: 'u', open: true, temperature: 0.2 }) as any;
  assert.equal(a.provider.kriya.npm, '@ai-sdk/anthropic');
  assert.equal(a.provider.kriya.options.baseURL, 'http://h:4000/v1');
  assert.equal(a.permission.external_directory, undefined);
  assert.equal(a.agent.build.temperature, 0.2);
  assert.equal(a.mcp.gortex, undefined);
});

const worker = { id: 'hwab12cd', name: 'oc', folder: '/shared/host-jobs/oc', extraDirs: [], model: '', effort: 'medium', allow: [], token: 't'.repeat(40), turn: null };

test('the files an engine turn writes on the machine: OpenCode config and rules; Codex on a model endpoint', () => {
  const ep = { url: 'http://192.0.2.20:8888/v1', api: 'openai' as const, model: 'Inkling-2-Mini', key: 'sk-secret' };
  const f = engineFiles('opencode', { ...worker, endpoint: ep }, 'http://k/hw/mcp', '/opt/gortex');
  assert.deepEqual(
    f.map((x) => x.name),
    ['opencode/opencode.json', 'opencode/AGENTS.md'],
  );
  assert.equal(JSON.parse(f[0]!.content).mcp.gortex.command[0], '/opt/gortex');
  assert.match(f[1]!.content, /an OpenCode session running directly on the host machine/);
  assert.ok(!f.some((x) => x.content.includes('sk-secret')));
  assert.throws(() => engineFiles('opencode', worker, 'u'), /model endpoint/);
  const cx = engineFiles('codex', { ...worker, endpoint: ep }, 'http://k/hw/mcp');
  const toml = cx.find((x) => x.name === 'codex/config.toml')!.content;
  // Top-level keys before the first table, else TOML puts them in that table.
  const first = toml.indexOf('\n[');
  assert.ok(toml.indexOf('model_provider = "kriya"') < first && toml.indexOf('model = "Inkling-2-Mini"') < first, toml);
  assert.match(toml, /\[model_providers\.kriya\]\nname = "Kriya model endpoint"\nbase_url = "http:\/\/192\.0\.2\.20:8888\/v1"\nenv_key = "KRIYA_ENGINE_KEY"\nwire_api = "responses"/);
  assert.ok(!toml.includes('sk-secret'));
  assert.match(codexEndpointToml({ url: 'https://api.openai.com/v1', api: 'openai', model: 'gpt-x' }), /wire_api = "responses"/);
});

test('engines named <harness>:<llm service>: the endpoint as each harness wants it', () => {
  assert.deepEqual(resolveEngine('opencode:inkling'), { id: 'opencode:inkling', label: 'OpenCode · Inkling 2 Mini', harness: 'opencode', endpoint: { url: 'http://192.0.2.20:8888/v1', api: 'openai', model: 'Inkling-2-Mini' } });
  assert.deepEqual(resolveEngine('claude:inkling@other-model')?.endpoint, { url: 'http://192.0.2.20:8888', api: 'anthropic', model: 'other-model' });
  assert.deepEqual(resolveEngine('codex'), { id: 'codex', label: 'Codex', harness: 'codex', endpoint: null });
  assert.equal(resolveEngine('opencode'), null, 'OpenCode has no account of its own');
  assert.equal(resolveEngine('opencode:tts'), null, 'not an llm service');
  assert.equal(resolveEngine('opencode:nope'), null);
  assert.equal(resolveEngine('agy:inkling'), null);
  assert.equal(endpointUrl('http://h/v1/', 'anthropic'), 'http://h');
});

const capsWith = (over: Record<string, unknown>) =>
  hostlink.cleanCaps({
    jobs: ['claude', 'codex', 'agy', 'opencode', 'task'],
    tmux: true,
    claude: { found: true, path: '/u/.local/bin/claude', login: 'none' },
    engines: [
      { id: 'claude', found: true, version: '2.1.322', signedIn: false, by: 'user' },
      { id: 'codex', found: false },
      { id: 'opencode', found: true, version: '1.19.6', by: 'kriya', path: '/u/.kriya-host/harnesses/bin/opencode' },
      { id: 'evil', found: true },
    ],
    harnessSetup: { node: '', npm: false, prefix: '/u/.kriya-host/harnesses', native: true, gortex: '', installs: [{ harness: 'codex', version: '0.166.0', action: 'install', state: 'running', method: 'native', bytes: 5e7, total: 2e8, startedAt: '2026-12-04T08:00:00Z' }, { harness: 'rm', state: 'done' }] },
    ...over,
  });

test('a machine reports OpenCode, who installed each harness, and its installs; the junk is dropped', () => {
  const caps = capsWith({});
  assert.deepEqual(
    caps.engines!.map((e) => [e.id, e.found, e.by ?? null]),
    [
      ['claude', true, 'user'],
      ['codex', false, null],
      ['opencode', true, 'kriya'],
    ],
  );
  assert.deepEqual(caps.harnessSetup, { node: null, npm: false, prefix: '/u/.kriya-host/harnesses', native: true, gortex: null, installs: [{ harness: 'codex', version: '0.166.0', action: 'install', state: 'running', method: 'native', bytes: 5e7, total: 2e8, error: null, startedAt: '2026-12-04T08:00:00Z', endedAt: null }] });
  const m = { id: 'gpu-box', label: 'gpu-box', info: { os: 'linux', arch: 'arm64' } as any, caps, revokedAt: null };
  // Offline here (no connection in this test): what it has, but Install waits for it.
  const rows = hostlink.harnessInventory(m);
  assert.deepEqual(
    rows.map((r) => [r.id, r.installed, r.version, r.by, r.pinned, r.canInstall, r.method, r.install?.state ?? null]),
    [
      ['claude', true, '2.1.322', 'user', HARNESS_PINS.claude.version, false, 'native', null],
      ['codex', false, null, null, HARNESS_PINS.codex.version, false, 'native', 'running'],
      ['agy', false, null, null, HARNESS_PINS.agy.version, false, 'native', null],
      ['opencode', true, '1.19.6', 'kriya', HARNESS_PINS.opencode.version, false, 'native', null],
      ['pi', false, null, null, HARNESS_PINS.pi.version, false, 'native', null],
      ['qwen', false, null, null, HARNESS_PINS.qwen.version, false, 'native', null],
    ],
  );
  assert.equal(rows[0]!.why, 'gpu-box is offline');
  // An older Kriya Host: no Install there.
  const old = hostlink.harnessInventory({ ...m, caps: { ...caps, harnessSetup: undefined } });
  assert.equal(old[0]!.method, null);
});

test('a machine reports what each Claude model means there; an older Kriya Host only its aliases', () => {
  const claudeOf = (e: Record<string, unknown>) => capsWith({ engines: [{ id: 'claude', found: true, version: '2.1.354', signedIn: true, ...e }] }).engines![0]!;
  const models = ['opus', 'sonnet', 'claude-opus-5-5'];
  const modelInfo = [{ id: 'opus', means: 'claude-opus-5-6', label: 'Opus 5.6' }, { id: 'sonnet', means: 'claude-sonnet-5-6', label: 'Sonnet 5.6' }, { id: 'claude-opus-5-5', means: 'claude-opus-5-5', label: 'Opus 5.5', older: true }];
  const e = claudeOf({ models, modelInfo: [...modelInfo, { id: 'not-listed', means: 'x', label: 'X' }, { id: 'opus', means: 'twice', label: 'Twice' }, null, 7] });
  assert.deepEqual(e.models, models);
  assert.deepEqual(e.modelInfo, modelInfo, 'only models it lists, once each');
  assert.deepEqual(hostlink.modelMeans(e), { opus: 'Opus 5.6', sonnet: 'Sonnet 5.6' });
  const junk = claudeOf({ models: ['opus'], modelInfo: [{ id: 'opus', means: '; rm -rf /', label: '<b>\u0007' }] });
  assert.deepEqual(junk.modelInfo, [{ id: 'opus', means: 'opus', label: 'opus' }]);
  const old = claudeOf({ models: ['opus', 'sonnet', 'haiku', 'fable'] });
  assert.deepEqual([old.models, old.modelInfo, hostlink.modelMeans(old)], [['opus', 'sonnet', 'haiku', 'fable'], undefined, null]);
});

test('OpenCode and model endpoints: ready where OpenCode is installed, no Claude/Codex sign-in needed on an endpoint', () => {
  const caps = capsWith({});
  const m = { label: 'gpu-box', info: { os: 'linux' } as any, caps };
  assert.equal(hostlink.jobReadiness(m, 'opencode'), null);
  assert.match(hostlink.jobReadiness(m, 'claude')!, /not signed in/);
  assert.equal(hostlink.jobReadiness(m, 'claude', { endpoint: true }), null);
  const none = { ...m, caps: capsWith({ engines: [{ id: 'opencode', found: false }] }) };
  assert.match(hostlink.jobReadiness(none, 'opencode')!, /OpenCode is not installed on gpu-box: Install it in Settings → Devices → Machines/);
  const older = { ...m, caps: capsWith({ jobs: ['claude', 'codex', 'agy', 'task'], harnessSetup: undefined }) };
  assert.match(hostlink.jobReadiness(older, 'opencode')!, /older Kriya Host/);
  assert.match(hostlink.jobReadiness(older, 'claude', { endpoint: true })!, /older Kriya Host without model endpoints/);
  const harnesses = hostlink.harnessesOf(m);
  assert.deepEqual(
    harnesses.map((h) => [h.id, h.ok]),
    [
      ['claude', false],
      ['codex', false],
      ['agy', false],
      ['opencode', true],
      ['pi', false],
      ['qwen', false],
    ],
  );
});

test('spawn_host_worker takes engine (and, since en1-engines, spawn_worker too: an open-source engine id)', async () => {
  const { VERBS } = await import('../server/verbs.ts');
  const shape = (v: string) => Object.keys(VERBS[v]!.input ?? {});
  assert.ok(shape('spawn_host_worker').includes('engine'));
  assert.ok(shape('spawn_worker').includes('engine'));
});

test('OpenCode 2 (@opencode/cli 2.4.4, a real run on Inkling): the same events, read the same way', () => {
  const lines = fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'opencode2-hosts-run.jsonl'), 'utf8').split('\n').filter(Boolean);
  const p = new oc.OpencodeParser();
  const ev = lines.flatMap((l) => p.feed(l));
  assert.deepEqual(
    ev.map((e) => e.kind),
    ['tool', 'tool_result', 'text'],
  );
  assert.equal(ev[0]!.kind === 'tool' && ev[0]!.summary, 'write hello.txt');
  assert.match(p.threadId!, /^ses_/);
  assert.equal(p.completed, true);
  assert.equal(oc.turnOutcome({ reason: 'done', parser: p, code: 0, stderr: '' }).ok, true);
  assert.equal(HARNESS_PINS.opencode.npm, '@opencode/cli');
  assert.equal(HARNESS_PINS.opencode.version, '2.4.5');
});

test('OpenCode 2 code mode: the upa calls inside `execute` read as such (a real host worker turn on gpu-box)', () => {
  const lines = fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'opencode2-hosts-worker.jsonl'), 'utf8').split('\n').filter(Boolean);
  const screen = oc.renderEvents(lines);
  assert.match(screen, /⎿ find tool: upa finish/);
  assert.match(screen, /⎿ Finish/);
  assert.doesNotMatch(screen, /⎿ execute$/m);
});
