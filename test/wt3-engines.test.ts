import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// WT3: "How it was done" and the Transcript for every engine, not only Claude Code. Each engine's own event stream
// (Antigravity's stream-json, `codex exec --json`, OpenCode's, Pi's and Qwen Code's JSON events: the turn.jsonl Kriya
// follows) becomes the same rows as a Claude Code session: the same kinds, grouping, counts, denied and failed, times.
// Kriya keeps every turn's events with the time it saw each line (steps.jsonl, enginesteps.ts turnRecorder), so later
// turns don't replace earlier ones; a worker from before that has its last turn (turn.jsonl) read the same way.
// Fixtures: real sessions (test/fixtures/engines/README.md).

const { claudeLines, rawTurn, readSteps, turnRecorder, engineSession } = await import('../server/enginesteps.ts');
const tl = await import('../server/workertimeline.ts');
const { parse, countsOf, redactor } = await import('../server/workertranscript.ts');

const FX = path.join(import.meta.dirname, 'fixtures');
const lines = (f: string) => fs.readFileSync(path.join(FX, f), 'utf8').split('\n').filter((l) => l.trim());
const redact = redactor([]);
const rows = (t: { steps: import('../server/workertimeline.ts').Step[] }) => t.steps.filter((s) => s.kind !== 'milestone');
const timeline = (harness: string, turns: ReturnType<typeof rawTurn>[], folder = '/work') => tl.summarize(claudeLines(harness as any, turns), { folder, redact });
const text = (t: ReturnType<typeof tl.summarize>, first?: string) =>
  tl.timelineText({ ...t, first: t.first ?? first ?? null, title: 'w', task: 't', engine: 'e', status: 'done', result: null, durationS: null, costUsd: null });

// The professional worker "agy-timeline-sample" was sent its brief at 14:48:58 IST.
const AGY_START = Date.parse('2026-12-07T09:18:58Z');

test('Antigravity (the real agy-timeline-sample): read 2 · written 2 · commands 1, with times and a start', () => {
  const t = timeline('agy', [rawTurn(lines('engines/agy-timeline-sample.jsonl'), AGY_START)], '/agent/master/workspaces/agy-timeline-sample');
  assert.equal(t.counts.filesRead, 2);
  assert.equal(t.counts.filesWritten, 2);
  assert.equal(t.counts.commands, 1);
  assert.equal(t.counts.failed, 0);
  assert.equal(t.counts.denied, 0);
  assert.ok(t.counts.toolCalls >= 9, `${t.counts.toolCalls} tool calls`);
  assert.equal(t.first, new Date(AGY_START).toISOString());
  const labels = rows(t).map((s) => s.label);
  assert.ok(labels.includes('Updated its to-do list'), labels.join('\n'));
  assert.ok(labels.some((l) => /^Read 2 files: progress\.json, finish\.json$/.test(l)), labels.join('\n'));
  assert.ok(labels.includes('Wrote 2 files: numbers.txt, stats.py'), labels.join('\n'));
  assert.ok(labels.some((l) => /^Ran stats\.py/.test(l)), labels.join('\n'));
  assert.ok(labels.includes('Reported: done'), labels.join('\n'));
  // The progress note is a phase.
  assert.deepEqual(t.phases, ['Created data/numbers.txt and stats.py; running stats.py and verifying result.txt.']);
  // Times: Antigravity's own (Created At, in IST: 14:49:15+05:30 = 09:19:15Z) and its step durations.
  const run = t.steps.find((s) => /^Ran stats\.py/.test(s.label))!;
  assert.equal(run.ts, '2026-12-07T09:19:15.000Z');
  assert.ok(t.steps.every((s, i) => !i || !s.ts || !t.steps[i - 1]!.ts || s.ts >= t.steps[i - 1]!.ts!), 'in time order');
  const txt = text(t);
  assert.match(txt, /started 2026-12-07 09:18:58 UTC/);
  assert.match(txt, /Files read 2 · written 2 · commands 1/);
  assert.match(txt, /\+00:17 {2}Ran stats\.py/);
  // Its tokens.
  assert.deepEqual(t.tokens, { input: 20598, output: 2730 });
});

