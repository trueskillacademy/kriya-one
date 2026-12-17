import assert from 'node:assert/strict';
import { parseVersion } from '../server/claudecode.ts';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';

// EN1: open-source engines = a harness × a model endpoint (server/ossengines.ts), in process on a temp home: the
// models are Models & services' llm services (one registry), what the probe learns about their APIs (Anthropic
// Messages, OpenAI Chat, OpenAI Responses), creating engines (ids, duplicates, named variants, Claude Code on an
// OpenAI-only endpoint refused), each engine's status (harness not installed, needs the Responses API, unreachable,
// disabled, ready), removing a model with its engines (and the worker defaults that pointed at them), the worker
// defaults taking an engine's id, and the master's instructions listing them. Also the harness side: OpenCode's
// opencode.json and its events, Codex's own model provider.

const HOME = tmpDir('kriya-oss-');
process.env.UPA_HOME = HOME;
process.env.KRIYA_MODE = 'one';
process.env.UPA_ENGINE_INSTALL = '0';
// Hermetic: no real CLI here. Claude Code and Codex "installed" (a stand-in on the path), OpenCode not.
const BIN = path.join(HOME, 'bin');
fs.mkdirSync(BIN, { recursive: true });
for (const b of ['claude', 'codex']) fs.writeFileSync(path.join(BIN, b), '#!/bin/sh\necho 1.0.0\n', { mode: 0o755 });
process.env.UPA_CLAUDE_BIN = path.join(BIN, 'claude');
process.env.UPA_CODEX_BIN = path.join(BIN, 'codex');
process.env.UPA_OPENCODE_BIN = path.join(BIN, 'opencode');
const svc = await import('../server/oneservices.ts');
const oss = await import('../server/ossengines.ts');
const reg = await import('../server/engineregistry.ts');
const proto = await import('../server/opencodeproto.ts');
const codex = await import('../server/codexproto.ts');
const { config } = await import('../server/config.ts');
config.mode = 'one';

const files = new Map<string, unknown>();
const store = { read: <T>(n: string) => (files.get(n) as T) ?? null, write: (n: string, d: unknown) => void files.set(n, JSON.parse(JSON.stringify(d))) };
svc.init({ ...store, healthMs: 0 });
oss.init(store);
reg.init({ ...store, models: () => [] });

// A fake model server: Inkling speaks all three APIs; "chatonly" has no /v1/messages and no /v1/responses.
const servers: http.Server[] = [];
async function fake(apis: { messages: boolean; chat: boolean; responses: boolean }) {
  const s = http.createServer(async (req, res) => {
    for await (const _ of req);
    const send = (status: number, j: unknown) => void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(j));
    if (req.url === '/v1/models') return send(200, { object: 'list', data: [{ id: 'Inkling-2-Mini', context_length: 262144 }] });
    if (req.url === '/v1/messages' && apis.messages) return send(200, { type: 'message', content: [{ type: 'text', text: 'pong' }] });
    if (req.url === '/v1/chat/completions' && apis.chat) return send(200, { object: 'chat.completion', choices: [{ message: { content: 'pong' } }] });
    if (req.url === '/v1/responses' && apis.responses) return send(200, { object: 'response', output: [] });
    send(404, { detail: 'Not Found' });
  });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
  return `http://127.0.0.1:${(s.address() as { port: number }).port}`;
}
after(() => {
  for (const s of servers) s.close();
  svc.stop();
});

let inkling = '';
let chatonly = '';

