import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyFailure, CodexParser, configToml, NOT_SIGNED_IN, retryAt, turnScript } from '../server/codexproto.ts';
import { limitHit } from '../server/limits.ts';
import { workerInstructions, WORKER_RULES } from '../server/instructions.ts';

// The Codex protocol module (docs/HARNESSES.md): config.toml, the turn line, the JSONL events (as codex-cli 0.166.0
// prints them), and what a failed turn means.

test('config.toml: model, effort, sandbox, the upa server with its token from the env, and tools', () => {
  const t = configToml({
    model: 'gpt-5.5',
    effort: 'max',
    sandbox: 'danger-full-access',
    upaUrl: 'http://127.0.0.1:7800/mcp',
    tokenEnv: 'UPA_TOKEN',
    tools: {
      'web-browser': { type: 'stdio', command: 'node', args: ['/opt/upa/tools/web-browser/mcp.mjs'], env: { UPA_TOKEN: 't1', 'A"B': 'x\ny' } },
      crm: { type: 'http', url: 'http://127.0.0.1:7800/mcp/tool/crm', headers: { Authorization: 'Bearer t1' } },
      'bad name': { type: 'stdio', command: 'x' },
    },
  });
  assert.match(t, /^model = "gpt-5\.5"$/m);
  assert.match(t, /^model_reasoning_effort = "xhigh"$/m);
  assert.match(t, /^approval_policy = "never"$/m);
  assert.match(t, /^sandbox_mode = "danger-full-access"$/m);
  assert.match(t, /\[mcp_servers\.upa\]\nurl = "http:\/\/127\.0\.0\.1:7800\/mcp"\nbearer_token_env_var = "UPA_TOKEN"/);
  assert.match(t, /\[mcp_servers\.web-browser\]\ncommand = "node"\nargs = \["\/opt\/upa\/tools\/web-browser\/mcp\.mjs"\]\nenv = \{ "UPA_TOKEN" = "t1", "A\\"B" = "x\\ny" \}/);
  assert.match(t, /\[mcp_servers\.crm\]\nurl = ".*"\nhttp_headers = \{ "Authorization" = "Bearer t1" \}/);
  assert.doesNotMatch(t, /bad name/);
  assert.doesNotMatch(t, /sandbox_workspace_write/);
  const host = configToml({ sandbox: 'workspace-write', writableRoots: ['/home/u/extra'], upaUrl: 'http://x/hw/mcp', tokenEnv: 'HW_TOKEN' });
  assert.doesNotMatch(host, /^model =/m, 'no model: Codex picks its default');
  assert.match(host, /\[sandbox_workspace_write\]\nwritable_roots = \["\/home\/u\/extra"\]\nnetwork_access = true/);
  // The upa tools run without asking (workspace-write would want an approval for each call, and the policy is never).
  assert.match(host, /\[mcp_servers\.upa\]\n.*\n.*\ndefault_tools_approval_mode = "approve"\n/);
});

test('the turn line: sign-in check, link, first-use install, exec or exec resume on the prompt file, exit code last', () => {
  const s = turnScript({ bin: 'codex', dir: '/agent/state/sessions/w-1', cwd: "/work/it's", authDir: '/home/agent/.codex', threadId: null, install: true });
  assert.match(s, /^cd '\/work\/it'\\''s'/);
  assert.match(s, /if \[ ! -s '\/home\/agent\/\.codex\/auth\.json' \]; then .* echo 86 /);
  assert.match(s, /ln -sfn '\/home\/agent\/\.codex\/auth\.json' "\$CODEX_HOME\/auth\.json"/);
  assert.match(s, /npm install -g --no-audit --no-fund @openai\/codex@0\.166\.0/);
  assert.match(s, /'codex' exec --json --skip-git-repo-check - < '\/agent\/state\/sessions\/w-1'\/prompt\.txt > /);
  assert.ok(s.trimEnd().endsWith("mv -f '/agent/state/sessions/w-1'/turn.exit.tmp '/agent/state/sessions/w-1'/turn.exit"));
  const r = turnScript({ bin: '/opt/codex', dir: '/d', cwd: '/w', authDir: '/a', threadId: 'th-1', install: false });
  assert.match(r, /exec --json --skip-git-repo-check resume 'th-1' - </);
  assert.doesNotMatch(r, /npm install/);
});

test('the event stream: thread, tool calls, the last message, usage; a failed turn', () => {
  const p = new CodexParser();
  const lines = [
    { type: 'thread.started', thread_id: '01a1-th' },
    { type: 'turn.started' },
    { type: 'item.started', item: { id: 'item_0', type: 'command_execution', command: 'ls -la', status: 'in_progress' } },
    { type: 'item.completed', item: { id: 'item_0', type: 'command_execution', command: 'ls -la', exit_code: 2, status: 'failed' } },
    { type: 'item.started', item: { id: 'item_1', type: 'mcp_tool_call', server: 'upa', tool: 'progress', arguments: { text: 'half way' }, status: 'in_progress' } },
    { type: 'item.completed', item: { id: 'item_2', type: 'agent_message', text: 'PONG' } },
    { type: 'turn.completed', usage: { input_tokens: 14163, cached_input_tokens: 11264, output_tokens: 6 } },
  ].map((e) => JSON.stringify(e));
  const events = lines.flatMap((l) => p.feed(l));
  assert.deepEqual(events, [
    { kind: 'tool', id: 'item_0', name: 'Bash', summary: '$ ls -la' },
    { kind: 'tool_result', id: 'item_0', name: 'Bash', ok: false, summary: '$ ls -la' },
    { kind: 'tool', id: 'item_1', name: 'mcp__upa__progress', summary: 'Progress: half way' },
    { kind: 'text', text: 'PONG' },
  ]);
  assert.equal(p.threadId, '01a1-th');
  assert.equal(p.lastText, 'PONG');
  assert.deepEqual(p.usage, { input_tokens: 14163, output_tokens: 6 });
  assert.ok(p.completed && !p.failed);
  assert.deepEqual(p.feed('not json'), []);
  const f = new CodexParser();
  f.feed(JSON.stringify({ type: 'turn.failed', error: { message: 'boom' } }));
  assert.ok(f.failed);
  assert.equal(f.error, 'boom');
});

test('failures: a usage limit limits.ts reads (with the wait Codex names), a sign-in problem, anything else', () => {
  const now = Date.UTC(2026, 9, 30, 10, 0, 0);
  const l = classifyFailure("You've hit your usage limit. Upgrade to Pro, or try again in 2 hours 5 minutes.", '', NOT_SIGNED_IN, now);
  assert.equal(l.kind, 'limit');
  assert.deepEqual(limitHit(l.error, now), { resetsAt: now / 1000 + 2 * 3600 + 300 });
  assert.equal(retryAt('try again in 3 days', now), now / 1000 + 72 * 3600);
  assert.equal(retryAt('try again later', now), null);
  const noTime = classifyFailure('stream error: 429 Too Many Requests', '', NOT_SIGNED_IN, now);
  assert.equal(noTime.kind, 'limit');
  assert.deepEqual(limitHit(noTime.error, now), { resetsAt: null });
  const a = classifyFailure('', 'ERROR: unexpected status 401 Unauthorized: token expired\n');
  assert.equal(a.kind, 'signed-out');
  assert.match(a.error, /^Codex is not signed in for this agent: sign in to Codex in Settings → Providers \(Codex said: ERROR: unexpected status 401/);
  assert.deepEqual(classifyFailure('model not found: gpt-9', ''), { kind: 'error', error: 'Codex: model not found: gpt-9' });
  assert.deepEqual(classifyFailure('', ''), { kind: 'error', error: 'Codex: Codex exited without an answer' });
});

test('one source for the instructions: Claude keeps its system prompt, Codex gets it as AGENTS.md with the protocol', () => {
  assert.equal(workerInstructions('claude'), WORKER_RULES);
  assert.equal(
    WORKER_RULES,
    'You are a worker agent of the Unified Personal Assistant. Nobody watches this terminal, so never wait for a human. Report with the upa MCP tools: progress for milestones, ask_master when blocked on a decision, and finish exactly once at the end.',
  );
  const md = workerInstructions('codex');
  assert.ok(md.startsWith('# AGENTS.md: Kriya worker\n\n' + WORKER_RULES));
  assert.match(md, /## Protocol \(upa MCP tools\)\n- `progress\(text\)`/);
});
