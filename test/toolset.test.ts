import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as kriyaTool from '../server/kriyatool.ts';
import * as pi from '../server/piproto.ts';
import * as qwen from '../server/qwenproto.ts';
import * as session from '../server/session.ts';
import * as ts from '../server/toolset.ts';

// NAT-SHELL1 + NAT-PI1 (0.5.4): the "shell only" toolset per harness (server/toolset.ts) and what each harness's argv,
// env and config files become for it, vision on and off. Flags checked against the pinned CLIs (INTEGRATOR-NOTES.md):
// Claude Code 2.1.322/2.1.348 `--tools`, pi 1.8.0 `--tools` / `-ns` / `-nc` / mcp.json toolExposure, Qwen Code 0.29.4
// `tools.core` / mcpServers.includeTools.

const GORTEX = { 'code-graph': { command: 'sh', args: ['/tools/code-graph/run.sh'], env: {} } };
const UPA = { url: 'http://one:8080/mcp', tokenEnv: 'UPA_TOKEN' };
const shellV = ts.resolveToolset('shell', 'pi', true);
const shellT = ts.resolveToolset('shell', 'pi', false);
const full = ts.resolveToolset(undefined, 'pi', true);

test('parseToolset: full, shell, a custom list (array or string), errors', () => {
  assert.equal(ts.parseToolset(undefined), undefined);
  assert.equal(ts.parseToolset(''), undefined);
  assert.equal(ts.parseToolset('full'), 'full');
  assert.equal(ts.parseToolset('shell'), 'shell');
  assert.equal(ts.parseToolset(['shell']), 'shell');
  assert.deepEqual(ts.parseToolset('edit, shell write'), ['shell', 'edit', 'write'], 'the list in TOOL_NAMES order, deduplicated');
  assert.deepEqual(ts.parseToolset(['Read', 'shell', 'read']), ['shell', 'read']);
  assert.throws(() => ts.parseToolset(['shell', 'browser']), /unknown tool "browser"/);
  assert.throws(() => ts.parseToolset(42), /toolset is "full", "shell" or a list/);
  assert.throws(() => ts.parseToolset([]), /name at least one/);
  assert.equal(ts.savedToolset('nonsense'), undefined, 'a bad saved value reads as not set, never a throw');
  assert.equal(ts.toolsetText(['shell', 'edit']), 'shell, edit');
});