test('the probe learns every API a model speaks (Messages, Chat Completions, Responses)', async () => {
  const p = await svc.probe(await fake({ messages: true, chat: true, responses: true }), 'llm');
  assert.equal(p.api, 'anthropic');
  assert.deepEqual(p.apis, { anthropic: true, openai: true, responses: true });
  assert.equal(p.context, 262144);
  inkling = svc.upsert({ url: p.url, kind: 'llm', label: 'Inkling 2 Mini', model: 'Inkling-2-Mini', token: 'sk-secret-key' }, 'user', svc.foundOf(p)).id;
  const q = await svc.probe(await fake({ messages: false, chat: true, responses: false }), 'llm');
  assert.equal(q.api, 'openai');
  assert.deepEqual(q.apis, { anthropic: false, openai: true, responses: false });
  // A base typed with /v1 (what the OpenAI APIs want; Inkling at http://192.0.2.20:8888/v1): Messages is still found.
  const v1 = await svc.probe(`${await fake({ messages: true, chat: true, responses: true })}/v1`, 'llm');
  assert.deepEqual(v1.apis, { anthropic: true, openai: true, responses: true });
  chatonly = svc.upsert({ url: q.url, kind: 'llm', label: 'Qwen3 Coder', model: 'Qwen/Qwen3-Coder-30B-A3B-Instruct', apiStyle: 'openai' }, 'user', svc.foundOf(q)).id;
  const v = oss.view();
  assert.deepEqual(v.models.map((m) => [m.name, m.style, m.hasKey]), [['Inkling 2 Mini', 'both', true], ['Qwen3 Coder', 'openai', false]]);
  assert.ok(!JSON.stringify(v).includes('sk-secret-key'), 'the key is never in a view');
});

test('engines: ids harness·model, the same model under several harnesses, duplicates and named variants', () => {
  const a = oss.create({ harness: 'opencode', model: inkling, temperature: 0.2, reasoning: 'medium' });
  assert.equal(a.id, 'opencode·inkling-2-mini');
  assert.equal(oss.labelOf(a), 'OpenCode · Inkling 2 Mini');
  const c = oss.create({ harness: 'codex', model: inkling, effort: 'high' });
  assert.equal(c.id, 'codex·inkling-2-mini');
  const k = oss.create({ harness: 'claude', model: inkling });
  assert.equal(k.id, 'claude-code·inkling-2-mini');
  assert.equal(k.effort, 'medium');
  // The exact same harness × model × settings: refused.
  assert.throws(() => oss.create({ harness: 'opencode', model: inkling, temperature: 0.2, reasoning: 'medium', name: 'again' }), /already exists with the same settings/);
  // The same pair with other settings: a variant, which needs a name.
  assert.throws(() => oss.create({ harness: 'opencode', model: inkling, temperature: 0.9 }), /give it a name/);
  const v = oss.create({ harness: 'opencode', model: inkling, temperature: 0.9, name: 'OpenCode · Inkling (creative)' });
  assert.equal(v.id, 'opencode·inkling-2-mini·opencode-inkling-creative');
  assert.throws(() => oss.create({ harness: 'opencode', model: inkling, temperature: 0.5, name: 'opencode · inkling (CREATIVE)' }), /called .* already/);
  // Settings each harness really takes, checked.
  assert.throws(() => oss.create({ harness: 'codex', model: inkling, effort: 'max', name: 'x' }), /Reasoning effort is one of low, medium, high, xhigh/);
  assert.throws(() => oss.create({ harness: 'opencode', model: inkling, temperature: 3, name: 'y' }), /Temperature/);
  // Claude Code on an OpenAI-only endpoint: blocked, with the hint.
  assert.throws(() => oss.create({ harness: 'claude', model: chatonly }), /use Codex or OpenCode for this model/);
  assert.equal(oss.create({ harness: 'codex', model: chatonly }).id, 'codex·qwen3-coder-30b-a3b-instruct');
  assert.equal(oss.create({ harness: 'opencode', model: chatonly }).id, 'opencode·qwen3-coder-30b-a3b-instruct');
});

