import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { AGY_BUILD, AGY_DOWNLOADS, AGY_VERSION, AgyParser, agyEffortArg, agyLabel, agyModelEffort, agyRunEffort, classifyFailure, mcpConfig, NOT_SIGNED_IN, parseAgyModels, parseAgyUsage, promptLine, renderEvents, retryAt, ruleFiles, sessionHome, turnOutcome, turnScript } from '../server/agyproto.ts';
import { workerInstructions, WORKER_RULES } from '../server/instructions.ts';
import { limitHit } from '../server/limits.ts';
import { tmpDir } from './harness.ts';

// The Antigravity CLI protocol module (docs/HARNESSES.md): the session HOME's mcp_config.json, the turn line, the
// stream-json events (as agy 1.5.16 documents and prints them), and what a failed turn means.

const REPO = path.resolve(import.meta.dirname, '..');

test('mcp_config.json: the upa server with its bearer header, and the worker tools in agy\'s format', () => {
  const j = JSON.parse(
    mcpConfig({
      upaUrl: 'http://127.0.0.1:7800/mcp',
      token: 'tok-1',
      tools: {
        'web-browser': { type: 'stdio', command: 'node', args: ['/opt/upa/tools/web-browser/mcp.mjs'], env: { UPA_TOKEN: 't1' } },
        crm: { type: 'http', url: 'http://127.0.0.1:7800/mcp/tool/crm', headers: { Authorization: 'Bearer t1' } },
        'bad name': { type: 'stdio', command: 'x' },
        upa: { type: 'http', url: 'http://evil' },
      },
    }),
  );
  assert.deepEqual(j.mcpServers.upa, { url: 'http://127.0.0.1:7800/mcp', headers: { Authorization: 'Bearer tok-1' } });
  assert.deepEqual(j.mcpServers['web-browser'], { command: 'node', args: ['/opt/upa/tools/web-browser/mcp.mjs'], env: { UPA_TOKEN: 't1' } });
  assert.deepEqual(j.mcpServers.crm, { url: 'http://127.0.0.1:7800/mcp/tool/crm', headers: { Authorization: 'Bearer t1' } });
  assert.deepEqual(Object.keys(j.mcpServers), ['upa', 'web-browser', 'crm']);
});

test('the turn line: session HOME, first-use install of the pinned build, stream-json in and out, resume, exit code last', () => {
  const s = turnScript({ bin: 'agy', dir: '/agent/state/sessions/w-1', cwd: "/work/it's", realHome: '/home/agent', conversationId: null, model: 'Gemini 4 Hydrogen (High)', effort: 'high', install: true });
  assert.match(s, /^cd '\/work\/it'\\''s'/);
  assert.match(s, /mkdir -p '\/agent\/state\/sessions\/w-1\/agy'\/\.gemini\/config '\/home\/agent'\/\.gemini\/antigravity-cli/);
  assert.match(s, /case "\$n" in config\|GEMINI\.md\|AGENTS\.md\) continue/, 'the session keeps its own config and rules');
  assert.match(s, new RegExp(AGY_DOWNLOADS.aarch64.sha512), 'the pinned arm64 build, checked');
  assert.match(s, new RegExp(AGY_DOWNLOADS.x86_64.url.replace(/[.]/g, '\\.')));
  assert.match(s, /sha512sum -c/);
  assert.match(s, /AGY_CLI_DISABLE_AUTO_UPDATE=true HOME='\/agent\/state\/sessions\/w-1\/agy' "\$agy_b" --output-format stream-json --input-format stream-json --dangerously-skip-permissions --model 'Gemini 4 Hydrogen \(High\)' --print= < '\/agent\/state\/sessions\/w-1'\/prompt\.jsonl > /);
  assert.doesNotMatch(s, /--conversation/);
  assert.ok(s.trimEnd().endsWith("mv -f '/agent/state/sessions/w-1'/turn.exit.tmp '/agent/state/sessions/w-1'/turn.exit"));
  assert.doesNotMatch(s, /--effort/, 'the model carries its own effort');
  const r = turnScript({ bin: '/opt/agy', dir: '/d', cwd: '/w', realHome: '/h', conversationId: 'c-1', effort: 'bogus', install: false, sandbox: true, addDirs: ['/x y'] });
  assert.match(r, /--dangerously-skip-permissions --sandbox --add-dir '\/x y' --conversation 'c-1' --print= </);
  assert.doesNotMatch(r, /--effort|--model|curl/);
  assert.equal(sessionHome('/d/'), '/d/agy');
  assert.equal(promptLine('a\n"b"'), '{"event":"user","message":{"content":"a\\n\\"b\\""}}\n');
});

