import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// EN1 on machines joined with Kriya Host, Pi and Qwen Code: the pins kriya-host is asked for, the files a turn writes
// there (enginehost.ts: Pi's agent dir, Qwen Code's home; upa at Kriya's address with $HW_TOKEN, gortex there as the
// code-graph MCP server, no key), readiness by what the machine reports, and engines named `pi:` / `qwen:<service>`.

const ROOT = tmpDir('kriya-en1-hosts-pq-');
const SERVICES = path.join(ROOT, 'services.json');
fs.writeFileSync(SERVICES, JSON.stringify({ services: { inkling: { kind: 'llm', label: 'Inkling 2 Mini', url: 'http://192.0.2.20:8888', model: 'Inkling-2-Mini', token: 'sk-x' } } }));
process.env.UPA_SERVICES_FILE = SERVICES;

const hostlink = await import('../server/hosts/hostlink.ts');
const { engineFiles } = await import('../server/hosts/enginehost.ts');
const { resolveEngine } = await import('../server/engineresolve.ts');
const { HARNESS_PINS } = await import('../server/harnesspins.ts');

const W = { id: 'hw1', allow: [], token: 't', model: '', effort: 'medium', endpoint: { url: 'http://192.0.2.20:8888/v1', api: 'openai' as const, model: 'Inkling-2-Mini', key: 'sk-x' } } as any;

test('the pins kriya-host is asked for: Pi 1.8.0, Qwen Code 0.29.4 (the same as Kriya One’s)', () => {
  assert.deepEqual([HARNESS_PINS.pi.npm, HARNESS_PINS.pi.version, HARNESS_PINS.qwen.npm, HARNESS_PINS.qwen.version], ['@earendil-works/pi-coding-agent', '1.8.0', '@qwen-code/qwen-code', '0.29.4']);
  assert.deepEqual(hostlink.INSTALLABLE, ['claude', 'codex', 'agy', 'opencode', 'pi', 'qwen']);
});

test("a Pi turn's files: models.json on the endpoint, mcp.json with upa ($HW_TOKEN) and gortex, rules; no key", () => {
  const f = engineFiles('pi', W, 'http://192.168.20.5:7000/hw/mcp', '/usr/local/bin/gortex');
  assert.deepEqual(f.map((x) => x.name), ['pi/models.json', 'pi/mcp.json', 'pi/settings.json', 'pi/AGENTS.md']);
  const models = JSON.parse(f[0]!.content);
  assert.equal(models.providers.kriya.baseUrl, 'http://192.0.2.20:8888/v1');
  assert.equal(models.providers.kriya.apiKey, '$KRIYA_ENGINE_KEY');
  const mcp = JSON.parse(f[1]!.content).mcpServers;
  assert.deepEqual(mcp.upa, { url: 'http://192.168.20.5:7000/hw/mcp', headers: { Authorization: 'Bearer ${HW_TOKEN}' }, exposure: 'direct' });
  assert.deepEqual(mcp['code-graph'], { command: '/usr/local/bin/gortex', args: ['mcp', '--tools', 'nav,+explain_change_impact'], exposure: 'direct' });
  assert.match(f[3]!.content, /a Pi session/);
  assert.ok(!f.some((x) => x.content.includes('sk-x')));
  // No gortex on the machine: upa only.
  assert.deepEqual(Object.keys(JSON.parse(engineFiles('pi', W, 'http://k/hw/mcp', null)[1]!.content).mcpServers), ['upa']);
});

test("a Qwen Code turn's files: settings.json with upa and gortex trusted and always loaded, QWEN.md; no key", () => {
  const f = engineFiles('qwen', W, 'http://k/hw/mcp', '/g/gortex');
  assert.deepEqual(f.map((x) => x.name), ['qwen/settings.json', 'qwen/QWEN.md']);
  const s = JSON.parse(f[0]!.content);
  assert.equal(s.mcpServers.upa.headers.Authorization, 'Bearer ${HW_TOKEN}');
  assert.equal(s.mcpServers['code-graph'].trust, true);
  assert.equal(s.mcpServers['code-graph'].alwaysLoadTools, true);
  assert.ok(!f.some((x) => x.content.includes('sk-x')));
  assert.throws(() => engineFiles('qwen', { ...W, endpoint: undefined }, 'http://k', null), /model endpoint/);
});