test('status: ready, harness not installed, needs the Responses API, unreachable, disabled', () => {
  const st = (id: string) => oss.statusOf(oss.get(id)!).state;
  assert.equal(st('claude-code·inkling-2-mini'), 'ready');
  assert.equal(st('codex·inkling-2-mini'), 'ready');
  assert.equal(st('opencode·inkling-2-mini'), 'harness-missing');
  assert.match(oss.statusOf(oss.get('opencode·inkling-2-mini')!).why!, /isn’t installed here yet \(downloaded on demand\)/);
  assert.doesNotMatch(oss.statusOf(oss.get('opencode·inkling-2-mini')!).why!, /image|container|docker/i, 'native: no image to be part of');
  // Codex on an endpoint without /v1/responses: shown as such, with the hint.
  assert.equal(st('codex·qwen3-coder-30b-a3b-instruct'), 'needs-responses');
  assert.match(oss.statusOf(oss.get('codex·qwen3-coder-30b-a3b-instruct')!).why!, /Responses API .* use OpenCode for this model/);
  fs.writeFileSync(path.join(BIN, 'opencode'), '#!/bin/sh\necho 2.4.4\n', { mode: 0o755 });
  assert.equal(st('opencode·inkling-2-mini'), 'ready');
  svc.get(chatonly)!.lastCheck = { ok: false, ms: 3, at: new Date().toISOString(), error: 'connection refused' };
  assert.equal(st('opencode·qwen3-coder-30b-a3b-instruct'), 'model-unreachable');
  oss.update('opencode·inkling-2-mini', { workers: false });
  assert.equal(st('opencode·inkling-2-mini'), 'disabled');
  oss.update('opencode·inkling-2-mini', { workers: true, temperature: 0.4 });
  assert.equal(oss.get('opencode·inkling-2-mini')!.temperature, 0.4);
  assert.throws(() => oss.update('opencode·inkling-2-mini', { temperature: 0.9, reasoning: null }), /exact settings/);
});

test('worker defaults take an engine id; the master is told; removing a model deletes its engines and those defaults', () => {
  reg.setSettings({ workerDefaults: { coding: { engine: 'opencode·qwen3-coder-30b-a3b-instruct', model: 'ignored' }, mechanical: { engine: 'claude-code·inkling-2-mini', model: '' } } });
  assert.deepEqual(reg.settings().workerDefaults.coding, { engine: 'opencode·qwen3-coder-30b-a3b-instruct', model: '' });
  assert.throws(() => reg.setSettings({ workerDefaults: { coding: { engine: 'opencode·nope', model: '' } } }), /open-source engine/);
  const md = reg.enginesSection({ id: 'claude', label: 'Claude Code', model: '' });
  assert.match(md, /\*\*OpenCode · Inkling 2 Mini\*\* \(`engine: "opencode·inkling-2-mini"`\): ready; temperature 0\.4 · reasoning medium\./);
  assert.match(md, /\*\*Codex · Qwen3 Coder\*\* \(`engine: "codex·qwen3-coder-30b-a3b-instruct"`\): needs Responses API/);
  assert.match(md, /mechanical jobs → Claude Code · Inkling 2 Mini \(`engine: "claude-code·inkling-2-mini"`\)/);
  const la = oss.forAssistant().find((e) => e.engine === 'codex·inkling-2-mini')!;
  assert.deepEqual([la.harness, la.model, la.status, la.assistant], ['Codex', 'Inkling-2-Mini', 'ready', false]);
  oss.removeModel(chatonly);
  assert.deepEqual(oss.list().map((e) => e.id).sort(), ['claude-code·inkling-2-mini', 'codex·inkling-2-mini', 'opencode·inkling-2-mini', 'opencode·inkling-2-mini·opencode-inkling-creative']);
  assert.equal(reg.settings().workerDefaults.coding, undefined, 'its engine went: the default went back to the assistant’s engine');
  assert.ok(reg.settings().workerDefaults.mechanical);
  oss.remove('claude-code·inkling-2-mini');
  assert.equal(reg.settings().workerDefaults.mechanical, undefined);
});

