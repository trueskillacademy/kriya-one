import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';

// NAT-SHELL1 (0.5.4): worker-level and engine-level toolset end-to-end:
// - spawnWorker({ ..., toolset: "shell" | custom | "full" }) + engine default fallback + worker override
// - stored on Worker, surfaced on workerView ("Tools the model got" = toolsShown, toolset, toolsetNote)
// - workerRules includes shellRulesLine on non-full toolsets, omits it on full
// - upa MCP server (verbsFor + callVerb) restricts slim workers to progress / finish / ask_master only

const HOME = tmpDir('upa-wtoolset-');
const SOCKET = `upa-wtoolset-${process.pid}`;
process.env.UPA_HOME = path.join(HOME, 'home');
process.env.KRIYA_MODE = 'one';
process.env.UPA_TMUX_SOCKET = SOCKET;
process.env.UPA_CLAUDE_BIN = '/bin/false';
process.env.UPA_CODEX_BIN = '/bin/false';
process.env.UPA_AGY_BIN = '/nonexistent/agy';
process.env.UPA_AGY_HOME = path.join(HOME, 'agy-home');
process.env.CLAUDE_CONFIG_DIR = path.join(HOME, 'claude-config');
const CODEX = path.join(HOME, 'codex-auth');
process.env.UPA_CODEX_AUTH_DIR = CODEX;
fs.mkdirSync(CODEX, { recursive: true });
fs.writeFileSync(path.join(CODEX, 'auth.json'), '{"fake":true}');

const reg = await import('../server/engineregistry.ts');
const svc = await import('../server/oneservices.ts');
const oss = await import('../server/ossengines.ts');
const workers = await import('../server/workers.ts');
const verbs = await import('../server/verbs.ts');
const ts = await import('../server/toolset.ts');

const files = new Map<string, unknown>();
const storeObj = {
  read: <T>(n: string) => (files.get(n) as T) ?? null,
  write: (n: string, d: unknown) => void files.set(n, JSON.parse(JSON.stringify(d))),
};
reg.init({ ...storeObj, models: () => [] });
svc.init(storeObj);
oss.init(storeObj);

// Seed a text-only LLM service (DeepSeek-style) and a vision LLM service.
const textLlm = svc.upsert(
  { url: 'http://192.0.2.40:8000/v1', kind: 'llm', label: 'Text LLM', model: 'deepseek-v4.1', apiStyle: 'both' },
  'user',
  { api: 'anthropic', apis: { anthropic: true, openai: true, responses: false }, context: 1_048_576, vision: false, lastCheck: { at: new Date().toISOString(), ok: true, ms: 5 } },
);
const visionLlm = svc.upsert(
  { url: 'http://192.0.2.41:8000/v1', kind: 'llm', label: 'Vision LLM', model: 'qwen-vl', apiStyle: 'both' },
  'user',
  { api: 'anthropic', apis: { anthropic: true, openai: true, responses: false }, context: 262_144, vision: true, lastCheck: { at: new Date().toISOString(), ok: true, ms: 5 } },
);

after(async () => {
  await new Promise((r) => setTimeout(r, 800));
  for (const w of workers.workersView()) await workers.stopWorker(w.id).catch(() => {});
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  await new Promise((r) => setTimeout(r, 400));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
});