test('Antigravity: failed and denied steps with their reasons; a failed edit tried again is one row', () => {
  const t = timeline('agy', [rawTurn(lines('engines/agy-failures.jsonl'), Date.parse('2026-12-07T06:09:00Z'))]);
  const r = rows(t);
  const failed = r.filter((s) => s.status === 'failed');
  const denied = r.filter((s) => s.status === 'denied');
  assert.equal(denied.length, 1, r.map((s) => `${s.status} ${s.label}`).join('\n'));
  assert.match(denied[0]!.label, /Deleted hosts\.kriya-test/);
  assert.match(denied[0]!.reason!, /Permission denied/);
  assert.ok(failed.some((s) => /test browser/.test(s.label) && /ERR_CONNECTION_REFUSED/.test(s.reason!)), failed.map((s) => `${s.label}: ${s.reason}`).join('\n'));
  assert.ok(failed.some((s) => /Started a web server on port 8765/.test(s.label)), failed.map((s) => s.label).join('\n'));
  const edit = r.find((s) => /^Edited index\.html/.test(s.label))!;
  assert.equal(edit.status, 'ok');
  assert.match(edit.retried!.reason, /target content not found/);
  assert.equal(t.counts.denied, 1);
  assert.equal(t.counts.failed, 3);
});

test('Antigravity: plan updates one after another are one row, "Updated its to-do list (3×)"', () => {
  const step = (i: number, extra: object) => JSON.stringify({ event: 'step_update', step_update: { step_index: i, state: 'DONE', step_type: 'tool', tool_name: extra && (extra as any).name, tool_info: extra, duration_seconds: 1 } });
  const plan = (i: number) => step(i, { name: 'update_steps', parameters: { steps: [{ status: 'in_progress', title: `Step ${i}` }] } });
  const ls = [plan(1), plan(2), plan(3), step(4, { name: 'read_file', parameters: { Path: '/work/a.txt' }, output: 'a' }), plan(5)];
  const r = rows(timeline('agy', [rawTurn(ls, Date.parse('2026-12-07T09:00:00Z'))]));
  assert.deepEqual(r.map((s) => s.label), ['Updated its to-do list (3×)', 'Read a.txt', 'Updated its to-do list']);
});

test('Antigravity transcript: prompts, tool calls, results, errors and denials', () => {
  const e = parse(claudeLines('agy', [rawTurn(lines('engines/agy-failures.jsonl'), Date.parse('2026-12-07T06:09:00Z'))]));
  const c = countsOf(e);
  assert.ok(c.tools >= 11, JSON.stringify(c));
  assert.equal(c.denied, 1);
  assert.equal(c.errors, 3);
  assert.ok(e.find((x) => x.kind === 'tool' && x.name === 'Bash' && /python3 -m http\.server 8765/.test(x.text)));
  assert.ok(e.every((x) => x.ts), 'every entry has a time');
  const s = parse(claudeLines('agy', [rawTurn(lines('engines/agy-timeline-sample.jsonl'), AGY_START)]));
  assert.ok(s.some((x) => x.kind === 'text' && /Verified `result\.txt`/.test(x.text)), 'its messages');
  assert.ok(s.some((x) => x.kind === 'result' && /count: 20/.test(x.text)), 'the command output');
});

test('Codex (a real codex exec --json run): commands, a failure, a denial', () => {
  const t = timeline('codex', [rawTurn(lines('engines/codex-run.jsonl'), Date.parse('2026-12-07T09:31:44Z'))], '/work/stats-demo');
  const r = rows(t);
  const all = r.map((s) => `${s.status} ${s.label}${s.reason ? `: ${s.reason}` : ''}`).join('\n');
  assert.equal(t.counts.commands, 5, all);
  assert.equal(t.counts.denied, 1, all);
  assert.equal(t.counts.failed, 2, all);
  // The bash -lc wrapper is not the command.
  assert.ok(r.some((s) => s.status === 'failed' && /^Looked at missing\.txt$/.test(s.label) && /No such file/.test(s.reason!)), all);
  assert.ok(r.some((s) => s.status === 'denied' && /Permission denied/.test(s.reason!)), all);
  assert.ok(r.some((s) => /Made the folder data/.test(s.label) || /Wrote numbers\.txt/.test(s.label) || /stats\.py/.test(s.label)), all);
  assert.deepEqual(t.tokens, { input: 43770, output: 397 });
  assert.equal(t.first, '2026-12-07T09:31:44.000Z');
  const tx = parse(claudeLines('codex', [rawTurn(lines('engines/codex-run.jsonl'), Date.parse('2026-12-07T09:31:44Z'))]));
  assert.ok(tx.some((x) => x.kind === 'result' && /Mean: 5\.5/.test(x.text)));
  assert.ok(tx.some((x) => x.kind === 'text' && /Created `data\/numbers\.txt`/.test(x.text)));
});