test('the runtime a worker gets: the endpoint as each client wants it, the key only there', () => {
  const r = oss.runtime('codex·inkling-2-mini');
  assert.match(r.openaiUrl, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
  assert.equal(r.modelId, 'Inkling-2-Mini');
  assert.equal(r.key, 'sk-secret-key');
  const env = oss.harnessEnv('opencode·inkling-2-mini', '/state/w-1');
  assert.equal(env.KRIYA_ENGINE_KEY, 'sk-secret-key');
  assert.equal(env.OPENCODE_CONFIG, '/state/w-1/opencode/opencode.json');
  assert.equal(env.OPENCODE_DISABLE_DEFAULT_PLUGINS, '1');
  assert.equal(env.XDG_DATA_HOME, '/state/w-1/opencode/data');
  assert.equal(oss.resolve('OpenCode · Inkling 2 Mini')?.id, 'opencode·inkling-2-mini');
  // A host worker on a joined machine (en1-hosts' resolver): the endpoint as its harness wants it.
  const cx = oss.hostEngine('codex·inkling-2-mini')!;
  assert.deepEqual([cx.harness, cx.endpoint.api, cx.endpoint.model, cx.endpoint.key], ['codex', 'openai', 'Inkling-2-Mini', 'sk-secret-key']);
  assert.match(cx.endpoint.url, /\/v1$/);
  const oc = oss.hostEngine('OpenCode · Inkling 2 Mini')!;
  assert.equal(oc.endpoint.api, 'openai');
  assert.equal(oss.hostEngine('nope·nothing'), null);
});

test('NAT-SHELL1: an engine keeps its toolset (full by default), migrates legacy "shell" to "shell-web", the view says which harnesses honour it, the runtime its vision and context', () => {
  const id = 'codex·inkling-2-mini';
  assert.equal(oss.get(id)!.toolset, undefined, 'full by default (nothing stored)');
  assert.equal(oss.engineView(oss.get(id)!).toolset, 'full');
  oss.update(id, { toolset: 'shell' });
  assert.equal(oss.get(id)!.toolset, 'shell-web', 'legacy "shell" migrates to "shell-web"');
  // Codex has no tool allow-list: stored, but the view says plainly that it runs with its full tools.
  assert.match(oss.engineView(oss.get(id)!).toolsetNote!, /shell toolset not supported on Codex/);
  assert.equal(files.get('oss-engines.json') && (files.get('oss-engines.json') as any).engines.find((e: any) => e.id === id).toolset, 'shell-web', 'persisted as shell-web');
  // Legacy "shell" already written on disk migrates cleanly on reload.
  const raw = JSON.parse(JSON.stringify(files.get('oss-engines.json')));
  raw.engines.find((e: any) => e.id === id).toolset = 'shell';
  files.set('oss-engines.json', raw);
  oss.init(store);
  assert.equal(oss.get(id)!.toolset, 'shell-web', 'on-disk legacy "shell" migrates to "shell-web" on init');
  oss.update(id, { toolset: 'full' });
  assert.equal(oss.get(id)!.toolset, undefined, 'full stores nothing');
  assert.throws(() => oss.update(id, { toolset: ['shell', 'browser'] }), /unknown tool "browser"/);
  const k = oss.create({ harness: 'claude', model: inkling, toolset: 'shell-web', name: 'Claude Code · Inkling (shell-web)' });
  assert.equal(k.toolset, 'shell-web');
  assert.equal(oss.engineView(k).toolsetNote, null, 'Claude Code honours it');
  assert.equal(oss.engineView(k).toolsetSupported, true);
  // The same harness × model with only another toolset is a variant (it needed a name above), never a twin.
  assert.ok(oss.list().some((e) => e.id === k.id));
  // What its workers get: the service's vision (unknown: no) and context.
  const r = oss.runtime(k.id);
  assert.equal(r.vision, false);
  svc.get(inkling)!.vision = true;
  assert.equal(oss.runtime(k.id).vision, true);
  assert.equal(oss.modelView(svc.get(inkling)!).vision, true);
  assert.equal(oss.hostEngine(k.id)!.endpoint.context, 262144, 'NAT-PI1: the probed context travels to a joined machine');
  assert.equal(oss.hostEngine(k.id)!.toolset, 'shell-web');
  assert.equal(oss.hostEngine(k.id)!.endpoint.vision, true);
  oss.remove(k.id);
  delete svc.get(inkling)!.vision;
});

test("OpenCode's opencode.json (V2 keys, 0.4.12): the endpoint, the model's settings, upa and gortex as MCP servers, no key in it", () => {
  const c = proto.opencodeConfig({ baseUrl: 'http://192.0.2.20:8888/v1', api: 'openai', modelId: 'Inkling-2-Mini', modelName: 'Inkling 2 Mini', context: 262144, temperature: 0.2, instructions: '/s/AGENTS.md', upaUrl: 'http://127.0.0.1:8080/mcp', tools: { 'code-graph': { type: 'stdio', command: 'sh', args: ['/t/run.sh'], env: { HOME: '/g' } }, 'bad name;': { command: 'x' } } }) as any;
  // OpenCode 2 reads V1 keys (provider, npm, options, permission, small_model, autoupdate, mcp.<name>.enabled) by
  // migrating them; Kriya writes the V2 ones it migrates them to (checked with 2.4.4 and 2.4.5's `debug config`).
  for (const k of ['provider', 'permission', 'small_model', 'autoupdate']) assert.equal(c[k], undefined, k);
  const p = c.providers.kriya;
  assert.equal(p.package, 'aisdk:@ai-sdk/openai-compatible');
  assert.deepEqual(p.settings, { baseURL: 'http://192.0.2.20:8888/v1', apiKey: '{env:KRIYA_ENGINE_KEY}' });
  const m = p.models['Inkling-2-Mini'];
  assert.equal(m.name, 'Inkling 2 Mini');
  assert.deepEqual(m.body, { temperature: 0.2 });
  assert.deepEqual(m.capabilities, { tools: true });
  assert.deepEqual(m.variants.find((v: any) => v.id === 'high'), { id: 'high', settings: { reasoningEffort: 'high' } });
  assert.deepEqual(m.variants.map((v: any) => v.id), ['low', 'medium', 'high', 'xhigh']);
  assert.deepEqual(m.limit, { context: 262144, output: 32768 });
  assert.deepEqual(c.model, { providerID: 'kriya', model: 'Inkling-2-Mini' });
  assert.deepEqual(c.agents, { title: { model: { providerID: 'kriya', model: 'Inkling-2-Mini' } } });
  assert.equal(c.update, 'disable');
  assert.equal(c.share, 'disabled');
  assert.deepEqual(c.permissions, ['edit', 'shell', 'webfetch', 'external_directory'].map((action) => ({ action, resource: '*', effect: 'allow' })));
  assert.deepEqual(c.instructions, ['/s/AGENTS.md']);
  assert.deepEqual(c.mcp.servers.upa, { type: 'remote', url: 'http://127.0.0.1:8080/mcp', headers: { Authorization: 'Bearer {env:UPA_TOKEN}' }, disabled: false });
  assert.deepEqual(c.mcp.servers['code-graph'], { type: 'local', command: ['sh', '/t/run.sh'], environment: { HOME: '/g' }, disabled: false });
  assert.equal(c.mcp.servers['bad name;'], undefined);
  const a = proto.opencodeConfig({ baseUrl: 'http://x/v1', api: 'anthropic', modelId: 'm' }) as any;
  assert.equal(a.providers.kriya.package, 'aisdk:@ai-sdk/anthropic');
  assert.equal(a.providers.kriya.models.m.body, undefined, 'no temperature: none sent');
  assert.equal(a.providers.kriya.models.m.limit.context, 131072);
  assert.equal(a.mcp, undefined);
  // V2 (2.4.5): a private server per run, no prompts, the variant in --model.
  assert.deepEqual(proto.runArgs({ modelId: 'Inkling-2-Mini', sessionId: 'ses_1', reasoning: 'high' }), ['run', '--standalone', '--auto', '--format', 'json', '--session', 'ses_1', '--model', 'kriya/Inkling-2-Mini#high']);
  assert.deepEqual(proto.runArgs({ modelId: 'm', reasoning: 'evil; rm' }), ['run', '--standalone', '--auto', '--format', 'json', '--model', 'kriya/m']);
  const t = proto.turnScript({ bin: 'opencode', dir: '/s/w', cwd: '/work', modelId: 'm', sessionId: null, reasoning: null });
  assert.match(t, /'opencode' 'run' '--standalone' '--auto' '--format' 'json' '--model' 'kriya\/m' -- "\$\(cat '\/s\/w'\/prompt\.txt\)" < \/dev\/null > '\/s\/w'\/turn\.jsonl/);
  assert.equal(proto.OPENCODE_PACKAGE, '@opencode/cli@2.4.5');
  // What V2 says to --version.
  assert.equal(parseVersion('opencode v2.4.4\n'), '2.4.4');
  assert.equal(parseVersion('2.1.302 (Claude Code)'), '2.1.302');
  assert.equal(parseVersion('codex-cli 0.166.0'), '0.166.0');
});

test("OpenCode V2's code mode (2.4.4, a real run): MCP calls inside `execute` scripts are counted by server", () => {
  assert.deepEqual(proto.codeCalls('const a = await tools["code-graph"].get_repo_outline({}); await tools.upa.progress({text:"x"}); tools[\'code-graph\']["search_symbols"]({q:1})'), [['code-graph', 'get_repo_outline'], ['upa', 'progress'], ['code-graph', 'search_symbols']]);
  assert.deepEqual(proto.codeCalls('return await search({ query: "code-graph" })'), []);
  const lines = fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'opencode2-run.jsonl'), 'utf8').split('\n').filter(Boolean);
  const p = new proto.OpenCodeParser();
  const ev = lines.flatMap((l) => p.feed(l));
  assert.ok(p.completed);
  assert.ok(ev.some((e) => e.kind === 'tool' && e.name === 'Bash'), 'V2 "shell" is Bash');
  assert.ok(ev.some((e) => e.kind === 'tool' && e.name === 'Execute' && /code-graph\.get_repo_outline/.test(e.summary)));
  assert.equal(p.mcpCalls['code-graph'], 1);
  assert.ok(p.usage!.input_tokens > 50_000 && p.usage!.output_tokens > 500);
});