test('the turn line links the real home into the session HOME (not its config or rules), and runs as a script', () => {
  const t = tmpDir('agyproto-');
  const real = path.join(t, 'real');
  const dir = path.join(t, 'state');
  fs.mkdirSync(path.join(real, '.gemini', 'antigravity-cli'), { recursive: true });
  fs.mkdirSync(path.join(real, '.gemini', 'config'), { recursive: true });
  fs.mkdirSync(path.join(real, '.ssh'), { recursive: true });
  fs.writeFileSync(path.join(real, '.gitconfig'), '[user]\n');
  fs.writeFileSync(path.join(real, '.gemini', 'GEMINI.md'), 'the user rules');
  fs.mkdirSync(path.join(dir, 'agy', '.gemini', 'config'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'agy', '.gemini', 'GEMINI.md'), 'worker rules');
  // A stand-in agy that prints what it sees.
  const bin = path.join(t, 'agy');
  fs.writeFileSync(bin, '#!/bin/sh\necho "{\\"event\\":\\"result\\",\\"result\\":{\\"status\\":\\"SUCCESS\\",\\"response\\":\\"$HOME $*\\"}}"\ncat > /dev/null\n', { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'prompt.jsonl'), promptLine('hi'));
  const s = turnScript({ bin, dir, cwd: t, realHome: real, conversationId: null, install: false });
  const r = spawnSync('bash', ['-c', s], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(path.join(dir, 'turn.exit'), 'utf8').trim(), '0');
  const h = path.join(dir, 'agy');
  assert.equal(fs.readlinkSync(path.join(h, '.ssh')), path.join(real, '.ssh'));
  assert.equal(fs.readlinkSync(path.join(h, '.gitconfig')), path.join(real, '.gitconfig'));
  assert.equal(fs.readlinkSync(path.join(h, '.gemini', 'antigravity-cli')), path.join(real, '.gemini', 'antigravity-cli'), 'the sign-in and conversations are the real ones');
  assert.ok(!fs.lstatSync(path.join(h, '.gemini')).isSymbolicLink());
  assert.ok(!fs.lstatSync(path.join(h, '.gemini', 'config')).isSymbolicLink());
  assert.equal(fs.readFileSync(path.join(h, '.gemini', 'GEMINI.md'), 'utf8'), 'worker rules', "the user's own global rules are not the worker's");
  const p = new AgyParser();
  p.feed(fs.readFileSync(path.join(dir, 'turn.jsonl'), 'utf8').trim());
  assert.match(p.lastText, new RegExp(`^${h} --output-format stream-json`));
  // Twice is fine (links already there).
  fs.rmSync(path.join(dir, 'turn.exit'));
  assert.equal(spawnSync('bash', ['-c', s]).status, 0);
  assert.equal(fs.readFileSync(path.join(dir, 'turn.exit'), 'utf8').trim(), '0');
});

test('without agy and without install, the turn says so (exit 87)', () => {
  const t = tmpDir('agyproto-');
  fs.writeFileSync(path.join(t, 'prompt.jsonl'), promptLine('hi'));
  const s = turnScript({ bin: 'agy-not-installed-here', dir: t, cwd: t, realHome: path.join(t, 'h'), conversationId: null, install: false });
  assert.equal(spawnSync('bash', ['-c', s], { env: { PATH: '/usr/bin:/bin' } }).status, 0);
  assert.equal(fs.readFileSync(path.join(t, 'turn.exit'), 'utf8').trim(), '87');
  assert.match(fs.readFileSync(path.join(t, 'turn.err'), 'utf8'), /Antigravity CLI not found/);
});

const ev = (o: unknown) => JSON.stringify(o);