test('resolveToolset: shell is the shell + the image viewer only with vision; unsupported harnesses fall back to full', () => {
  assert.deepEqual(shellV.tools, ['shell', 'image']);
  assert.deepEqual(shellT.tools, ['shell']);
  assert.equal(shellT.mode, 'shell');
  assert.equal(full.mode, 'full');
  assert.equal(ts.slim(full), false);
  assert.equal(ts.slim(shellT), true);
  assert.deepEqual(ts.resolveToolset(['shell', 'image', 'edit'], 'claude', false).tools, ['shell', 'edit'], 'no image tool for a text-only model, even when listed');
  for (const h of ['codex', 'agy', 'opencode']) {
    const r = ts.resolveToolset('shell', h, true);
    assert.equal(r.mode, 'full', h);
    assert.equal(r.asked, 'shell');
    assert.match(r.note!, /shell toolset not supported on (Codex|Antigravity|OpenCode): it runs with its full tools/);
    assert.match(ts.toolsShown(r, h), /^full \(shell toolset not supported/);
  }
  for (const h of ['claude', 'local', 'pi', 'qwen']) assert.equal(ts.resolveToolset('shell', h, false).mode, 'shell', h);
});

test('Claude Code: --tools "Bash,Read" with vision, "Bash" without; the slim env; never --bare', () => {
  assert.equal(ts.claudeToolsArg(ts.resolveToolset('shell', 'claude', true)), 'Bash,Read');
  assert.equal(ts.claudeToolsArg(ts.resolveToolset('shell', 'local', false)), 'Bash');
  assert.equal(ts.claudeToolsArg(ts.resolveToolset('full', 'claude', true)), null);
  assert.equal(ts.claudeToolsArg(ts.resolveToolset(['shell', 'edit', 'search', 'web'], 'claude', true)), 'Bash,Edit,Glob,Grep,WebFetch,WebSearch');
  assert.deepEqual(Object.keys(ts.CLAUDE_SLIM_ENV).sort(), ['CLAUDE_CODE_DISABLE_BUNDLED_SKILLS', 'CLAUDE_CODE_DISABLE_CLAUDE_MDS', 'CLAUDE_CODE_DISABLE_EXPLORE_PLAN_AGENTS', 'CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT']);
  assert.ok(Object.values(ts.CLAUDE_SLIM_ENV).every((v) => v === '1'));
  assert.deepEqual(ts.claudeEssentialAllow(), ['mcp__upa__progress', 'mcp__upa__finish', 'mcp__upa__ask_master']);
});

test("Pi argv: --tools bash (+ read with vision) and upa's essentials, no skills / context files; full: unchanged", () => {
  const base = ['--agent-dir', '/s/pi', '--mode', 'json', '--model', 'kriya/M', '-na'];
  assert.deepEqual(pi.runArgs({ agentDir: '/s/pi', modelId: 'M' }), base, 'no toolset: exactly as before');
  assert.deepEqual(pi.runArgs({ agentDir: '/s/pi', modelId: 'M', toolset: full }), base);
  assert.deepEqual(pi.runArgs({ agentDir: '/s/pi', modelId: 'M', toolset: shellT }), [...base, '--tools', 'bash,mcp__upa__progress,mcp__upa__finish,mcp__upa__ask_master', '-ns', '-nc']);
  assert.deepEqual(pi.runArgs({ agentDir: '/s/pi', modelId: 'M', toolset: shellV, sessionId: 'abc' }), [...base, '--tools', 'bash,read,mcp__upa__progress,mcp__upa__finish,mcp__upa__ask_master', '-ns', '-nc', '--session-id', 'abc']);
});

test("Pi files on shell: only upa (essentials direct, the rest hidden), defaultTools, image input only with vision", () => {
  const f = pi.piFiles({ baseUrl: 'http://x/v1', api: 'openai', modelId: 'M', upa: UPA, tools: GORTEX, toolset: shellT });
  const m = (f['mcp.json'] as any).mcpServers;
  assert.deepEqual(Object.keys(m), ['upa'], "the worker's other MCP servers (code-graph) are left out");
  assert.equal(m.upa.exposure, 'hidden');
  assert.deepEqual(m.upa.toolExposure, { progress: 'direct', finish: 'direct', ask_master: 'direct' });
  // settings.json also carries the tools: Kriya Host's Pi argv (host/harness_piqwen.go) has no --tools.
  assert.deepEqual((f['settings.json'] as any).defaultTools, ['bash']);
  assert.deepEqual((f['models.json'] as any).providers.kriya.models[0].input, ['text']);
  const v = pi.piFiles({ baseUrl: 'http://x/v1', api: 'openai', modelId: 'M', upa: UPA, toolset: shellV, vision: true });
  assert.deepEqual((v['settings.json'] as any).defaultTools, ['bash', 'read']);
  assert.deepEqual((v['models.json'] as any).providers.kriya.models[0].input, ['text', 'image']);
  // Full: as before (both servers direct, no defaultTools), the model's image input still follows its vision.
  const fu = pi.piFiles({ baseUrl: 'http://x/v1', api: 'openai', modelId: 'M', upa: UPA, tools: GORTEX, vision: true });
  assert.deepEqual(Object.keys((fu['mcp.json'] as any).mcpServers), ['upa', 'code-graph']);
  assert.equal((fu['mcp.json'] as any).mcpServers.upa.exposure, 'direct');
  assert.equal((fu['settings.json'] as any).defaultTools, undefined);
  assert.deepEqual((fu['models.json'] as any).providers.kriya.models[0].input, ['text', 'image']);
});

test("NAT-PI1: Pi's contextWindow is the service's probed context (1,048,576 for DeepSeek V4.1), 131072 only when unknown", () => {
  const ctx = (c?: number) => (pi.piFiles({ baseUrl: 'http://x/v1', api: 'openai', modelId: 'deepseek-v4.1', context: c })['models.json'] as any).providers.kriya.models[0].contextWindow;
  assert.equal(ctx(1_048_576), 1_048_576);
  assert.equal(ctx(undefined), 131072);
  assert.equal(ctx(0), 131072);
});

test("Qwen Code on shell: tools.core = run_shell_command (+ read_file with vision); upa only, its essentials included", () => {
  const s: any = qwen.qwenSettings({ upa: UPA, tools: GORTEX, toolset: shellT });
  assert.deepEqual(s.tools, { core: ['run_shell_command'] });
  assert.deepEqual(Object.keys(s.mcpServers), ['upa']);
  assert.deepEqual(s.mcpServers.upa.includeTools, ['progress', 'finish', 'ask_master']);
  assert.deepEqual((qwen.qwenSettings({ upa: UPA, toolset: shellV }) as any).tools, { core: ['run_shell_command', 'read_file'] });
  const f: any = qwen.qwenSettings({ upa: UPA, tools: GORTEX, toolset: full });
  assert.equal(f.tools, undefined, 'full: no allow-list');
  assert.deepEqual(Object.keys(f.mcpServers), ['upa', 'code-graph']);
  assert.equal(f.mcpServers.upa.includeTools, undefined);
});

test('the card line and the worker-rules line', () => {
  assert.equal(ts.toolsShown(ts.resolveToolset('shell', 'claude', true), 'claude'), 'shell only: shell (Bash), image viewer (Read) + Kriya: progress, finish, ask_master');
  assert.match(ts.toolsShown(shellT, 'pi'), /^shell only: shell \(bash\) \+ Kriya: progress, finish, ask_master \(no image viewer/);
  assert.match(ts.toolsShown(full, 'pi'), /^full: Pi's own tools/);
  assert.equal(ts.shellRulesLine(full), '');
  assert.match(ts.shellRulesLine(shellT), /^Toolset: shell only\. You have a shell plus Kriya's progress, finish and ask_master/);
  assert.match(ts.shellRulesLine(shellV), /a shell and one tool that views images/);
  assert.equal(ts.KRIYA_TOOL_HINT, kriyaTool.SHELL_TOOLSET_SNIPPET, 'KRIYA_TOOL_HINT is wired to kriya-tool shell snippet');
  assert.match(ts.shellRulesLine(shellT), /kriya progress .*kriya ask .*kriya finish .*kriya-tool list/);
  assert.doesNotMatch(ts.shellRulesLine(shellT), /code-graph/, 'code-graph line omitted outside indexed repos');
  assert.match(ts.shellRulesLine(shellT, { codeGraph: true }), /code-graph\.search_symbols/, 'code-graph line added in indexed repos');
});

test('Claude Code session argv / env / allow / mcpServers for shell (vision on/off), custom, and full', () => {
  const baseSpec: session.SessionSpec = {
    label: 'worker w1',
    cwd: '/tmp/w1',
    model: 'sonnet',
    effort: 'medium',
    mcpServers: { 'web-browser': { command: 'sh', args: ['/t/wb'] } },
    allowTools: [],
    addDirs: [],
    autoMemory: false,
  };
  const opts = { dir: '/tmp/s1', sessionId: 'sid-1', resume: false, pluginDir: '/tmp/skills' };

  // Full: no --tools, keeps --plugin-dir, no slim env, keeps MCP servers and full allow list.
  const fullArgs = session.claudeArgs(baseSpec, opts);
  assert.ok(!fullArgs.includes('--tools'));
  assert.ok(!fullArgs.includes('--bare'), 'never --bare (drops OAuth)');
  assert.ok(fullArgs.includes('--strict-mcp-config'));
  assert.ok(fullArgs.includes('--plugin-dir'));
  assert.deepEqual(session.claudeToolsetEnv(baseSpec), {});
  assert.ok(session.claudeAllow(baseSpec).includes('mcp__upa__*'));
  assert.ok(Object.keys(session.claudeMcpServers(baseSpec)).includes('web-browser'));

  // Shell + vision: --tools Bash,Read, no --plugin-dir, slim env, essentials allow only, no extra MCP servers.
  const svSpec: session.SessionSpec = { ...baseSpec, toolset: ts.resolveToolset('shell', 'claude', true) };
  const svArgs = session.claudeArgs(svSpec, opts);
  assert.equal(svArgs[svArgs.indexOf('--tools') + 1], 'Bash,Read');
  assert.ok(!svArgs.includes('--bare'));
  assert.ok(svArgs.includes('--strict-mcp-config'));
  assert.ok(!svArgs.includes('--plugin-dir'), 'skills plugin omitted on slim toolset');
  assert.deepEqual(session.claudeToolsetEnv(svSpec), ts.CLAUDE_SLIM_ENV);
  assert.deepEqual(session.claudeAllow(svSpec), ['Bash', 'Read', 'mcp__upa__progress', 'mcp__upa__finish', 'mcp__upa__ask_master']);
  assert.deepEqual(session.claudeMcpServers(svSpec), {});

  // Shell + text-only: --tools Bash (no Read).
  const stSpec: session.SessionSpec = { ...baseSpec, toolset: ts.resolveToolset('shell', 'local', false) };
  const stArgs = session.claudeArgs(stSpec, opts);
  assert.equal(stArgs[stArgs.indexOf('--tools') + 1], 'Bash');
  assert.deepEqual(session.claudeAllow(stSpec), ['Bash', 'mcp__upa__progress', 'mcp__upa__finish', 'mcp__upa__ask_master']);

  // Custom image-only on text-only model: --tools "" (empty allow-list, not omitted).
  const emptySpec: session.SessionSpec = { ...baseSpec, toolset: ts.resolveToolset(['image'], 'claude', false) };
  const emptyArgs = session.claudeArgs(emptySpec, opts);
  assert.ok(emptyArgs.includes('--tools'));
  assert.equal(emptyArgs[emptyArgs.indexOf('--tools') + 1], '');
});