test("OpenCode's JSON events (1.19.6, a real run with gortex): text, tools, MCP calls by server, tokens", () => {
  const lines = fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'opencode-run.jsonl'), 'utf8').split('\n').filter(Boolean);
  const p = new proto.OpenCodeParser();
  const ev = lines.flatMap((l) => p.feed(l));
  assert.match(p.threadId!, /^ses_/);
  assert.ok(p.completed);
  assert.match(p.lastText, /add.*mul|mul.*add/);
  assert.ok(ev.some((e) => e.kind === 'tool' && e.name === 'mcp__code-graph__search_symbols'));
  assert.ok(ev.some((e) => e.kind === 'tool' && e.name === 'Bash'));
  assert.ok((p.mcpCalls['code-graph'] ?? 0) >= 3);
  assert.ok(p.usage!.input_tokens > 1000 && p.usage!.output_tokens > 0);
  assert.match(proto.renderEvents(lines), /\[turn done: \d+ in \/ \d+ out tokens; MCP calls: code-graph \d+\]/);
  const bad = new proto.OpenCodeParser();
  bad.feed(JSON.stringify({ type: 'error', sessionID: 'ses_x', error: { name: 'APIError', data: { message: 'Connection refused' } } }));
  assert.equal(bad.error, 'Connection refused');
  assert.ok(bad.failed);
});

