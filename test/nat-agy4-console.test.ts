import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { agyConsoleTurn } from '../server/agyproto.ts';
import { codexConsoleTurn, redactSecrets, REDACTED, stderrLines, type ConsoleTurn } from '../server/codexproto.ts';
import { consoleMetaLine, consoleScreen, readConsoleTurns, renderConsoleTurns } from '../server/engineconsole.ts';
import { claudeLines, readSteps, turnRecorder } from '../server/enginesteps.ts';
import { tmpDir } from './harness.ts';

// NAT-AGY4 · The verbose Agent console for Antigravity and Codex, replayed on the REAL captures of the founder's Mac
// (test/fixtures/real, README there) and the real engine fixtures (test/fixtures/engines): what Kriya's console
// dropped before (the prompt, tool output, thinking and timing, per-call usage, the conversation total shown as the
// turn's, every turn but the last) is shown, every event type renders, and no secret ever does.

const FX = path.join(import.meta.dirname, 'fixtures');
const lines = (f: string) => fs.readFileSync(path.join(FX, f), 'utf8').split('\n').filter((l) => l.trim());
const AT = Date.parse('2026-12-12T11:31:00');
const PROMPT = 'List the files in your working folder, then reply DONE';

/** A turn as Kriya keeps it: the real lines through Kriya's own recorder (enginesteps.ts), 300 ms apart. */
function record(file: string, turns: { src: string[]; at: number; prompt: string | null; code: number | null; dur: number; meta?: object }[]) {
  for (const t of turns) {
    const r = turnRecorder(file, t.at, t.prompt);
    if (t.meta) r.line(JSON.stringify(t.meta), t.at);
    t.src.forEach((l, i) => r.line(l, t.at + 200 + i * 300));
    r.end(t.code, t.at + t.dur);
  }
}
const steps = () => path.join(tmpDir('agy4-'), 'steps.jsonl');

test('the real Antigravity tool-call turn: prompt, init, thinking, the call with its output, text, per-call usage and context, the turn total', () => {
  const f = steps();
  record(f, [{ src: lines('real/agy-toolcall.turn.jsonl'), at: AT, prompt: PROMPT, code: 0, dur: 16_800, meta: { kriya: { engine: 'agy', model: '', effort: 'medium' } } }]);
  const s = consoleScreen(path.dirname(f), { harness: 'agy' });
  const want = [
    /^╭─ \d\d:\d\d:\d\d · Antigravity · its default model · effort medium$/m,
    new RegExp(`^❯ ${PROMPT}$`, 'm'),
    /^◇ Antigravity conversation bd5b631b-3fec-443e-a297-4b1c4222177c · cwd \/Users\/kriyausr\/Kriya\/assistant\/agent\/master · 60 tools · permissions always-proceed$/m,
    /^✻ Thought for 4\.3s · 52 thinking tokens/m,
    /^ {2}∑ call 1 · Antigravity default model · in 2,314 \+ cached 15,228 · out 94 · thinking 52 · context 1\.8% · 4\.3s$/m,
    /^⏺ run_command · \$ ls -la$/m,
    /^ {2}⎿ exit 0 · 0\.8s · 8 lines$/m,
    /^ {2}│ -rw-r--r-- {3}1 kriyausr {2}staff {2}22930 Dec 12 11:25 CLAUDE\.md$/m,
    /^✻ Thought · 115 thinking tokens/m,
    /^● Files and folders in `\/Users\/kriyausr\/Kriya\/assistant\/agent\/master`:$/m,
    /^ {2}DONE$/m,
    /^ {2}∑ call 2 · Antigravity default model · in 2,376 \+ cached 15,493 · out 272 · thinking 115 · context 1\.8% · 6\.8s$/m,
    // The turn's own total (its two calls), with its real duration: not agy's 59.8 s conversation total.
    /^╰─ Turn done · 17s · 2 model calls · in 4,690 \+ cached 30,721 · out 366 · thinking 167 · context 1\.8%$/m,
    /^ {2}∑ agy's running total for this conversation \(3 turns, 60s\): in 16,207 \+ cached 53,428 · out 535 · thinking 307$/m,
  ];
  for (const re of want) assert.match(s, re);
  // In order, as Claude Code shows it.
  const order = want.map((re) => s.search(re));
  assert.deepEqual(order, [...order].sort((a, b) => a - b), 'in stream order');
  // What the old console said, cumulative usage labelled as this turn's, is gone.
  assert.doesNotMatch(s, /\[turn done: 16207 in \/ 842 out tokens\]/);
  // The old console (the real capture) had none of these.
  const before = fs.readFileSync(path.join(FX, 'real/agy-toolcall.console.txt'), 'utf8');
  for (const what of [PROMPT, '22930', 'thinking tokens', 'context', 'Turn done', 'exit 0']) assert.ok(!before.includes(what), `the old console had no ${what}`);
});