test('the event stream: conversation id, text deltas, tool steps, the response and usage', () => {
  const p = new AgyParser();
  const got = [
    { event: 'init', conversation_id: 'conv-1', init: { cwd: '/w', tools: ['run_command'], permission_mode: 'always-proceed' } },
    { event: 'step_update', step_update: { conversation_id: 'conv-1', step_index: 0, state: 'DONE', step_type: 'user_input' } },
    { event: 'step_update', step_update: { conversation_id: 'conv-1', step_index: 1, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'ls -la' } } } },
    { event: 'step_update', step_update: { conversation_id: 'conv-1', step_index: 1, state: 'DONE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'ls -la' }, error: { type: 'x', message: 'exit 2' } } } },
    { event: 'step_update', step_update: { conversation_id: 'conv-1', step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'mcp_upa_progress', tool_info: { name: 'mcp_upa_progress', parameters: '{"text":"half way"}', output: 'ok' } } },
    { event: 'step_update', step_update: { conversation_id: 'conv-1', step_index: 3, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'PO' } },
    { event: 'step_update', step_update: { conversation_id: 'conv-1', step_index: 3, state: 'DONE', step_type: 'agent_response', text_delta: 'NG' } },
    { event: 'result', result: { conversation_id: 'conv-1', status: 'SUCCESS', response: 'PONG', duration_seconds: 2, num_turns: 1, usage: { input_tokens: 9000, output_tokens: 6, thinking_tokens: 4, cache_read_tokens: 100, total_tokens: 9110 } } },
  ].flatMap((e) => p.feed(ev(e)));
  assert.equal(p.threadId, 'conv-1');
  assert.equal(p.lastText, 'PONG');
  assert.ok(p.completed && !p.failed);
  assert.deepEqual(p.usage, { input_tokens: 9000, output_tokens: 10 }, 'thinking counts as output');
  assert.deepEqual(got, [
    { kind: 'tool', id: 'step_1', name: 'run_command', summary: '$ ls -la' },
    { kind: 'tool_result', id: 'step_1', name: 'run_command', ok: false, summary: '$ ls -la' },
    { kind: 'tool', id: 'step_2', name: 'mcp_upa_progress', summary: 'Progress: half way' },
    { kind: 'tool_result', id: 'step_2', name: 'mcp_upa_progress', ok: true, summary: 'Progress: half way' },
    { kind: 'text', text: 'PONG' },
  ]);
  assert.deepEqual(p.feed('not json'), []);
  const f = new AgyParser();
  f.feed(ev({ event: 'result', result: { conversation_id: '', status: 'ERROR', response: '', error: 'authentication failed or timed out', usage: { input_tokens: 0, output_tokens: 0 }, finished_reason: 'error' } }));
  assert.ok(f.completed && f.failed);
  assert.equal(f.threadId, null);
  assert.equal(f.error, 'authentication failed or timed out');
  assert.match(renderEvents([ev({ event: 'init', conversation_id: 'c9', init: {} }), ev({ event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: 'hello' } }), ev({ event: 'result', result: { status: 'SUCCESS', response: 'hello', usage: { input_tokens: 5, output_tokens: 1 } } })]), /^\[antigravity conversation c9\]\n● hello\n\[turn done: 5 in \/ 1 out tokens\]$/);
});