test('Codex: a file change that failed is a failed write of each file; MCP calls are phases and the report', () => {
  const t = timeline('codex', [rawTurn(lines('engines/codex-sandbox.jsonl'), Date.parse('2026-12-07T09:30:26Z'))]);
  const r = rows(t);
  assert.equal(r.length, 1, r.map((s) => s.label).join('\n'));
  assert.equal(r[0]!.status, 'failed');
  assert.equal(r[0]!.label, 'Wrote 2 files: numbers.txt, stats.py');
  const mcp = [
    { type: 'thread.started', thread_id: 't1' },
    { type: 'item.started', item: { id: 'i1', type: 'mcp_tool_call', server: 'upa', tool: 'progress', arguments: { text: 'Building the page' }, status: 'in_progress' } },
    { type: 'item.completed', item: { id: 'i1', type: 'mcp_tool_call', server: 'upa', tool: 'progress', arguments: { text: 'Building the page' }, result: { content: [{ type: 'text', text: '{"ok":true}' }] }, status: 'completed' } },
    { type: 'item.started', item: { id: 'i2', type: 'web_search', query: 'three.js orbit controls' } },
    { type: 'item.completed', item: { id: 'i2', type: 'web_search', query: 'three.js orbit controls' } },
    { type: 'item.started', item: { id: 'i3', type: 'mcp_tool_call', server: 'upa', tool: 'finish', arguments: { status: 'done', summary: 'Built it' }, status: 'in_progress' } },
    { type: 'item.completed', item: { id: 'i3', type: 'mcp_tool_call', server: 'upa', tool: 'finish', arguments: { status: 'done', summary: 'Built it' }, error: { message: 'MCP error -32602: Invalid arguments for tool finish' }, status: 'failed' } },
  ].map((e) => JSON.stringify(e));
  const m = timeline('codex', [rawTurn(mcp, Date.parse('2026-12-07T09:00:00Z'))]);
  assert.deepEqual(m.phases, ['Building the page']);
  assert.ok(m.steps.some((s) => /Searched the web for “three\.js orbit controls”/.test(s.label)));
  const fin = m.steps.find((s) => s.kind === 'finish')!;
  assert.equal(fin.status, 'failed');
  assert.equal(fin.reason, 'wrong argument');
});

test('OpenCode, Pi and Qwen Code (their real runs): rows, counts and the engine’s own times', () => {
  const oc = timeline('opencode', [rawTurn(lines('opencode2-run.jsonl'), 1796355190000)]);
  assert.ok(rows(oc).length >= 4, rows(oc).map((s) => s.label).join('\n'));
  assert.ok(oc.counts.commands >= 2, JSON.stringify(oc.counts));
  assert.ok(oc.counts.failed >= 1, 'gortex track exited 1');
  // OpenCode stamps its events: its own time, not the turn's start.
  assert.equal(rows(oc)[0]!.ts, new Date(1796355194242).toISOString());
  const oc1 = timeline('opencode', [rawTurn(lines('opencode-run.jsonl'), 1796353950000)]);
  assert.ok(rows(oc1).some((s) => /code graph/i.test(s.label)), rows(oc1).map((s) => s.label).join('\n'));

  const pi = timeline('pi', [rawTurn(lines('pi-run.jsonl'), Date.parse('2026-12-04T04:24:23Z'))]);
  const pl = rows(pi).map((s) => s.label);
  assert.ok(pi.counts.commands >= 1 && pi.counts.filesWritten >= 1, `${JSON.stringify(pi.counts)}\n${pl.join('\n')}`);
  assert.ok(pl.some((l) => /hello\.py/.test(l)), pl.join('\n'));
  const pim = timeline('pi', [rawTurn(lines('pi-mcp-run.jsonl'), Date.parse('2026-12-04T04:24:23Z'))]);
  assert.ok(pim.counts.toolCalls >= 1);

  const qw = timeline('qwen', [rawTurn(lines('qwen-run.jsonl'), Date.parse('2026-12-04T05:00:00Z'))]);
  const ql = rows(qw).map((s) => s.label);
  assert.ok(qw.counts.filesWritten >= 1 && qw.counts.commands >= 1, `${JSON.stringify(qw.counts)}\n${ql.join('\n')}`);
  const qm = timeline('qwen', [rawTurn(lines('qwen-mcp-deferred-run.jsonl'), Date.parse('2026-12-04T05:00:00Z'))]);
  assert.ok(qm.counts.toolCalls >= 1);
  for (const [h, f] of [['opencode', 'opencode2-run.jsonl'], ['pi', 'pi-run.jsonl'], ['qwen', 'qwen-run.jsonl']] as const) {
    const e = parse(claudeLines(h, [rawTurn(lines(f), 1796355190000)]));
    assert.ok(e.filter((x) => x.kind === 'tool').length >= 1 && e.some((x) => x.kind === 'result'), `${h}: ${e.length} entries`);
  }
});