test('ready where installed (no sign-in: the endpoint is Kriya’s); not installed, older Kriya Host', () => {
  const engines = [{ id: 'pi', label: 'Pi', found: true, version: '1.8.0', signedIn: null, by: 'kriya' }, { id: 'qwen', label: 'Qwen Code', found: false }];
  const m = { label: 'gpu-box', info: { os: 'linux' } as any, caps: { jobs: ['claude', 'opencode', 'pi', 'qwen', 'task'], engines } as any };
  assert.equal(hostlink.jobReadiness(m, 'pi'), null);
  assert.match(hostlink.jobReadiness(m, 'qwen')!, /^Qwen Code is not installed on gpu-box: Install it in Settings → Devices → Machines/);
  assert.match(hostlink.jobReadiness({ ...m, caps: { ...m.caps, jobs: ['claude', 'opencode', 'task'] } }, 'pi')!, /older Kriya Host without Pi host workers/);
  assert.deepEqual(hostlink.harnessesOf(m).filter((h) => h.id === 'pi' || h.id === 'qwen').map((h) => [h.id, h.label, h.ok]), [['pi', 'Pi', true], ['qwen', 'Qwen Code', false]]);
});

test('engines named pi:<service> / qwen:<service> (the fallback resolver): the OpenAI endpoint with /v1', () => {
  const r = resolveEngine('pi:inkling')!;
  assert.deepEqual([r.harness, r.endpoint!.api, r.endpoint!.url, r.endpoint!.model], ['pi', 'openai', 'http://192.0.2.20:8888/v1', 'Inkling-2-Mini']);
  assert.equal(resolveEngine('qwen:inkling')!.harness, 'qwen');
  assert.equal(resolveEngine('qwen'), null, 'Qwen Code has no account of its own: an endpoint is needed');
});

test('spawn_host_worker takes Kriya One’s engine ids (pi·<model>, with its middle dot) and the fallback ones', async () => {
  const { ENGINE_ID } = await import('../server/hosts/hostworkers.ts');
  for (const id of ['pi·inkling-2-mini', 'qwen·inkling-2-mini', 'opencode·qwen3-coder-30b-a3b-instruct', 'opencode:inkling@Inkling-2-Mini', 'codex']) assert.match(id, ENGINE_ID, id);
  for (const id of ['', '·pi', 'pi inkling', 'a;b', '$(x)', 'x'.repeat(129)]) assert.doesNotMatch(id, ENGINE_ID, id);
});

