import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commonWords, correct, editDistance, mergeTerms, phoneticKey } from '../server/vocabfix.ts';

// The server-side correction pass on every transcript (custom vocabulary, launchpad Settings → Vocabulary).

const TERMS = [
  { term: 'Kriya', sounds: ['Kria', 'Discria'] },
  { term: 'Granite', sounds: ['Grenade'] },
  { term: 'Bright Path Academy', sounds: [] },
  { term: 'DGX Spark', sounds: ['dg x spark'] },
];

test('explicit "sounds like" variants become the term', () => {
  assert.equal(correct('open Discria settings', TERMS), 'open Kriya settings');
  assert.equal(correct('Open discria settings.', TERMS), 'Open Kriya settings.');
  assert.equal(correct('ask kria, then the Grenade model', TERMS), 'ask Kriya, then the Granite model');
  assert.equal(correct('restart the dg  x spark box', TERMS), 'restart the DGX Spark box');
});

test('variants only match whole words', () => {
  // (Kriay sounds like Kriya: the phonetic pass fixes it, below; an ending, Kriyas, and a longer word stay.)
  assert.equal(correct('Kriyas and Kriatown stay', TERMS), 'Kriyas and Kriatown stay');
  assert.equal(correct('a grenades launcher', TERMS), 'a grenades launcher');
});

test('near misses of multi-word terms are fixed, conservatively', () => {
  assert.equal(correct('post it for bright path academic today', TERMS), 'post it for Bright Path Academy today');
  assert.equal(correct('bright path academy', TERMS), 'Bright Path Academy');
  assert.equal(correct('the Bright Paths Academy logo', TERMS), 'the Bright Path Academy logo');
  // Too far away, or a different first letter: left alone.
  assert.equal(correct('a new skill academy', TERMS), 'a new skill academy');
  assert.equal(correct('true scale economy', TERMS), 'true scale economy');
  // A single word only by its sound (below), never a common word.
  assert.equal(correct('the granted slab', TERMS), 'the granted slab');
});

test('punctuation and the rest of the text are kept', () => {
  assert.equal(correct('Discria? Yes: "bright path akademy", (Grenade).', TERMS), 'Kriya? Yes: "Bright Path Academy", (Granite).');
  assert.equal(correct('', TERMS), '');
  assert.equal(correct('nothing to fix here', []), 'nothing to fix here');
});

test('merging company and personal words: one entry per term, variants joined', () => {
  const merged = mergeTerms([{ term: 'Kriya', sounds: ['Kria'] }], [{ term: 'kriya', sounds: ['Discria', 'kria'] }, { term: 'Spark', sounds: [] }]);
  assert.deepEqual(merged, [{ term: 'Kriya', sounds: ['Kria', 'Discria'] }, { term: 'Spark', sounds: [] }]);
});

test('edit distance', () => {
  assert.equal(editDistance('kitten', 'sitting'), 3);
  assert.equal(editDistance('', 'abc'), 3);
  assert.equal(editDistance('same', 'same'), 0);
});

// The phonetic pass (Kriya One's vocabulary, and every transcript): names the recogniser spells its own way.
const NAMES = [{ term: 'Kriya' }, { term: 'Manish' }, { term: 'Bright Path Academy' }, { term: 'Dropbox' }, { term: 'TSV' }, { term: 'Granite' }];

test('phonetic: a name spelt as it sounds becomes the name', () => {
  assert.equal(correct('Kreeya will remind you', NAMES), 'Kriya will remind you');
  assert.equal(correct('ask Kria and Creya', NAMES), 'ask Kriya and Kriya');
  assert.equal(correct('send Maneesh the link, and Mannish too', NAMES), 'send Manish the link, and Manish too');
  assert.equal(correct('the granit slab', NAMES), 'the Granite slab');
  assert.equal(correct('Kriay is here', NAMES), 'Kriya is here');
});

test('phonetic: the same letters split or in another case (drop box, T S V, tsv)', () => {
  assert.equal(correct('upload it to drop box now', NAMES), 'upload it to Dropbox now');
  assert.equal(correct('the T S V file and the tsv one', NAMES), 'the TSV file and the TSV one');
  assert.equal(correct('bright path academic', NAMES), 'Bright Path Academy');
});

test('phonetic: real words, endings and other names stay', () => {
  assert.equal(correct('a cry for help from Korea', NAMES), 'a cry for help from Korea');
  assert.equal(correct('Kriyas and Kriatown', NAMES), 'Kriyas and Kriatown');
  assert.equal(correct('I and she went', NAMES), 'I and she went');
  assert.equal(correct('the gum is on the table', NAMES), 'the gum is on the table');
  assert.equal(correct('nothing here', NAMES), 'nothing here');
});

test('phonetic key and the common words', () => {
  assert.deepEqual(['Kriya', 'Kreeya', 'Kria'].map(phoneticKey), ['kra', 'kra', 'kra']);
  assert.equal(phoneticKey('Dropbox'), phoneticKey('drop box'));
  assert.ok(commonWords().has('cry') && commonWords().has('the') && commonWords().size > 10000);
  assert.ok(!commonWords().has('kriya'));
});