test('Kriya keeps every turn with the time it saw each line; a re-attached turn is not counted twice', () => {
  const dir = tmpDir('wt3-rec-');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'steps.jsonl');
  const codex = lines('engines/codex-run.jsonl');
  const t0 = Date.parse('2026-12-07T10:00:00Z');
  // Turn 1: the brief, then its events as they come (one a second).
  const r1 = turnRecorder(file, t0, '# Brief from the master assistant\n\nDo the stats.');
  codex.slice(0, 8).forEach((l, i) => r1.line(l, t0 + (i + 1) * 1000));
  // Kriya restarted mid-turn: the same turn followed again from the file's start.
  const again = turnRecorder(file, t0, null);
  codex.forEach((l, i) => again.line(l, t0 + (i + 1) * 1000));
  again.end(0, t0 + 20_000);
  // Turn 2: a message from the master, after a pause.
  const t1 = t0 + 10 * 60_000;
  const r2 = turnRecorder(file, t1, '[master] Also print the median.');
  lines('engines/codex-sandbox.jsonl').forEach((l, i) => r2.line(l, t1 + (i + 1) * 2000));
  r2.end(0, t1 + 30_000);
  const turns = readSteps(file);
  assert.equal(turns.length, 2);
  assert.equal(turns[0]!.lines.length, codex.length);
  const t = tl.summarize(claudeLines('codex', turns), { folder: '/work', redact });
  assert.equal(t.first, new Date(t0).toISOString());
  assert.ok(rows(t).some((s) => s.label === 'Message from the master: Also print the median.'), rows(t).map((s) => s.label).join('\n'));
  // The times Kriya saw: the failing cat (its item.started is the 8th line: +8 s).
  const cat = rows(t).find((s) => /missing\.txt/.test(s.label))!;
  assert.equal(cat.ts, new Date(t0 + 8000).toISOString());
  assert.ok(rows(t).some((s) => s.gapS >= 9 * 60), 'the pause before the second turn');
  // The transcript has both prompts as the user's.
  const e = parse(claudeLines('codex', turns));
  assert.equal(e.filter((x) => x.kind === 'user').length, 2);
  // A turn file too large stops being kept (it says so), the session file is never past its cap.
  const small = path.join(dir, 'small.jsonl');
  const r3 = turnRecorder(small, t0, 'x', 4096);
  for (let i = 0; i < 200; i++) r3.line(codex[4]!, t0 + i);
  r3.end(0, t0 + 999);
  assert.ok(fs.statSync(small).size <= 4096 + 600);
  assert.equal(readSteps(small)[0]!.cut, true);
});

test('engineSession: steps.jsonl when kept, else the last turn (turn.jsonl) from the worker’s start; never a token', () => {
  const dir = tmpDir('wt3-sess-');
  fs.mkdirSync(dir, { recursive: true });
  assert.deepEqual(engineSession('agy', dir, AGY_START), []);
  fs.writeFileSync(path.join(dir, 'turn.jsonl'), lines('engines/agy-timeline-sample.jsonl').join('\n') + '\n');
  const legacy = engineSession('agy', dir, AGY_START);
  const t = tl.summarize(legacy, { folder: '/w', redact });
  assert.equal(t.counts.filesWritten, 2);
  assert.equal(t.first, new Date(AGY_START).toISOString());
  // Kept: steps.jsonl wins (and holds every turn).
  const rec = turnRecorder(path.join(dir, 'steps.jsonl'), AGY_START, 'brief');
  lines('engines/agy-timeline-sample.jsonl').forEach((l, i) => rec.line(l, AGY_START + i * 300));
  rec.end(0, AGY_START + 40_000);
  const kept = engineSession('agy', dir, 0);
  assert.equal(tl.summarize(kept, { folder: '/w', redact }).first, new Date(AGY_START).toISOString());
});