test('NAT-SHELL1: spawnWorker stores toolset, computes toolsShown for the card, and inherits per-engine default', () => {
  // Explicit legacy "shell" on built-in Claude (vision=true → Bash + Read + WebSearch + WebFetch) migrates to "shell-web".
  const r1 = workers.spawnWorker({ name: 'sh-claude', task: 'Run a build', harness: 'claude', toolset: 'shell', folder: path.join(HOME, 'ws', 'sh-claude') }) as any;
  assert.equal(r1.toolset, 'shell-web');
  const v1 = workers.workerView(workers.getWorker(r1.worker_id)) as any;
  assert.equal(v1.toolset, 'shell-web');
  assert.equal(v1.toolsShown, 'shell + image + web: shell (Bash), image viewer (Read), web (WebSearch, WebFetch) + Kriya: progress, finish, ask_master');
  assert.equal(v1.toolsetNote, undefined);

  // Per-engine default on Claude Code (even when Claude Code is the master's own engine!).
  reg.setSettings({ engineDefaults: { claude: { toolset: 'shell-web' } } });
  const r2 = workers.spawnWorker({ name: 'sh-def', task: 'Run tests', harness: 'claude', folder: path.join(HOME, 'ws', 'sh-def') }) as any;
  assert.equal(r2.toolset, 'shell-web');
  const v2 = workers.workerView(workers.getWorker(r2.worker_id)) as any;
  assert.equal(v2.toolset, 'shell-web');
  assert.match(v2.toolsShown, /^shell \+ image \+ web: shell \(Bash\), image viewer \(Read\), web \(WebSearch, WebFetch\)/);

  // Explicit toolset: 'full' overrides the engine's 'shell-web' default.
  const r3 = workers.spawnWorker({ name: 'full-ov', task: 'Normal work', harness: 'claude', toolset: 'full', folder: path.join(HOME, 'ws', 'full-ov') }) as any;
  assert.equal(r3.toolset, undefined);
  const v3 = workers.workerView(workers.getWorker(r3.worker_id)) as any;
  assert.equal(v3.toolset, 'full');
  assert.match(v3.toolsShown, /^full: Claude Code's own tools/);
  reg.setSettings({ engineDefaults: { claude: null } });

  // Unsupported harness (Codex): falls back to full and surfaces "shell toolset not supported" on view + return.
  const r4 = workers.spawnWorker({ name: 'sh-codex', task: 'Refactor module', harness: 'codex', toolset: 'shell-web', folder: path.join(HOME, 'ws', 'sh-codex') }) as any;
  assert.match(r4.toolset_note, /shell toolset not supported on Codex/);
  const v4 = workers.workerView(workers.getWorker(r4.worker_id)) as any;
  assert.match(v4.toolsShown, /^full \(shell toolset not supported on Codex/);
  assert.match(v4.toolsetNote, /shell toolset not supported on Codex/);

  // Invalid toolset is rejected cleanly.
  assert.throws(() => workers.spawnWorker({ name: 'bad', task: 'x', toolset: ['shell', 'teleport'], folder: path.join(HOME, 'ws', 'bad') }), /unknown tool "teleport"/);
});

test('NAT-SHELL1: OSS engine toolset & model vision (text-only vs vision) flow to worker and card', () => {
  const eText = oss.create({ harness: 'claude', model: textLlm.id, toolset: 'shell-web', name: 'Claude · Text (shell-web)' });
  const eVis = oss.create({ harness: 'claude', model: visionLlm.id, toolset: 'shell', name: 'Claude · Vision (shell legacy)' });

  const rt = workers.spawnWorker({ name: 'oss-text', task: 'Count lines', engine: eText.id, folder: path.join(HOME, 'ws', 'oss-text') }) as any;
  const vt = workers.workerView(workers.getWorker(rt.worker_id)) as any;
  assert.equal(vt.toolset, 'shell-web');
  assert.match(vt.toolsShown, /^shell \+ image \+ web: shell \(Bash\), web \(WebSearch, WebFetch\) \+ Kriya: progress, finish, ask_master \(no image viewer/);
  assert.equal(vt.tools.includes('code-graph'), false, 'slim toolset does not auto-attach code-graph');

  const rv = workers.spawnWorker({ name: 'oss-vis', task: 'Inspect chart', engine: eVis.id, folder: path.join(HOME, 'ws', 'oss-vis') }) as any;
  const vv = workers.workerView(workers.getWorker(rv.worker_id)) as any;
  assert.equal(vv.toolset, 'shell-web');
  assert.equal(vv.toolsShown, 'shell + image + web: shell (Bash), image viewer (Read), web (WebSearch, WebFetch) + Kriya: progress, finish, ask_master');
});

test('NAT-SHELL1: workerRules appends shellRulesLine only when slim; upa MCP restricts slim workers to essentials', async () => {
  const shV = ts.resolveToolset('shell-web', 'claude', true);
  const full = ts.resolveToolset('full', 'claude', true);
  assert.match(workers.workerRules([], shV), /Toolset: shell \+ image \+ web\. You have a shell, one tool that views images, and web search\/fetch/);
  assert.match(workers.workerRules([], shV), /kriya-tool list/);
  assert.doesNotMatch(workers.workerRules([], shV), /code-graph\.search_symbols/, 'no code-graph hint without code-graph tool');
  assert.match(workers.workerRules(['code-graph'], shV), /code-graph\.search_symbols/, 'code-graph hint included when worker has code-graph');
  assert.doesNotMatch(workers.workerRules([], full), /Toolset: shell/);

  const shW = workers.spawnWorker({ name: 'mcp-slim', task: 'Check MCP', harness: 'claude', toolset: 'shell', folder: path.join(HOME, 'ws', 'mcp-slim') }) as any;
  const fullW = workers.spawnWorker({ name: 'mcp-full', task: 'Check MCP full', harness: 'claude', folder: path.join(HOME, 'ws', 'mcp-full') }) as any;

  const slimCaller = { session: `w-${shW.worker_id}`, role: 'worker' as const, workerId: shW.worker_id };
  const fullCaller = { session: `w-${fullW.worker_id}`, role: 'worker' as const, workerId: fullW.worker_id };

  const slimNames = verbs.verbsFor('worker', slimCaller).map(([n]) => n).sort();
  assert.deepEqual(slimNames, ['ask_master', 'finish', 'progress'], 'slim worker gets ONLY the Kriya trio on upa MCP');

  const fullNames = verbs.verbsFor('worker', fullCaller).map(([n]) => n);
  assert.ok(fullNames.length > 3, 'full worker keeps the usual worker verbs');

  const nonEssential = fullNames.find((n) => !(ts.ESSENTIALS as readonly string[]).includes(n))!;
  assert.ok(nonEssential, 'full worker has at least one non-essential verb');

  // Calling a non-essential worker verb as a slim worker via MCP is refused (403).
  await assert.rejects(() => verbs.callVerb(nonEssential, {}, slimCaller, 'mcp'), /toolset/i);
  // Essentials still work via MCP.
  const ok = await verbs.callVerb('progress', { text: 'working' }, slimCaller, 'mcp');
  assert.deepEqual(ok, { ok: true });
  // Hidden cliOnly verbs stay off MCP (404), and work over REST for kriya / kriya-tool even on slim workers.
  await assert.rejects(() => verbs.callVerb('kriya_tool_servers', {}, slimCaller, 'mcp'), /unknown verb/);
  await assert.rejects(() => verbs.callVerb('ask_master_wait', { question: 'hi' }, slimCaller, 'mcp'), /unknown verb/);
  const srv = (await verbs.callVerb('kriya_tool_servers', {}, slimCaller, 'rest')) as { servers: Record<string, unknown> };
  assert.equal(typeof srv.servers, 'object');
});
