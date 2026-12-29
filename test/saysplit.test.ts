import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// VOX1: where the spoken part of a reply ends (server/voice.ts splitSay).

process.env.UPA_HOME = tmpDir('kriya-saysplit-');
const { earlySay, splitSay } = await import('../server/voice.ts');
const { bus } = await import('../server/bus.ts');

const broken: [string, string, string, string][] = [
  ['wrapped in the middle of a sentence', 'SAY: The report is ready and it has three parts, the last one\nneeds your decision.\n\nThe parts: …', 'The report is ready and it has three parts, the last one needs your decision.', 'The parts: …'],
  ['wrapped after a comma, before a name', 'SAY: I asked Meera,\nRavi and Tom.\nThey answer today.', 'I asked Meera, Ravi and Tom.', 'They answer today.'],
  ['wrapped after "the"', 'SAY: It is on the\nKriya page.\n\nMore.', 'It is on the Kriya page.', 'More.'],
  ['over three lines', 'SAY: The build went through on every machine we have, and the\ntests passed too, but the\nupload waits for you.\nDetails below.', 'The build went through on every machine we have, and the tests passed too, but the upload waits for you.', 'Details below.'],
  ['Windows line ends', 'SAY: I asked Meera,\r\nand Tom.\r\n\r\nMore.', 'I asked Meera, and Tom.', 'More.'],
  ['nothing after it', 'SAY: I asked Meera,\nand Tom.', 'I asked Meera, and Tom.', 'I asked Meera, and Tom.'],
];
for (const [name, text, say, body] of broken) test(`goes on: ${name}`, () => assert.deepEqual(splitSay(text), { say, body }));

// One line, as before: the rest is never read aloud.
const oneLine: [string, string, string][] = [
  ['a blank line', 'Done.', '\n\nthe details follow'],
  ['the body right under it', 'All three are built.', '\nThe details: a, b, c.'],
  ['a full sentence, then a lower-case line', 'All three of them are built and tested on every machine now.', '\nnpm test: 40 passed'],
  ['no full stop, then a new sentence', 'All three of them are built and tested on every machine', '\nThe details: a, b, c.'],
  ['a short line without a full stop, then lower case', 'Done', '\nnpm test passed'],
  ['a comma, then a blank line', 'Two things,', '\n\nfirst this'],
  ['a comma, then a list', 'I changed these,', '\n- the button\n- the cards'],
  ['a comma, then a numbered list', 'I changed these,', '\n1. the button'],
  ['a comma, then a table', 'Here they are,', '\n| a | b |'],
  ['a comma, then code', 'Run this,', '\n```\nrm x\n```'],
  ['a comma, then a heading', 'Here it is,', '\n## the plan'],
  ['a comma, then a quote', 'They wrote,', '\n> no'],
  ['a comma, then a rule', 'Here it is,', '\n---\ntext'],
  ['a colon, then the body', 'Here is the plan:', '\nMonday we start.'],
  ['a sentence that ends in a quote', 'It says that the page “is not ready for the public yet.”', '\nmore'],
];
for (const [name, say, rest] of oneLine) test(`ends with its line: ${name}`, () => assert.deepEqual(splitSay(`SAY: ${say}${rest}`), { say, body: rest.trim() }));

test('no SAY line: nothing to read aloud; a long lower-case text is not read to its end', () => {
  assert.deepEqual(splitSay('Hello,\nthere.'), { say: null, body: 'Hello,\nthere.' });
  const { say, body } = splitSay('SAY: ' + Array(30).fill('this line never ends a sentence and it is long enough').join('\n'));
  assert.equal(say!.split('this line').length - 1, 5);
  assert.equal(body.split('\n').length, 25);
});

test('the line that is read aloud early is the same one', () => {
  const got: string[] = [];
  const on = (e: any) => e.type === 'say.early' && got.push(e.say);
  bus.on('event', on);
  earlySay('SAY: I asked Meera,\nRavi and Tom.\nThey answer today.', {});
  bus.off('event', on);
  assert.deepEqual(got, ['I asked Meera, Ravi and Tom.']);
});
