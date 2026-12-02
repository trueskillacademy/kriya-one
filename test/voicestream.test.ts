import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

// Low-latency spoken replies (B1): the first chunk of a reply is a clause, not a whole sentence, on both engines
// (web/browservoicelib.js speechChunks for the voice in the browser, server/voice.ts ttsParts for the speech server),
// and a reply's SAY line goes out on the bus as soon as the transcript has it (voice.ts earlySay → 'say.early').

process.env.UPA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-voicestream-'));
const lib = await import('../web/browservoicelib.js');
const voice = await import('../server/voice.ts');
const { bus } = await import('../server/bus.ts');

const SAMPLES = [
  'Done.',
  'Done, I moved the meeting with Priya to Thursday at three, and I sent her a note saying why.',
  'I checked the three invoices you forwarded, and two of them were already paid last week, so I only queued the one from the print shop. It is for four hundred dollars.',
  'The weekly report is on the canvas: sales are up eight percent on last week, mostly from the new bakery line.',
  'Supercalifragilisticexpialidocious words without any break at all just keep going on forever here, until the end',
  'Short; then a much longer second clause that goes on for quite a while before it ends somewhere.',
  'I have — after a long look at all the numbers you sent me this morning — found the mistake.',
];

test('firstClause: the server and the browser cut the same way', () => {
  for (const s of SAMPLES) assert.deepEqual(voice.firstClause(s), lib.firstClause(s), s);
});

test('a long first sentence is cut at a clause between 16 and 70 characters; a short one stays whole', () => {
  assert.deepEqual(lib.firstClause('Done.'), ['Done.']);
  assert.deepEqual(lib.firstClause(SAMPLES[1]), ['Done, I moved the meeting with Priya to Thursday at three,', 'and I sent her a note saying why.']);
  // "Done," is too short to stand alone: the cut is the next clause.
  assert.ok(lib.firstClause(SAMPLES[1])[0].length >= 16);
  // No clause in range: whole.
  assert.deepEqual(lib.firstClause(SAMPLES[4]), [SAMPLES[4]]);
  // A break too early ("I have —") is skipped; with none up to 70 characters, the first one up to 112 (1.6 × 70).
  assert.deepEqual(lib.firstClause(SAMPLES[6]), ['I have — after a long look at all the numbers you sent me this morning —', 'found the mistake.']);
  // After a semicolon: there.
  assert.deepEqual(lib.firstClause(SAMPLES[5]), [SAMPLES[5]]); // "Short;" is under 16 characters, and "a while" is no clause
  assert.deepEqual(lib.firstClause('The meeting with the whole team is moved to Thursday; nobody objected to it.'), ['The meeting with the whole team is moved to Thursday;', 'nobody objected to it.']);
  for (const s of SAMPLES) {
    const [head, ...rest] = lib.firstClause(s);
    assert.ok(head.length <= 112 || rest.length === 0, `${s} → ${head}`);
    assert.equal([head, ...rest].join(' ').replace(/\s+/g, ' '), s.replace(/\s+/g, ' '), 'nothing lost');
  }
});

test('speechChunks: the clause first, then whole sentences (the rest of the reply as before)', () => {
  const chunks = lib.speechChunks(SAMPLES[2]);
  assert.deepEqual(chunks, ['I checked the three invoices you forwarded,', 'and two of them were already paid last week, so I only queued the one from the print shop.', 'It is for four hundred dollars.']);
  assert.deepEqual(chunks.slice(1).join(' '), lib.splitSentences(SAMPLES[2]).join(' ').slice(chunks[0].length + 1));
  assert.deepEqual(lib.speechChunks(''), []);
  assert.deepEqual(lib.speechChunks('Done.'), ['Done.']);
});

test("ttsParts (the speech server's parts): the first one is the clause too", () => {
  const parts = voice.ttsParts(`**Note:** ${SAMPLES[2]}`);
  assert.equal(parts[0], 'Note: I checked the three invoices you forwarded,');
  assert.ok(parts.length >= 3);
  assert.deepEqual(voice.ttsParts('Done.'), ['Done.']);
});

test("earlySay: a text block with a SAY line goes out on the bus ('say.early') with the turn's class; one without doesn't", () => {
  const seen: any[] = [];
  const on = (e: any) => e.type === 'say.early' && seen.push(e);
  bus.on('event', on);
  try {
    assert.equal(voice.earlySay('SAY: Moved it to Thursday.\n\nThe details: …', { origin: ['panel:abc'] }), 'Moved it to Thursday.');
    assert.equal(voice.earlySay('Let me look at the calendar first.', { origin: ['panel:abc'] }), null);
  } finally {
    bus.off('event', on);
  }
  assert.deepEqual(seen, [{ type: 'say.early', say: 'Moved it to Thursday.', meta: { origin: ['panel:abc'] } }]);
});