test('every event of the real Antigravity stream renders: init, each tool step, each model call, the result', () => {
  const raw = lines('real/agy-toolcall.turn.jsonl').map((l) => JSON.parse(l));
  const out = agyConsoleTurn({ at: AT, end: AT + 16_800, code: 0, lines: raw.map((e) => ({ e })) }).join('\n');
  for (const e of raw) {
    if (e.event === 'init') assert.match(out, /^◇ Antigravity conversation /m);
    else if (e.event === 'result') assert.match(out, /running total for this conversation/);
    else if (e.step_update.step_type === 'tool') assert.match(out, new RegExp(`^⏺ ${e.step_update.tool_name} · `, 'm'));
    else if (e.step_update.usage) assert.ok(out.includes(`in ${e.step_update.usage.input_tokens.toLocaleString('en-US')} + cached ${e.step_update.usage.cache_read_tokens.toLocaleString('en-US')}`), `the usage of step ${e.step_update.step_index}`);
    else if (e.step_update.text_delta) assert.ok(out.replace(/\n {2}/g, '\n').includes(e.step_update.text_delta.trim().split('\n')[0]!), 'its text');
    else assert.ok(['user_input', 'system_message'].includes(e.step_update.step_type), `${e.step_update.step_type} has nothing to show`);
  }
});