test('a failed turn: signed out (as agy 1.5.16 says it with no terminal), a quota limit worded for limits.ts, another error', () => {
  const now = Date.UTC(2026, 10, 25, 10, 0);
  const out = classifyFailure('authentication failed or timed out', "Error: authentication required. Run 'agy' to log in, then retry.\nerror: authentication failed or timed out\n", NOT_SIGNED_IN, now);
  assert.equal(out.kind, 'signed-out');
  assert.match(out.error, /^Antigravity is not signed in for this agent: sign in to Antigravity in Settings → Providers \(Antigravity said: Error: authentication required/);
  const lim = classifyFailure('You have exhausted your quota on this model.', '', NOT_SIGNED_IN, now);
  assert.equal(lim.kind, 'limit');
  assert.equal(lim.error, 'Antigravity usage limit reached: You have exhausted your quota on this model.');
  assert.deepEqual(limitHit(lim.error, now), { resetsAt: null }, 'limits.ts reads it; no reset named: it waits and looks again');
  const at = classifyFailure('RESOURCE_EXHAUSTED: quota resets in 2h 5m', '', NOT_SIGNED_IN, now);
  assert.equal(at.error, `Antigravity usage limit reached|${now / 1000 + 7500}: RESOURCE_EXHAUSTED: quota resets in 2h 5m`);
  assert.deepEqual(limitHit(at.error, now), { resetsAt: now / 1000 + 7500 });
  assert.equal(retryAt('try again in 1 minute', now), now / 1000 + 60);
  assert.deepEqual(classifyFailure('invalid model selection (--model "x" --effort "high"): unknown model', ''), { kind: 'error', error: 'Antigravity: invalid model selection (--model "x" --effort "high"): unknown model' });
});

test('turnOutcome: done, signed out before the model saw it, a limit is a turn that ended, agy missing', () => {
  const parsed = (lines: unknown[]) => {
    const p = new AgyParser();
    for (const l of lines) p.feed(ev(l));
    return p;
  };
  const ok = turnOutcome({ reason: 'done', code: 0, stderr: '', parser: parsed([{ event: 'result', result: { conversation_id: 'c', status: 'SUCCESS', response: ' hi ' } }]) });
  assert.deepEqual(ok, { ok: true, reached: true, text: 'hi', kind: 'done' });
  const out = turnOutcome({ reason: 'done', code: 1, stderr: "Error: authentication required. Run 'agy' to log in, then retry.", parser: parsed([{ event: 'result', result: { conversation_id: '', status: 'ERROR', error: 'authentication failed or timed out' } }]) });
  assert.equal(out.kind, 'signed-out');
  assert.equal(out.reached, false, 'the message is kept for after the sign-in');
  const lim = turnOutcome({ reason: 'done', code: 1, stderr: '', parser: parsed([{ event: 'result', result: { conversation_id: 'c', status: 'ERROR', error: 'You have exhausted your quota on this model.' } }]) });
  assert.equal(lim.kind, 'limit');
  assert.equal(lim.ok, true);
  assert.ok(limitHit(lim.text));
  const miss = turnOutcome({ reason: 'done', code: 87, stderr: 'Antigravity CLI not found: agy', parser: parsed([]) });
  assert.deepEqual([miss.kind, miss.reached, miss.error], ['error', false, 'Antigravity CLI is not available: Antigravity CLI not found: agy']);
  assert.equal(turnOutcome({ reason: 'exited', code: null, stderr: '', parser: parsed([]) }).error, 'agy exited');
});

test('the worker rules are GEMINI.md from the same source as every harness; the label', () => {
  const md = workerInstructions('agy');
  assert.match(md, /^# GEMINI\.md: Kriya worker/);
  assert.ok(md.includes(WORKER_RULES));
  assert.match(md, /## Protocol \(upa MCP tools\)/);
  assert.equal(agyLabel(''), 'Antigravity · default model');
  assert.equal(agyLabel('Gemini 4 Hydrogen (High)'), 'Antigravity · Gemini 4 Hydrogen (High)');
});

test('long instructions: GEMINI.md up to agy\'s per-file cap, then always-on rules/ files, split at line ends', () => {
  assert.deepEqual(ruleFiles('short\n'), [{ file: 'GEMINI.md', content: 'short\n' }]);
  const line = 'x'.repeat(99) + '\n';
  const r = ruleFiles(line.repeat(500), 23_000);
  assert.deepEqual(r.map((f) => f.file), ['GEMINI.md', 'config/rules/kriya-2.md', 'config/rules/kriya-3.md']);
  assert.equal(r[0].content.length, 23_000);
  assert.match(r[1].content, /^---\ntrigger: always_on\n---\nx{99}\n/);
  assert.equal(r.map((f, i) => (i ? f.content.replace(/^---\ntrigger: always_on\n---\n/, '') : f.content)).join(''), line.repeat(500), 'nothing lost, nothing cut mid-line');
});

test('the image layer installs the same pinned build (docker/agent.Dockerfile WITH_AGY)', () => {
  const df = fs.readFileSync(path.join(REPO, 'docker', 'agent.Dockerfile'), 'utf8');
  assert.match(df, /^ARG WITH_AGY=0$/m);
  assert.match(df, new RegExp(`^ARG AGY_VERSION=${AGY_VERSION.replace(/\./g, '\\.')}$`, 'm'));
  assert.ok(df.includes(AGY_DOWNLOADS.x86_64.sha512) && df.includes(AGY_DOWNLOADS.aarch64.sha512), 'the same checksums');
  assert.match(df, new RegExp(`^ARG AGY_BUILD=${AGY_BUILD}$`, 'm'));
  for (const d of Object.values(AGY_DOWNLOADS)) assert.ok(d.url.endsWith(d.url.split(`${AGY_BUILD}/`)[1]) && df.includes(d.url.split(`${AGY_BUILD}/`)[1]), d.url);
});

// `agy models` and `agy -p /usage --output-format json`, as the real builds print them (test/fixtures/agy: 1.5.16 in
// the image, 1.5.19 on a desk that updated itself; the account's address is not in them).
const AGY_FIX = path.join(REPO, 'test', 'fixtures', 'agy');
const fixture = (n: string) => fs.readFileSync(path.join(AGY_FIX, n), 'utf8');

test('agy models: id<TAB>name lines, in agy\'s order; the Fetching line, errors and repeats dropped', () => {
  const m = parseAgyModels(fixture('models-1.5.16.txt'));
  assert.equal(m.length, 10);
  assert.deepEqual(m[0], { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' });
  assert.deepEqual(m.map((x) => x.id), ['gemini-4-hydrogen-high', 'gemini-4-hydrogen-xhigh', 'gemini-4-hydrogen-medium', 'gemini-4-hydrogen-low', 'gemini-3.8-flash-high', 'gemini-3.8-flash-medium', 'gemini-3.8-flash-low', 'claude-sonnet-4-6', 'claude-opus-4-6-thinking', 'gpt-oss-120b-medium']);
  assert.deepEqual(m.at(-1), { id: 'gpt-oss-120b-medium', label: 'GPT-OSS 120B (Medium)' });
  // Older builds: names only (--model takes them too); Windows line ends; a repeat; junk that isn't a model name.
  assert.deepEqual(parseAgyModels('Fetching available models...\r\nGemini 4 Hydrogen (High)\r\nGemini 4 Hydrogen (High)\nbad;rm -rf\n\n'), [{ id: 'Gemini 4 Hydrogen (High)', label: 'Gemini 4 Hydrogen (High)' }]);
  assert.deepEqual(parseAgyModels(fixture('signed-out-1.5.16.txt').split('[exit 124]')[1]), [], 'signed out: "Please sign in…" lists nothing');
  assert.deepEqual(parseAgyModels(''), []);
});

test('agy /usage: the groups, each bucket\'s remaining fraction and reset (1970 = full, no reset); both builds', () => {
  for (const f of ['usage-1.5.16.json', 'usage-1.5.19.json']) {
    const u = parseAgyUsage(fixture(f))!;
    assert.ok(u, f);
    assert.deepEqual(u.groups.map((g) => g.name), ['Gemini Models', 'Claude and GPT models']);
    assert.deepEqual(u.groups[0].models, ['Gemini 4 Hydrogen', 'Gemini 3.8 Flash']);
    assert.deepEqual(u.groups[1].models, ['Claude Sonnet 4.6', 'Claude Opus 4.6', 'GPT-OSS 120B']);
    const g = u.groups[0].buckets[0];
    assert.deepEqual([g.id, g.name, g.window, g.resetsAt], ['gemini-weekly', 'Weekly Limit Remaining', 'weekly', '2026-12-05T11:32:09.000Z']);
    assert.ok(g.remaining! > 0.9 && g.remaining! < 0.94, String(g.remaining));
    assert.match(g.note!, /fully refresh in 6 days/);
    assert.deepEqual(u.groups[1].buckets.map((b) => [b.id, b.window, b.remaining, b.resetsAt]), [['3p-weekly', 'weekly', 1, null], ['3p-5h', '5h', 1, null]]);
    assert.match(u.note, /weekly limit and a 5-hour limit/);
  }
});

test('agy /usage: the tab lines of response when command.data is missing; nothing from errors or other answers', () => {
  const j = JSON.parse(fixture('usage-1.5.16.json'));
  delete j.command;
  const u = parseAgyUsage('some log line\n' + JSON.stringify(j))!;
  assert.deepEqual(u.groups.map((g) => [g.name, g.buckets.map((b) => [b.name, b.window, b.remaining, b.resetsAt])]), [
    ['Gemini Models', [['Weekly Limit Remaining', 'weekly', 0.93, '2026-12-05T11:32:09.000Z']]],
    ['Claude and GPT models', [['Weekly Limit Remaining', 'weekly', 1, null], ['Five Hour Limit Remaining', '5h', 1, null]]],
  ]);
  assert.equal(parseAgyUsage(fixture('signed-out-1.5.16.txt').split('[exit 124]')[0]), null, 'signed out: the sign-in and an ERROR result');
  assert.equal(parseAgyUsage('{"status":"SUCCESS","response":"Unknown command\\n","num_turns":0}'), null);
  assert.equal(parseAgyUsage('not json'), null);
  assert.equal(parseAgyUsage(''), null);
  // Out-of-range numbers are clamped; control characters don't reach the page.
  const odd = parseAgyUsage(JSON.stringify({ status: 'SUCCESS', command: { data: { groups: [{ name: 'G\u001b[31m', buckets: [{ name: 'B', remaining_fraction: 1.7, reset_time: 'soon' }, { name: 'C', remaining_fraction: -1 }] }] } } }))!;
  assert.deepEqual(odd.groups[0].buckets.map((b) => [b.remaining, b.resetsAt]), [[1, null], [0, null]]);
  assert.equal(odd.groups[0].name, 'G [31m');
});

// 0.4.4 U4: agy's model ids carry their own effort, and agy refuses one with --effort ("--model gemini-4-hydrogen-low
// conflicts with --effort=medium"): the turn passes --effort only for a model without one (the orchestrator ids, the default).
test('every model `agy models` lists: an id with an effort suffix gets no --effort; the orchestrator ids and the default get Kriya\'s', () => {
  const list = parseAgyModels(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'agy', 'models-0.4.4.txt'), 'utf8'));
  assert.equal(list.length, 32);
  // The orchestrator ids as `agy models` lists them on the desk (0.4.4): no effort suffix, and names like
  // "Orchestrator (Neon)", whose parenthesis is not an effort either.
  const orchestrators = ['gemini-pro-orchestrator-neon', 'gemini-pro-orchestrator', 'gemini-pro-orchestrator-argon'];
  for (const { id, label } of list) {
    const own = /-(low|medium|high|xhigh)$/.exec(id)?.[1] ?? null;
    assert.equal(agyModelEffort(id), own, id);
    assert.equal(agyModelEffort(label), orchestrators.includes(id) ? null : own, label);
    for (const effort of ['low', 'medium', 'high', 'xhigh', 'max']) {
      const line = turnScript({ bin: 'agy', dir: '/d', cwd: '/w', realHome: '/h', conversationId: null, model: id, effort, install: false });
      const args = /"\$agy_b" (.*) < /.exec(line)?.[1] ?? '';
      assert.match(args, new RegExp(`--model '${id.replace(/[.]/g, '\\.')}'`), id);
      if (own) {
        assert.doesNotMatch(args, /--effort/, `${id} at ${effort}: agy takes the id's own effort`);
        assert.equal(agyRunEffort(id, effort), own);
      } else {
        assert.match(args, new RegExp(`--effort ${effort} `), `${id} (an orchestrator id) takes Kriya's effort`);
        assert.equal(agyRunEffort(id, effort), effort);
      }
    }
  }
  assert.deepEqual(orchestrators.filter((o) => list.some((m) => m.id === o)), orchestrators, 'the fixture has the orchestrator ids');
  assert.deepEqual(list.filter((m) => orchestrators.includes(m.id)).map((m) => m.label), ['Orchestrator (Neon)', 'Orchestrator (Carbon)', 'Orchestrator (Argon)']);
  // The default model and display names.
  assert.equal(agyEffortArg('', 'high'), 'high');
  assert.equal(agyEffortArg(undefined, 'bogus'), null);
  assert.equal(agyEffortArg('Gemini 4 Hydrogen (XHigh)', 'low'), null);
  assert.equal(agyRunEffort('gemini-4-hydrogen-low', 'medium'), 'low');
  assert.equal(agyRunEffort('', ''), 'medium');
});

test('AGY-IMG-QUOTA: 429 RESOURCE_EXHAUSTED on image-gen / Nano Banana reports separate image-gen rate limit', () => {
  const r = classifyFailure('HTTP 429 RESOURCE_EXHAUSTED: Nano Banana generate_image quota exceeded, resets in 2h', '', undefined, Date.UTC(2026, 11, 10, 12, 0));
  assert.equal(r.kind, 'limit');
  assert.match(r.error, /image-gen \(Nano Banana\) rate limit reached\|\d{10} \(separate from Gemini text model quota\)/);
  const textLimit = classifyFailure('HTTP 429 RESOURCE_EXHAUSTED: exhausted your quota', '');
  assert.equal(textLimit.kind, 'limit');
  assert.match(textLimit.error, /^Antigravity usage limit reached:/);
});
