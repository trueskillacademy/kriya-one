import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import * as pi from '../server/piproto.ts';
import * as qwen from '../server/qwenproto.ts';

// EN1: the Pi and Qwen Code harnesses' own protocol (server/piproto.ts, server/qwenproto.ts): their config files (the
// endpoint, the key only as an env reference, upa and gortex's code-graph as MCP servers declared to the model), the
// argv of one headless turn, and their JSON events read from real runs on Inkling-2-Mini (pi 1.8.0, qwen 0.29.4).

const fx = (n: string) => fs.readFileSync(path.join(import.meta.dirname, 'fixtures', n), 'utf8').split('\n').filter(Boolean);
const feed = <P extends { feed(l: string): unknown[] }>(p: P, lines: string[]) => lines.flatMap((l) => p.feed(l) as any[]);
const GORTEX = { 'code-graph': { command: 'sh', args: ['/tools/code-graph/run.sh'], env: { UPA_TOKEN: '{env:UPA_TOKEN}' } } };

test("Pi's agent dir: provider kriya on the endpoint, $KRIYA_ENGINE_KEY, upa + code-graph direct, temperature", () => {
  const f = pi.piFiles({ baseUrl: 'http://192.0.2.20:8888/v1/', api: 'openai', modelId: 'Inkling-2-Mini', modelName: 'Inkling 2 Mini', context: 65536, temperature: 0.3, upa: { url: 'http://one:8080/mcp', tokenEnv: 'UPA_TOKEN' }, tools: GORTEX });
  const p = (f['models.json'] as any).providers.kriya;
  assert.equal(p.baseUrl, 'http://192.0.2.20:8888/v1');
  assert.equal(p.api, 'openai-completions');
  assert.equal(p.apiKey, '$KRIYA_ENGINE_KEY');
  assert.equal(p.models[0].id, 'Inkling-2-Mini');
  assert.equal(p.models[0].contextWindow, 65536);
  assert.deepEqual(p.models[0].samplingParams, { temperature: 0.3 });
  const m = (f['mcp.json'] as any).mcpServers;
  assert.deepEqual(m.upa, { url: 'http://one:8080/mcp', headers: { Authorization: 'Bearer ${UPA_TOKEN}' }, exposure: 'direct' });
  assert.deepEqual(m['code-graph'], { command: 'sh', args: ['/tools/code-graph/run.sh'], env: { UPA_TOKEN: '${UPA_TOKEN}' }, exposure: 'direct' });
  assert.equal((pi.piFiles({ baseUrl: 'http://x', api: 'anthropic', modelId: 'm' })['models.json'] as any).providers.kriya.api, 'anthropic-messages');
  assert.ok(!JSON.stringify(f).includes('sk-'));
});

test("Pi's argv: json mode, its own agent dir, no project trust, the session to continue, thinking, rules", () => {
  assert.deepEqual(pi.runArgs({ agentDir: '/s/pi', modelId: 'M', sessionId: 'abc', reasoning: 'high', rules: '/s/pi/AGENTS.md' }), ['--agent-dir', '/s/pi', '--mode', 'json', '--model', 'kriya/M', '-na', '--session-id', 'abc', '--thinking', 'high', '--append-system-prompt', '/s/pi/AGENTS.md']);
  assert.deepEqual(pi.runArgs({ agentDir: '/s/pi', modelId: 'M', reasoning: 'bogus' }), ['--agent-dir', '/s/pi', '--mode', 'json', '--model', 'kriya/M', '-na']);
  const s = pi.turnScript({ bin: 'pi', dir: '/s', cwd: '/w', args: ['--mode', 'json'] });
  assert.match(s, /'pi' '--mode' 'json' < '\/s'\/prompt\.txt > '\/s'\/turn\.jsonl/);
  assert.match(s, /echo 89 >/);
});