test('live: the text as it streams, a tool while it runs, how long the turn has been working', () => {
  const raw = lines('real/agy-toolcall.turn.jsonl');
  const toolActive = raw.findIndex((l) => /"state":"ACTIVE","step_type":"tool"/.test(l));
  const t = (n: number): ConsoleTurn => ({ at: AT, lines: raw.slice(0, n).map((l, i) => ({ t: AT + 1000 + i * 300, e: JSON.parse(l) })) });
  const running = agyConsoleTurn(t(toolActive + 1), { live: true, now: AT + 9000 }).join('\n');
  assert.match(running, /^⏺ run_command · \$ ls -la\n {2}⎿ running · \d+(\.\d)?s$/m);
  assert.match(running, /^⋯ Working · 9\.0s$/m);
  const midText = raw.findIndex((l) => l.includes('"text_delta":"](file:///Us"'));
  const writing = agyConsoleTurn(t(midText), { live: true, now: AT + 12_000 }).join('\n');
  assert.match(writing, /^● Files and folders in `\/Users\/kriyausr\/Kriya\/assistant\/agent\/master`:\n\n {2}- \[\.agents$/m, 'the text so far, before its step is done');
  assert.doesNotMatch(writing, /Turn done/);
  // Not live (Kriya restarted mid-turn): said so, never "working".
  assert.match(agyConsoleTurn(t(midText), {}).join('\n'), /^⏹ This turn didn't finish here/m);
});

test('scrollback across turns and engines: Codex THREE (failed, retries, stderr folded) then Antigravity, both kept, the switch marked', () => {
  const f = steps();
  record(f, [
    { src: lines('real/codex-THREE.turn.jsonl'), at: AT - 300_000, prompt: 'Reply THREE and name your engine', code: 1, dur: 25_600, meta: { kriya: { engine: 'codex', model: '' } } },
    { src: lines('real/agy-toolcall.turn.jsonl'), at: AT, prompt: PROMPT, code: 0, dur: 16_800, meta: { kriya: { engine: 'agy', model: '', effort: 'medium' } } },
  ]);
  const both = renderConsoleTurns(readConsoleTurns(f), { harness: 'agy' }).join('\n');
  assert.match(both, /❯ Reply THREE and name your engine[\s\S]*╰─ Turn failed · 26s[\s\S]*⇄ Engine switch: Codex → Antigravity\n╭─ [\d:]+ · Antigravity[\s\S]*❯ List the files/);
  assert.equal(both.match(/^↻ Reconnecting \d\/5: workspace routing discovery failed$/gm)?.length, 9, 'every retry');
  assert.match(both, /^⚠ Falling back from WebSockets to HTTPS transport\. workspace routing discovery failed$/m);
  assert.match(both, /^✗ Turn failed: workspace routing discovery failed$/m);
  assert.match(both, /^◇ Codex thread 01a268d4-6cb3-79b2-8f33-1f4912801c3b$/m);
  // The failed Codex turn last, with its real stderr: every distinct message in full, repeats folded.
  const f2 = steps();
  record(f2, [{ src: lines('real/codex-THREE.turn.jsonl'), at: AT, prompt: 'Reply THREE and name your engine', code: 1, dur: 25_600 }]);
  const dir = path.dirname(f2);
  fs.copyFileSync(path.join(FX, 'real/codex-THREE.turn.err.txt'), path.join(dir, 'turn.err'));
  const s = consoleScreen(dir, { harness: 'codex' });
  assert.match(s, /^⚠ stderr: 69 lines, 3 distinct$/m);
  assert.match(s, /^✗ ERROR codex_login::auth::manager: Failed to refresh token: error sending request for url \(https:\/\/auth\.openai\.com\/oauth\/token\) {2}×\d+$/m);
  assert.match(s, /^✗ ERROR rmcp::transport::worker: worker quit with fatal: Transport channel closed, when Client\(HttpRequest\(HttpRequest\("http\/request failed: error sending request for url \(https:\/\/chatgpt\.com\/backend-api\/ps\/mcp\)"\)\)\) {2}×\d+$/m);
  // A turn that ended well shows no stderr (agy and Codex log there on success too).
  fs.writeFileSync(path.join(path.dirname(f), 'turn.err'), 'some log line\n');
  assert.doesNotMatch(consoleScreen(path.dirname(f), { harness: 'agy' }), /stderr/);
});

test('compaction, engine switch (the carry-over prompt), new conversation, interrupt and a resumed turn are marked', () => {
  const pane = fs.readFileSync(path.join(FX, 'real/claude-toolcall.pane.txt'), 'utf8');
  // The real carry-over block Kriya sent after the switch (the pane shows it under ❯).
  const carry = pane.slice(pane.indexOf('[upa · conversation compacted]'), pane.indexOf('Reply FOUR and name your engine') + 31).replace(/^ {2}/gm, '');
  assert.match(carry, /This assistant moved from Codex · default model to Claude;/);
  const agy = lines('real/agy-toolcall.turn.jsonl');
  const failures = lines('engines/agy-failures.jsonl');
  const turn = (src: string[], at: number, extra: Partial<ConsoleTurn>): ConsoleTurn => ({ at, lines: src.map((l, i) => ({ t: at + i * 100, e: JSON.parse(l) })), ...extra });
  const out = renderConsoleTurns(
    [
      turn(agy, AT, { prompt: carry, end: AT + 17_000, code: 0 }),
      turn(failures, AT + 60_000, { prompt: '[upa · conversation compacted]\nThe earlier conversation was compacted…', end: AT + 90_000, code: 0 }),
      turn(agy.slice(0, 5), AT + 120_000, { prompt: 'Count to 30', end: AT + 125_000, code: null }),
      turn(agy, AT + 180_000, { end: AT + 190_000, code: 0 }),
    ],
    { harness: 'agy' },
  ).join('\n');
  assert.match(out, /^⇄ Engine switch: Codex · default model → Claude\. A new conversation; the last messages were carried over$/m);
  assert.match(out, /^❯ \[upa · conversation compacted\]\n {2}The earlier conversation was compacted to save context/m, 'the whole carry-over prompt, as Claude Code shows it');
  assert.match(out, /^⟲ Compacted: a new conversation starts from the summary and the last messages$/m);
  assert.match(out, /^⟲ New conversation bd5b631b-3fec-443e-a297-4b1c4222177c$/m, 'back on the first conversation');
  assert.match(out, /^⏹ Stopped · 5\.0s: interrupted, timed out or the engine exited$/m);
  assert.match(out, /^❯ \(the prompt of a turn resumed after a restart is not kept\)$/m);
});

test('real Antigravity failures: a tool error in full, a failed command with its exit code, a failed then good edit, the model from init', () => {
  const raw = lines('engines/agy-failures.jsonl').map((l) => ({ e: JSON.parse(l) }));
  const out = agyConsoleTurn({ at: AT, end: AT + 30_000, code: 0, lines: raw }).join('\n');
  assert.match(out, /^◇ Antigravity conversation e9fb507e-[\w-]+ · model gemini-4-hydrogen-high · /m);
  assert.match(out, /^⏺ web-devtools\.new_page · \{"url":"http:\/\/127\.0\.0\.1:8765\/"\}\n {2}⎿ ✗ Error: net::ERR_CONNECTION_REFUSED at http:\/\/127\.0\.0\.1:8765\/ · 0\.9s$/m);
  assert.match(out, /^⏺ run_command · \$ cd \/agent\/master\/drafts\/gemini-city-park && python3 -m http\.server 8765 --bind 127\.0\.0\.1\n {2}⎿ ✗ exit 1 · 4\.1s · 18 lines\n {2}│ Traceback/m);
  assert.match(out, /^⏺ edit_file · \/agent\/workspaces\/craev-newyear\/index\.html\n {2}⎿ ✗ target content not found in the file; the Target must exactly match existing file text, including whitespace · 1\.5s\n⏺ edit_file · \/agent\/workspaces\/craev-newyear\/index\.html\n {2}⎿ edited · 1\.0s$/m);
  assert.match(out, /^ {2}│ … \+\d+ more lines$/m, 'long output cut');
  // A real write and a plan (agy-timeline-sample), and a upa progress call in words.
  const tl = agyConsoleTurn({ at: AT, lines: lines('engines/agy-timeline-sample.jsonl').map((l) => ({ e: JSON.parse(l) })) }).join('\n');
  assert.match(tl, /^⏺ write_file · \/agent\/master\/workspaces\/agy-timeline-sample\/data\/numbers\.txt\n {2}⎿ written · 1\.6s$/m);
  assert.match(tl, /^ {2}⎿ 4 steps · 2\.6s\n {2}│ ◐ Create data file and stats script\n {2}│ ☐ Run script and save output/m);
  assert.match(tl, /^⏺ Progress: Created data\/numbers\.txt and stats\.py; running stats\.py and verifying result\.txt\.$/m);
  assert.match(tl, /^ {2}∑ call 1 · gemini-4-neon-medium · in 10,836 · out 827 · thinking 374 · context 1\.2% · 9\.1s$/m);
});

test('file edits: a diff (or the line count) when the call carries the content', () => {
  const step = (state: string, params: object) => ({ e: { event: 'step_update', step_update: { step_index: 3, state, step_type: 'tool', tool_name: 'replace_file_content', duration_seconds: 0.2, tool_info: { name: 'replace_file_content', parameters: params } } } });
  const p = { TargetFile: '/w/app.js', ReplacementChunks: [{ TargetContent: 'const a = 1;\nconst b = 2;', ReplacementContent: 'const a = 10;' }] };
  const out = agyConsoleTurn({ at: AT, lines: [step('ACTIVE', p), step('DONE', p)] }).join('\n');
  assert.match(out, /^⏺ replace_file_content · \/w\/app\.js\n {2}⎿ edited · 0\.2s\n {2}│ \+1 −2 lines\n {2}│ - const a = 1;\n {2}│ - const b = 2;\n {2}│ \+ const a = 10;$/m);
  const w = { ...step('DONE', { TargetFile: '/w/new.txt', CodeContent: 'one\ntwo\nthree\n' }) };
  w.e.step_update.tool_name = 'write_to_file';
  w.e.step_update.tool_info.name = 'write_to_file';
  assert.match(agyConsoleTurn({ at: AT, lines: [w] }).join('\n'), /^⏺ write_to_file · \/w\/new\.txt\n {2}⎿ written · 0\.2s\n {2}│ \+3 lines\n {2}│ \+ one/m);
});

test('Codex: the real run (commands, exit codes, output, the per-turn usage) and the real sandbox failure (a file change not made)', () => {
  const run = codexConsoleTurn({ at: AT, end: AT + 40_000, code: 0, lines: lines('engines/codex-run.jsonl').map((l, i) => ({ t: AT + i * 500, e: JSON.parse(l) })) }).join('\n');
  assert.match(run, /^● I’ll create the files, run the requested commands, then add the mean and rerun the script\.$/m);
  assert.match(run, /^⏺ Bash · \$ cat missing\.txt\n {2}⎿ ✗ exit 1 · 0\.5s · 1 line\n {2}│ cat: missing\.txt: No such file or directory$/m);
  assert.match(run, /^⏺ Bash · \$ mkdir -p data {2}\(\+\d+ lines\)$/m, 'a multi-line script: its first line and the count');
  assert.match(run, /^ {2}⎿ exit 0 · 0\.5s · 3 lines\n {2}│ Count: 10\n {2}│ Sum: 55\n {2}│ Mean: 5\.5$/m);
  assert.match(run, /^╰─ Turn done · 40s · this turn: in 8,058 \+ cached 35,712 · out 397$/m);
  const sb = codexConsoleTurn({ at: AT, end: AT + 9000, code: 0, lines: lines('engines/codex-sandbox.jsonl').map((l) => ({ e: JSON.parse(l) })) }).join('\n');
  assert.match(sb, /^⏺ Write · \/work\/stats-demo\/data\/numbers\.txt\n⏺ Write · \/work\/stats-demo\/stats\.py\n {2}⎿ ✗ the change wasn't made \(failed\)$/m);
  assert.match(sb, /· this turn: in 3,461 \+ cached 56,192 · out 499 · reasoning 21$/m);
  // Reasoning, when Codex sends it, and a plan.
  const r = codexConsoleTurn({ at: AT, lines: [{ e: { type: 'item.completed', item: { id: 'r', type: 'reasoning', text: 'Look at the folder first.' } } }, { e: { type: 'item.completed', item: { id: 't', type: 'todo_list', items: [{ text: 'read', completed: true }, { text: 'write', completed: false }] } } }] }).join('\n');
  assert.match(r, /^✻ Thinking\n {2}┆ Look at the folder first\.$/m);
  assert.match(r, /^⏺ Plan\n {2}⎿ 2 steps\n {2}│ ☑ read\n {2}│ ☐ write$/m);
});

test('never a secret: keys, bearer tokens, token= values, Kriya session tokens; ids, digests and words stay', () => {
  const tok = 'a3f1c2d4e5b6978812345678abcdef0123456789abcdef01'; // 48 hex, a upa session token's shape
  const said = [
    'export ANTHROPIC_API_KEY=sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789',
    'curl -H "Authorization: Bearer ya29.a0AfH6SMBx1234567890abcdefghijk"',
    `UPA_TOKEN=${tok}`,
    'gh auth: ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
    'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
    'password: hunter2isnotlongenough123',
  ].join('\n');
  const r = redactSecrets(said);
  for (const s of ['sk-ant-api03', 'ya29.a0', tok, 'ghp_', 'eyJhbGci', 'hunter2isnotlongenough123']) assert.ok(!r.includes(s), `${s} redacted:\n${r}`);
  assert.equal(r.split(REDACTED).length - 1, 6);
  const keep = 'conversation bd5b631b-3fec-443e-a297-4b1c4222177c commit 803b0a7c2d9e8f7a6b5c4d3e2f1a0b9c8d7e6f5a Failed to refresh token: error sending request /agent/state/sessions/w-wchjmj2/agy/.gemini/antigravity-cli/mcp';
  assert.equal(redactSecrets(keep), keep);
  // Through the console: in a prompt and in a tool's output.
  const dir = path.dirname(steps());
  const out = JSON.stringify({ event: 'step_update', step_update: { step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'run_command', duration_seconds: 0.1, tool_info: { name: 'run_command', parameters: { CommandLine: 'env' }, output: `Command exited with code 0.\n\nCommand output:\nUPA_TOKEN=${tok}\n` } } });
  record(path.join(dir, 'steps.jsonl'), [{ src: [out], at: AT, prompt: 'use sk-proj-ZZZZZZZZZZZZ1234567890abcdef', code: 0, dur: 1000 }]);
  const s = consoleScreen(dir, { harness: 'agy' });
  assert.ok(!s.includes(tok) && !s.includes('sk-proj-ZZZ'), s);
  assert.match(s, /UPA_TOKEN=‹redacted›/);
});

test('stderr folding, the console meta line, and what the steps keep', () => {
  assert.deepEqual(stderrLines('2026-12-12T05:58:01.6Z ERROR x: a\n2026-12-12T05:58:02.6Z ERROR x: a\nplain'), ['⚠ stderr: 3 lines, 2 distinct', '✗ ERROR x: a  ×2', '✗ plain']);
  // The meta line Kriya keeps first in a turn is no event to the other readers of steps.jsonl (How it was done).
  const f = steps();
  record(f, [{ src: lines('real/agy-toolcall.turn.jsonl'), at: AT, prompt: PROMPT, code: 0, dur: 16_800, meta: JSON.parse(consoleMetaLine({ engine: 'agy', model: 'gemini-4-neon-medium', effort: 'medium' })) }]);
  const cl = claudeLines('agy', readSteps(f));
  assert.ok(cl.length > 3 && cl.every((l) => !l.includes('kriya":{"engine')));
  const turns = readConsoleTurns(f);
  assert.equal(turns.length, 1);
  assert.match(renderConsoleTurns(turns, { harness: 'codex' }).join('\n'), /^╭─ [\d:]+ · Antigravity · gemini-4-neon-medium · effort medium$/m, 'the engine from the meta line, whatever runs now');
  // Only the end of a large file is read; a turn cut at its start is left out.
  assert.equal(readConsoleTurns(f, 2000).length, 0);
});

test('a session from before 0.4.15 (no steps.jsonl): its last turn.jsonl', () => {
  const dir = tmpDir('agy4-old-');
  fs.copyFileSync(path.join(FX, 'real/agy-toolcall.turn.jsonl'), path.join(dir, 'turn.jsonl'));
  fs.writeFileSync(path.join(dir, 'turn.exit'), '0\n');
  const s = consoleScreen(dir, { harness: 'agy', lines: 400 });
  assert.match(s, /^⏺ run_command · \$ ls -la$/m);
  assert.match(s, /^╰─ Turn done · 0\.0s · 2 model calls/m);
  assert.equal(consoleScreen(tmpDir('agy4-none-'), { harness: 'agy' }), '');
});

test("the real steps.jsonl of the founder's Mac (6 turns: sign-in failures, an interrupted turn, two carried-over switches, three Antigravity turns) scrolls back whole", () => {
  const dir = tmpDir('agy4-mac-');
  fs.copyFileSync(path.join(FX, 'real/agy-toolcall.steps.jsonl'), path.join(dir, 'steps.jsonl'));
  const s = consoleScreen(dir, { harness: 'agy', lines: 5000 });
  assert.equal(s.match(/^╭─ /gm)?.length, 7, 'every turn kept, not only the last');
  // Each prompt, in order.
  const prompts = ['hi', 'hi', 'hi there', 'hi', 'Reply TWO and name your engine', 'What word did you just reply with?', PROMPT];
  let at = 0;
  for (const p of prompts) {
    const i = s.indexOf(`\n  ${p}\n`, at);
    assert.ok(i > at, `the prompt "${p}" after ${at}`);
    at = i + 1;
  }
  // The sign-in failure in full, its turn's real duration, no zero "running total".
  assert.equal(s.match(/^✗ Antigravity: authentication failed or timed out \(error\)$/gm)?.length, 2);
  assert.match(s, /^╰─ Turn failed · 1m 01s$/m);
  assert.match(s, /^╰─ Turn failed · 12h 11m$/m);
  assert.doesNotMatch(s, /running total for this conversation: in 0/);
  assert.match(s, /^⏹ Stopped · 3\.2s: interrupted, timed out or the engine exited$/m);
  assert.equal(s.match(/^⇄ Engine switch: Claude → Antigravity · default model\. A new conversation; the last messages were carried over$/gm)?.length, 2);
  // Per call, per turn and the conversation's own running total, each named for what it is.
  assert.match(s, /^ {2}∑ call 1 · Antigravity default model · in 2,762 \+ cached 14,515 · out 40 · thinking 31 · context 1\.7% · 4\.7s$/m);
  assert.match(s, /^╰─ Turn done · 10s · 1 model call · in 2,762 \+ cached 14,515 · out 40 · thinking 31 · context 1\.7%$/m);
  assert.match(s, /^ {2}∑ agy's running total for this conversation \(2 turns, 33s\): in 11,517 \+ cached 22,707 · out 169 · thinking 140$/m);
  assert.match(s, /^● I replied with the word \*\*TWO\*\*\.$/m);
  // The same file through Kriya's other reader is unchanged (How it was done).
  assert.ok(claudeLines('agy', readSteps(path.join(dir, 'steps.jsonl'))).length > 10);
});
