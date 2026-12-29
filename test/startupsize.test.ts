import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// MEMCAP1 item 7 (server/startupsize.ts): the start-up context per part; measured and estimated are told apart.

const HOME = tmpDir('kriya-startupsize-');
process.env.UPA_HOME = HOME;
const { ENGINE_USUAL_TOKENS, firstUsage, lastEngine, noteEngine, startupSize } = await import('../server/startupsize.ts');
const F = path.join(HOME, 't.jsonl');
const line = (o: unknown) => `${JSON.stringify(o)}\n`;
const answer = (usage: unknown, more = {}) => line({ type: 'assistant', timestamp: '2026-12-29T10:00:00Z', message: { usage }, ...more });

test('measured: the first answer’s input, cached or not; not a helper’s, not an empty one, not a later one', () => {
  fs.writeFileSync(F, line({ type: 'user', message: { content: 'the word "usage"' } }) + answer({ input_tokens: 0 }) + answer({ input_tokens: 9 }, { isSidechain: true }) + answer({ input_tokens: 4, cache_creation_input_tokens: 20_000, cache_read_input_tokens: 5000 }) + answer({ input_tokens: 90_000 }));
  assert.deepEqual(firstUsage(F), { tokens: 25_004, at: '2026-12-29T10:00:00Z' });
  assert.equal(firstUsage(path.join(HOME, 'none.jsonl')), null);
  assert.equal(firstUsage(F, 40), null, 'cut short: nothing, not a wrong number');
});

test('with a measured total the last line is what is left; the lines add up to it', () => {
  const r = startupSize({ claude: true, instructions: 18_000, own: 350, memory: 3500, skills: 1400, measured: { tokens: 25_000, at: null } });
  assert.equal(r.parts.reduce((n, p) => n + p.tokens!, 0), 25_000);
  assert.deepEqual(r.parts.map((p) => [p.id, p.how]), [['instructions', 'estimated'], ['own', 'estimated'], ['memory', 'estimated'], ['skills', 'estimated'], ['engine', 'rest']]);
});

test('nothing measured (a new assistant), or texts grown since: a usual value, and it says so', () => {
  assert.equal(startupSize({ claude: true, instructions: 18_000, own: 0, memory: 0, skills: null, measured: null }).parts.at(-1)!.how, 'usual');
  const grown = startupSize({ claude: true, instructions: 18_000, own: 0, memory: 90_000, skills: 0, measured: { tokens: 20_000, at: null } });
  assert.equal(grown.parts.at(-1)!.how, 'usual');
  assert.ok(grown.parts.every((p) => p.tokens! >= 0));
});

// One test Kriya on 29 Dec 2026: 27,798 counted, 15,232 shown before; its own texts were 5,803 tokens on the page.
const TEXTS = { instructions: 18_000, own: 350, memory: 100, skills: 1860 };

test('Claude Code before the first answer: about what is counted then, not half of it', () => {
  const r = startupSize({ ...TEXTS, claude: true, measured: null });
  assert.equal(r.measured, null, 'never shown as a count');
  assert.ok(Math.abs(r.about - 27_798) < 27_798 * 0.05, String(r.about));
  assert.deepEqual([r.parts.at(-1)!.tokens, r.parts.at(-1)!.how], [ENGINE_USUAL_TOKENS, 'usual']);
});

test('Codex, Antigravity, a local model: no number for the engine, and the total is Kriya’s own texts only', () => {
  const r = startupSize({ ...TEXTS, claude: false, last: 20_000, measured: null });
  assert.deepEqual([r.parts.at(-1)!.tokens, r.parts.at(-1)!.how], [null, 'unknown']);
  assert.equal(r.about, r.parts.slice(0, -1).reduce((n, p) => n + p.tokens!, 0));
});

test('the last counted conversation gives the engine’s part to the next estimate, per model; its first message is taken off', () => {
  const t0 = Date.parse('2026-12-29T10:00:00Z');
  const note = (o: object = {}) => noteEngine({ model: 'opus', first: { tokens: 30_000, at: '2026-12-29T10:00:05Z' }, since: t0, texts: TEXTS, said: 0, ...o });
  assert.equal(lastEngine('opus'), null);
  assert.equal(note({ first: null }), false);
  assert.equal(note({ since: t0 + 60_000 }), false, 'a later turn of an older conversation');
  assert.equal(note({ first: { tokens: 100, at: '2026-12-29T10:00:05Z' } }), false, 'less than the texts: no number');
  assert.equal(lastEngine('opus'), null);
  assert.equal(note(), true);
  const n = lastEngine('opus')!;
  const r = startupSize({ ...TEXTS, claude: true, last: n, measured: null });
  assert.deepEqual([r.about, r.parts.at(-1)!.how, r.measured], [30_000, 'last', null]);
  assert.equal(lastEngine('sonnet'), null, 'another model has its own');
  assert.equal(note({ first: { tokens: 40_000, at: '2026-12-29T10:00:05Z' }, said: 35_000 }), true); // a summary after Compact
  assert.equal(lastEngine('opus'), n);
  fs.writeFileSync(path.join(HOME, 'state', 'startup-engine.json'), 'not json');
  assert.equal(lastEngine('opus'), null);
});