test("Pi's events (a real run: bash, write, bash): session id, texts, tools, tokens, done", () => {
  const p = new pi.PiParser();
  const ev = feed(p, fx('pi-run.jsonl'));
  assert.ok(p.threadId);
  assert.ok(p.completed && !p.failed);
  assert.deepEqual(ev.filter((e) => e.kind === 'tool').map((e) => e.name), ['Bash', 'Write', 'Bash']);
  assert.ok(ev.filter((e) => e.kind === 'tool_result').every((e) => e.ok));
  assert.ok(p.usage!.input_tokens > 1000 && p.usage!.output_tokens > 0);
  assert.ok(p.lastText.length > 0);
  const o = pi.turnOutcome({ reason: 'done', parser: p, code: 0, stderr: '' });
  assert.equal(o.ok, true);
  assert.match(pi.renderEvents(fx('pi-run.jsonl')), /\[turn done: \d+ in \/ \d+ out tokens\]/);
});

test("Pi's MCP calls (a real run on a stdio server, direct exposure) are counted by server", () => {
  const p = new pi.PiParser();
  const ev = feed(p, fx('pi-mcp-run.jsonl'));
  assert.deepEqual(p.mcpCalls, { echo: 1 });
  assert.ok(ev.some((e) => e.kind === 'tool' && e.name === 'mcp__echo__secret_word' && e.summary === 'echo.secret_word'));
  assert.match(p.lastText, /banana/);
  assert.equal(pi.mcpServerOf('mcp__code_graph__search_symbols'), 'code-graph');
  assert.deepEqual(pi.toolOf('mcp__upa__finish', { status: 'done' }), { name: 'mcp__upa__finish', summary: 'Finish: done' });
});

test('Pi exits 0 when the endpoint is down: the parser reads the failure', () => {
  const p = new pi.PiParser();
  feed(p, fx('pi-error-run.jsonl'));
  assert.equal(p.failed, true);
  assert.match(p.error!, /Connection error/);
  const o = pi.turnOutcome({ reason: 'done', parser: p, code: 0, stderr: '' });
  assert.equal(o.ok, false);
  assert.match(o.error!, /^Pi: Connection error/);
  assert.equal(pi.turnOutcome({ reason: 'done', parser: new pi.PiParser(), code: pi.EXIT_NO_PI, stderr: 'Pi is not installed here' }).reached, false);
});

test("Qwen Code's settings: upa + code-graph trusted and always loaded, no key, no statistics; argv", () => {
  const s: any = qwen.qwenSettings({ upa: { url: 'http://m:1/hw/mcp', tokenEnv: 'HW_TOKEN' }, tools: GORTEX, temperature: 0.2 });
  // Streamable HTTP is `httpUrl` in Qwen Code (a Gemini CLI fork): `url` would mean SSE, and upa wouldn't connect.
  assert.deepEqual(s.mcpServers.upa, { httpUrl: 'http://m:1/hw/mcp', headers: { Authorization: 'Bearer ${HW_TOKEN}' }, trust: true, alwaysLoadTools: true });
  assert.equal(s.mcpServers['code-graph'].command, 'sh');
  assert.equal(s.mcpServers['code-graph'].alwaysLoadTools, true);
  assert.equal(s.usageStatistics.enabled, false);
  assert.equal(s.model.generationConfig.samplingParams.temperature, 0.2);
  assert.deepEqual(qwen.runArgs({ baseUrl: 'http://e/v1/', modelId: 'M', sessionId: 's-1' }), ['--auth-type', 'openai', '--openai-base-url', 'http://e/v1', '-m', 'M', '-o', 'stream-json', '--approval-mode', 'yolo', '--resume', 's-1']);
  assert.deepEqual(qwen.runArgs({ baseUrl: 'http://e', api: 'anthropic', modelId: 'M' }).slice(0, 2), ['--auth-type', 'anthropic']);
  assert.deepEqual(qwen.keyEnv({ baseUrl: 'http://e/v1', key: 'k' }), { OPENAI_API_KEY: 'k' });
  const sc = qwen.turnScript({ bin: 'qwen', dir: '/s', cwd: '/w', args: ['-o', 'stream-json'] });
  assert.match(sc, /OPENAI_API_KEY="\$\{KRIYA_ENGINE_KEY:-none\}" 'qwen' '-o' 'stream-json' < '\/s'\/prompt\.txt/);
});

