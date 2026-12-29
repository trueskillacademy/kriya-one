import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// MEMCAP1 item 7 (server/startupsize.ts): the start-up context per part; measured and estimated are told apart.

const HOME = tmpDir('kriya-startupsize-');
process.env.UPA_HOME = HOME;
const { firstUsage, startupSize } = await import('../server/startupsize.ts');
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
  const r = startupSize({ instructions: 18_000, own: 350, memory: 3500, skills: 1400, measured: { tokens: 25_000, at: null } });
  assert.equal(r.parts.reduce((n, p) => n + p.tokens, 0), 25_000);
  assert.deepEqual(r.parts.map((p) => [p.id, p.how]), [['instructions', 'estimated'], ['own', 'estimated'], ['memory', 'estimated'], ['skills', 'estimated'], ['engine', 'rest']]);
});

test('nothing measured (a new assistant, another engine), or texts grown since: a usual value, and it says so', () => {
  assert.equal(startupSize({ instructions: 18_000, own: 0, memory: 0, skills: null, measured: null }).parts.at(-1)!.how, 'usual');
  const grown = startupSize({ instructions: 18_000, own: 0, memory: 90_000, skills: 0, measured: { tokens: 20_000, at: null } });
  assert.equal(grown.parts.at(-1)!.how, 'usual');
  assert.ok(grown.parts.every((p) => p.tokens >= 0));
});
