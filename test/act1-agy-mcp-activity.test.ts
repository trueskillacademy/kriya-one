import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { AgyParser, renderEvents } from '../server/agyproto.ts';
import * as delegateGuard from '../server/delegateguard.ts';

// ACT1 (0.5.0 RC3): Antigravity runs every MCP tool through its own `call_mcp_tool`, with the real tool in
// tool_info.parameters.{ServerName, ToolName}. The chat's activity (master.ts runTurn → meta.steps), the "stay free"
// guard and the e2e walkthrough read the parser's event name, so it must be the real tool, named as Claude Code and
// Codex name it (mcp__<server>__<tool>), with the console's words as the summary, never "call_mcp_tool".

const FX = path.join(import.meta.dirname, 'fixtures');
const lines = (f: string) => fs.readFileSync(path.join(FX, f), 'utf8').split('\n').filter((l) => l.trim());
const ev = (o: unknown) => JSON.stringify(o);
const feedAll = (src: string[]) => {
  const p = new AgyParser();
  return src.flatMap((l) => p.feed(l));
};

test('recorded agy stream: upa progress/finish through call_mcp_tool are named mcp__upa__progress / mcp__upa__finish', () => {
  const got = feedAll(lines('engines/agy-timeline-sample.jsonl')).filter((e) => e.kind === 'tool' || e.kind === 'tool_result');
  assert.ok(got.length > 0);
  for (const e of got) assert.notEqual(e.name, 'call_mcp_tool', `no event is named call_mcp_tool: ${JSON.stringify(e)}`);
  const names = got.filter((e) => e.kind === 'tool').map((e) => e.name);
  assert.ok(names.includes('mcp__upa__progress'), names.join(','));
  assert.ok(names.includes('mcp__upa__finish'), names.join(','));
  const prog = got.find((e) => e.kind === 'tool' && e.name === 'mcp__upa__progress')!;
  assert.match((prog as { summary: string }).summary, /^Progress: Created data\/numbers\.txt/);
  const fin = got.find((e) => e.kind === 'tool' && e.name === 'mcp__upa__finish')!;
  assert.equal((fin as { summary: string }).summary, 'Finish: done');
});

test('recorded agy stream: a failed web-devtools call is mcp__web-devtools__new_page, and its ERROR step is a failed result', () => {
  const got = feedAll(lines('engines/agy-failures.jsonl')).filter((e) => e.kind !== 'text' && e.name.includes('new_page'));
  assert.deepEqual(
    got.map((e) => [e.kind, e.kind !== 'text' ? e.name : '', e.kind === 'tool_result' ? e.ok : null]),
    [
      ['tool', 'mcp__web-devtools__new_page', null],
      ['tool_result', 'mcp__web-devtools__new_page', false],
    ],
  );
  assert.match((got[0] as { summary: string }).summary, /^web-devtools\.new_page · .*127\.0\.0\.1:8765/);
});

test('the browser walkthrough turn as agy 1.5.28 streams it: browser_open and browser_act by their real names', () => {
  const step = (i: number, state: string, tool: string, args: unknown, extra: object = {}) =>
    ev({ event: 'step_update', step_update: { conversation_id: 'c1', step_index: i, state, step_type: 'tool', tool_name: 'call_mcp_tool', tool_info: { name: 'call_mcp_tool', parameters: { Arguments: args, ServerName: 'web-browser', ToolName: tool }, ...extra } } });
  const src = [
    ev({ event: 'init', conversation_id: 'c1', init: { cwd: '/w', tools: ['call_mcp_tool'] } }),
    step(4, 'ACTIVE', 'browser_open', { url: 'https://example.com' }),
    step(4, 'DONE', 'browser_open', { url: 'https://example.com' }, { output: 'opened → https://example.com/ — "Example Domain"' }),
    step(5, 'ACTIVE', 'browser_act', '{"action":"click","ref":1}'),
    step(5, 'DONE', 'browser_act', '{"action":"click","ref":1}', { output: 'clicked link "Learn more"' }),
    ev({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS', response: 'Page title: Example Domains', usage: { input_tokens: 1, output_tokens: 1 } } }),
  ];
  const got = feedAll(src);
  assert.deepEqual(
    got.filter((e) => e.kind === 'tool').map((e) => e.name),
    ['mcp__web-browser__browser_open', 'mcp__web-browser__browser_act'],
  );
  const open = got.find((e) => e.kind === 'tool')! as { summary: string };
  assert.match(open.summary, /^web-browser\.browser_open · .*example\.com/);
  assert.ok(got.filter((e) => e.kind === 'tool_result').every((e) => e.kind === 'tool_result' && e.ok));
  // The Terminal view's line names the tool too.
  assert.match(renderEvents(src), /⎿ web-browser\.browser_open/);
  assert.doesNotMatch(renderEvents(src), /call_mcp_tool/);
});

test('the "stay free" guard sees an agy master spawn a worker (call_mcp_tool → mcp__upa__spawn_worker)', () => {
  const p = new AgyParser();
  delegateGuard.turnStart();
  const call = (i: number, tool: string) => ev({ event: 'step_update', step_update: { step_index: i, state: 'ACTIVE', step_type: 'tool', tool_name: 'call_mcp_tool', tool_info: { name: 'call_mcp_tool', parameters: { Arguments: { brief: 'x' }, ServerName: 'upa', ToolName: tool } } } });
  for (const e of [...p.feed(call(1, 'spawn_worker'))]) if (e.kind === 'tool') delegateGuard.toolEvent(e.name, 3);
  assert.equal(delegateGuard.turnState().spawned, true);
});
