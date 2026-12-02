import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { prettyToolName, Tail, TranscriptParser } from '../server/transcript.ts';

test('tool calls, results and text from the transcript', () => {
  const p = new TranscriptParser();
  const call = p.feed(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'mcp__upa__canvas_show', input: { title: 'Post v2' } }] } }));
  assert.deepEqual(call, [{ kind: 'tool', id: 't1', name: 'mcp__upa__canvas_show', summary: 'Canvas: Post v2' }]);
  const res = p.feed(JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: '{"item_id":"c1"}' }] }] } }));
  assert.equal(res[0].kind, 'tool_result');
  assert.equal((res[0] as any).name, 'mcp__upa__canvas_show');
  assert.equal((res[0] as any).ok, true);
  p.feed(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Here is v2.' }] } }));
  assert.equal(p.lastText, 'Here is v2.');
});

test('subagent lines and junk are ignored', () => {
  const p = new TranscriptParser();
  assert.deepEqual(p.feed(JSON.stringify({ type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: 'x' }] } })), []);
  assert.deepEqual(p.feed('{not json'), []);
});

test('pretty tool names', () => {
  assert.equal(prettyToolName('mcp__music-player__play'), 'music-player.play');
  assert.equal(prettyToolName('Bash'), 'Bash');
});

test('Tail reads only appended whole lines', async () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'upa-tail-')), 't.jsonl');
  fs.writeFileSync(f, 'old\n');
  const t = new Tail(f, fs.statSync(f).size);
  fs.appendFileSync(f, 'a\nb');
  assert.deepEqual(await t.read(), ['a']);
  fs.appendFileSync(f, 'c\n');
  assert.deepEqual(await t.read(), ['bc']);
});