test("Qwen Code's events (a real run: write_file, run_shell_command): session, tools, result, tokens", () => {
  const p = new qwen.QwenParser();
  const ev = feed(p, fx('qwen-run.jsonl'));
  assert.ok(p.threadId);
  assert.ok(p.completed && !p.failed);
  assert.deepEqual(ev.filter((e) => e.kind === 'tool').map((e) => e.name), ['Write', 'Bash']);
  assert.ok(ev.filter((e) => e.kind === 'tool_result').every((e) => e.ok));
  assert.match(p.lastText, /hi/);
  assert.ok(p.usage!.input_tokens > 1000);
  assert.equal(qwen.turnOutcome({ reason: 'done', parser: p, code: 0, stderr: '' }).ok, true);
});

test("Qwen Code's MCP calls: declared (alwaysLoadTools) and deferred (tool_search → tool_call), by server", () => {
  const p = new qwen.QwenParser();
  feed(p, fx('qwen-mcp-run.jsonl'));
  assert.deepEqual(p.mcpCalls, { echo: 1 });
  assert.deepEqual(p.mcpDown, []);
  const d = new qwen.QwenParser();
  const ev = feed(d, fx('qwen-mcp-deferred-run.jsonl'));
  assert.deepEqual(d.mcpCalls, { echo: 1 });
  assert.ok(ev.some((e) => e.kind === 'tool' && e.name === 'ToolSearch'));
});

test('Qwen Code on a down endpoint: exit 1 and the API error', () => {
  const p = new qwen.QwenParser();
  feed(p, fx('qwen-error-run.jsonl'));
  assert.equal(p.failed, true);
  const o = qwen.turnOutcome({ reason: 'done', parser: p, code: 1, stderr: 'Warning: Node.js 24 …' });
  assert.equal(o.ok, false);
  assert.match(o.error!, /^Qwen Code: \[API Error: Connection error/);
});

test("Qwen Code's download: --omit=optional, then its optional native packages removed (npm 11 keeps them on -g)", async () => {
  const { SPECS } = await import('../server/engineinstall.ts');
  const sc = SPECS.qwen.script();
  assert.match(sc, /npm install -g --omit=optional .*'@qwen-code\/qwen-code@0\.29\.4'/);
  assert.match(sc, /\ncd '[^']*\/lib\/node_modules\/@qwen-code\/qwen-code\/node_modules' 2>\/dev\/null && rm -rf @oven @img sharp @teddyzhu @lydell @qwen-code\/audio-capture; true$/);
});

test('a Qwen Code turn ends soon after its result line, though Qwen Code lingers (its HTTP MCP client closing)', async () => {
  const { execFileSync } = await import('node:child_process');
  const os = await import('node:os');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'qwen-linger-'));
  const run = (body: string) => {
    const bin = path.join(d, 'qwen');
    fs.writeFileSync(bin, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(d, 'prompt.txt'), 'hi');
    fs.rmSync(path.join(d, 'turn.exit'), { force: true });
    const t0 = Date.now();
    execFileSync('bash', ['-c', qwen.turnScript({ bin, dir: d, cwd: d, args: ['-o', 'stream-json'] })], { env: { ...process.env, KRIYA_QWEN_LINGER_S: '1' } });
    return { ms: Date.now() - t0, exit: fs.readFileSync(path.join(d, 'turn.exit'), 'utf8').trim(), out: fs.readFileSync(path.join(d, 'turn.jsonl'), 'utf8') };
  };
  const r = run(`echo '{"type":"system","subtype":"init"}'\necho '{"type":"result","subtype":"success","is_error":false}'\nexec sleep 60`);
  assert.ok(r.ms < 15_000, `took ${r.ms} ms`);
  assert.equal(r.exit, '0');
  assert.match(r.out, /"type":"result"/);
  // No result: its own exit code, at once.
  const bad = run(`echo '{"type":"system","subtype":"init"}'\nexit 1`);
  assert.equal(bad.exit, '1');
  assert.ok(bad.ms < 5_000);
  fs.rmSync(d, { recursive: true, force: true });
});
