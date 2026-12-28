import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withoutThinking, withoutThinkingIn } from '../server/thinktext.ts';
// @ts-ignore plain JS
import { ThinkingFilter } from '../sdk/js/kriya.mjs';

// A thinking model's thoughts are not for the app (server/thinktext.ts; the client's ThinkingFilter does it for text that
// comes in pieces).

const CASES: [string, string][] = [
  ['<think>Hmm, नमस्ते or नमस्कार?</think>\n\nनमस्ते', 'नमस्ते'],
  ['<think>a\nb</think>one <think>c</think>two', 'one two'],
  ['<THINKING>a</Thinking > yes', 'yes'],
  ['The template opened it.</think>\nनमस्ते', 'नमस्ते'],
  ['Answer first. <think>cut off in the middle', 'Answer first.'],
  ['<think>only thoughts</think>', ''],
  ['<think></think>\n\nनमस्ते', 'नमस्ते'],
];
const PLAIN = ['नमस्ते', ' keeps  its spaces \n', 'a < b and c > d', 'I think <b>so</b>', '<thinker>', ''];

test('thoughts are taken out of a whole answer; everything else stays as it is', () => {
  for (const [from, to] of CASES) assert.equal(withoutThinking(from), to, from);
  for (const s of PLAIN) assert.equal(withoutThinking(s), s);
  assert.deepEqual(withoutThinkingIn({ text: '<think>x</think>hello', n: 1, l: ['a</think>b', null, { t: true }] }), { text: 'hello', n: 1, l: ['b', null, { t: true }] });
});

test('in pieces, cut anywhere: no thought and no part of a tag ever gets out', () => {
  for (const [from, to] of [...CASES.filter(([f]) => !f.startsWith('The template')), ...PLAIN.map((s) => [s, s] as [string, string])]) for (let size = 1; size <= from.length + 1; size++) {
    const f = new ThinkingFilter();
    let out = '';
    for (let i = 0; i < from.length; i += size) {
      out += f.push(from.slice(i, i + size));
      if (to !== from) assert.doesNotMatch(out, /<\/?t|Hmm|cut off|only thoughts/i, `${from} by ${size}`);
    }
    assert.equal((out + f.end()).trim(), to.trim(), `${from} by ${size}`);
  }
});