test("Codex on an engine: a model provider of its own (Responses API), web search off, no ChatGPT sign-in", () => {
  const toml = codex.configToml({ model: 'Inkling-2-Mini', effort: 'high', sandbox: 'danger-full-access', upaUrl: 'http://127.0.0.1:1/mcp', tokenEnv: 'UPA_TOKEN', provider: { name: 'Inkling 2 Mini', baseUrl: 'http://192.0.2.20:8888/v1', envKey: 'KRIYA_ENGINE_KEY', context: 262144 } });
  assert.match(toml, /^model_provider = "kriya"$/m);
  assert.match(toml, /^web_search = "disabled"$/m);
  assert.match(toml, /^model_context_window = 262144$/m);
  assert.match(toml, /\[model_providers\.kriya\]\nname = "Inkling 2 Mini"\nbase_url = "http:\/\/192\.0\.2\.20:8888\/v1"\nwire_api = "responses"\nenv_key = "KRIYA_ENGINE_KEY"/);
  // Top-level keys come before the first table (TOML).
  assert.ok(toml.indexOf('approval_policy') < toml.indexOf('[model_providers.kriya]'));
  assert.ok(!/sk-|auth\.json/.test(toml));
  const s = codex.turnScript({ bin: 'codex', dir: '/s', cwd: '/w', authDir: '/home/a/.codex', threadId: null, install: false, ownProvider: true });
  assert.ok(!s.includes('auth.json'), 'the ChatGPT sign-in is neither checked nor linked');
  assert.match(codex.turnScript({ bin: 'codex', dir: '/s', cwd: '/w', authDir: '/a', threadId: null, install: false }), /auth\.json/);
});