test('NAT-PI1 + NAT-SHELL1: Pi and Qwen host worker files honour probed context, vision, shell toolset, and rules line', async () => {
  const ts = await import('../server/toolset.ts');
  const ep = { url: 'http://192.0.2.20:8888/v1', api: 'openai' as const, model: 'deepseek-v4.1', key: 'sk-x', context: 1_048_576, vision: false };
  const shellText = ts.resolveToolset('shell', 'pi', false);
  const fPi = engineFiles('pi', { ...W, endpoint: ep, toolset: shellText }, 'http://k/hw/mcp', '/g/gortex');
  const models = JSON.parse(fPi.find((x) => x.name === 'pi/models.json')!.content);
  assert.equal(models.providers.kriya.models[0].contextWindow, 1_048_576, 'NAT-PI1: probed context reaches Pi host worker');
  assert.deepEqual(models.providers.kriya.models[0].input, ['text']);
  const mcp = JSON.parse(fPi.find((x) => x.name === 'pi/mcp.json')!.content).mcpServers;
  assert.deepEqual(Object.keys(mcp), ['upa']);
  assert.equal(mcp.upa.exposure, 'hidden');
  assert.deepEqual(mcp.upa.toolExposure, { progress: 'direct', finish: 'direct', ask_master: 'direct' });
  const settings = JSON.parse(fPi.find((x) => x.name === 'pi/settings.json')!.content);
  assert.deepEqual(settings.defaultTools, ['bash']);
  assert.match(fPi.find((x) => x.name === 'pi/AGENTS.md')!.content, /Toolset: shell \+ image \+ web\. You have a shell \(Pi has no built-in web tool; use the shell for web\) plus Kriya's progress, finish and ask_master/);

  // Vision on: input includes image, defaultTools includes read.
  const shellVis = ts.resolveToolset('shell-web', 'pi', true);
  const fPiV = engineFiles('pi', { ...W, endpoint: { ...ep, vision: true }, toolset: shellVis }, 'http://k/hw/mcp', '/g/gortex');
  assert.deepEqual(JSON.parse(fPiV.find((x) => x.name === 'pi/models.json')!.content).providers.kriya.models[0].input, ['text', 'image']);
  assert.deepEqual(JSON.parse(fPiV.find((x) => x.name === 'pi/settings.json')!.content).defaultTools, ['bash', 'read']);

  // Qwen Code on shell-web: tools.core + includeTools + no code-graph + rules line.
  const shellQ = ts.resolveToolset('shell-web', 'qwen', false);
  const fQ = engineFiles('qwen', { ...W, endpoint: ep, toolset: shellQ }, 'http://k/hw/mcp', '/g/gortex');
  const qs = JSON.parse(fQ.find((x) => x.name === 'qwen/settings.json')!.content);
  assert.deepEqual(qs.tools, { core: ['run_shell_command', 'web_search', 'web_fetch'] });
  assert.deepEqual(Object.keys(qs.mcpServers), ['upa']);
  assert.deepEqual(qs.mcpServers.upa.includeTools, ['progress', 'finish', 'ask_master']);
  assert.match(fQ.find((x) => x.name === 'qwen/QWEN.md')!.content, /Toolset: shell \+ image \+ web/);
});

test('NAT-SHELL1: Claude host worker argv, slim env, settings allow, and view (toolsShown)', async () => {
  const hw = await import('../server/hosts/hostworkers.ts');
  const ts = await import('../server/toolset.ts');
  const base: any = {
    id: 'hwts1',
    agent: 'a1',
    approvalId: '',
    name: 'sh-host',
    task: 'Build',
    approach: '',
    verification: '',
    folder: '/tmp/hwts1',
    extraDirs: [],
    model: 'sonnet',
    effort: 'medium',
    allow: [],
    status: 'working',
    progress: [],
    result: null,
    pending: [],
    briefSent: false,
    nudges: 0,
    awaitingAnswer: false,
    finishedThisTurn: false,
    turn: null,
    sessionId: 'sid-hwts1',
    token: 'tok-hwts1',
    createdAt: new Date().toISOString(),
    finishedAt: null,
  };
  // Full Claude host worker: no --tools, no slim env, full allow.
  const fullArgs = hw.claudeArgs(base, '/tmp/state', false);
  assert.ok(!fullArgs.includes('--tools'));
  assert.ok(!fullArgs.includes('--bare'));
  assert.equal((hw.sessionEnv(base, '/tmp/state') as any).CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT, undefined);
  assert.match((hw.view(base) as any).toolsShown, /^full: Claude Code's own tools/);

  // Shell-web (and legacy "shell") on Anthropic Claude (vision=true): --tools Bash,Read,WebSearch,WebFetch, slim env, slim allow, rules line in system prompt.
  const shClaude = { ...base, toolset: 'shell' as const };
  const shArgs = hw.claudeArgs(shClaude, '/tmp/state', false);
  assert.equal(shArgs[shArgs.indexOf('--tools') + 1], 'Bash,Read,WebSearch,WebFetch');
  assert.ok(!shArgs.includes('--bare'));
  assert.match(shArgs[shArgs.indexOf('--append-system-prompt') + 1]!, /Toolset: shell \+ image \+ web/);
  const shEnv = hw.sessionEnv(shClaude, '/tmp/state') as Record<string, string>;
  for (const [k, v] of Object.entries(ts.CLAUDE_SLIM_ENV)) assert.equal(shEnv[k], v, k);
  assert.deepEqual(hw.settingsFor(shClaude).permissions.allow, ['Bash', 'Read', 'WebSearch', 'WebFetch', 'mcp__upa__progress', 'mcp__upa__finish', 'mcp__upa__ask_master']);
  assert.equal((hw.view(shClaude) as any).toolsShown, 'shell + image + web: shell (Bash), image viewer (Read), web (WebSearch, WebFetch) + Kriya: progress, finish, ask_master');

  // Shell-web on text-only endpoint Claude (vision=false): --tools Bash,WebSearch,WebFetch (no Read).
  const shText = { ...base, toolset: 'shell-web' as const, endpoint: { url: 'http://192.0.2.20:8888', api: 'anthropic' as const, model: 'deepseek-v4.1', vision: false } };
  const shTextArgs = hw.claudeArgs(shText, '/tmp/state', false);
  assert.equal(shTextArgs[shTextArgs.indexOf('--tools') + 1], 'Bash,WebSearch,WebFetch');
  assert.deepEqual(hw.settingsFor(shText).permissions.allow, ['Bash', 'WebSearch', 'WebFetch', 'mcp__upa__progress', 'mcp__upa__finish', 'mcp__upa__ask_master']);
  assert.match((hw.view(shText) as any).toolsShown, /^shell \+ image \+ web: shell \(Bash\), web \(WebSearch, WebFetch\) \+ Kriya: progress, finish, ask_master \(no image viewer/);
});
