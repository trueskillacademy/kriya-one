import assert from 'node:assert/strict';
import { test } from 'node:test';
import { command, describe, parse, resolved, spellOut } from '../server/dictategrammar.ts';

// The deterministic grammar of secure dictation (server/dictategrammar.ts): what a person says → the characters.

const say = (t: string) => {
  const r = parse(t);
  assert.equal(r.unknown.length, 0, `“${t}” left unknown words: ${JSON.stringify(r.unknown)}`);
  return resolved(r);
};

test('letters: bare letters are small, capital / small say the case, letter names and NATO words', () => {
  assert.equal(say('a b c'), 'abc');
  assert.equal(say('capital A small b'), 'Ab');
  assert.equal(say('cap p upper q uppercase r big s'), 'PQRS');
  assert.equal(say('alpha bravo charlie'), 'abc');
  assert.equal(say('capital alpha capital zulu x-ray x ray xray'), 'AZxxx');
  assert.equal(say('juliett juliet whisky whiskey'), 'jjww');
  assert.equal(say('bee see dee ee eff gee aitch jay kay el em en pee cue are ess tee you vee ex why zed zee'), 'bcdefghjklmnpqrstuvxyzz');
  assert.equal(say('double u double you'), 'ww');
  assert.equal(say('letter k letter capital m'), 'kM');
});

test('Indian English: "A for apple", "capital B for ball", "at the rate", zed, aitch', () => {
  assert.equal(say('a for apple b for ball'), 'ab');
  assert.equal(say('capital c for cat'), 'C');
  assert.equal(say('d as in delhi'), 'd');
  assert.equal(say('rahul at the rate gmail dot com'.replace('rahul', 'r a h u l').replace('gmail', 'g m a i l').replace('com', 'c o m')), 'rahul@gmail.com');
  assert.equal(say('at the rate of'), '@');
  assert.equal(say('zed aitch'), 'zh');
});

test('digits: words, numerals, "digit five", double / triple, compound numbers, oh next to digits', () => {
  assert.equal(say('one two three four five six seven eight nine zero'), '1234567890');
  assert.equal(say('digit five number six'), '56');
  assert.equal(say('double seven triple zero'), '77000');
  assert.equal(say('quadruple one'), '1111');
  assert.equal(say('double capital a'), 'AA');
  assert.equal(say('2 0 2 6'), '2026');
  assert.equal(say('1987'), '1987');
  assert.equal(say('twenty three'), '23');
  assert.equal(say('twenty-three nineteen ninety'), '231990');
  assert.equal(say('ten eleven twelve'), '101112');
  assert.equal(say('five hundred'), '500');
  assert.equal(say('two thousand twenty six'), '2026');
  assert.equal(say('nought'), '0');
  assert.equal(say('one oh one'), '101');
  assert.equal(say('oh'), 'o');
  assert.equal(say('double oh seven'), '007');
});

test('symbols: names and phrases', () => {
  assert.equal(say('underscore hash dot dash'), '_#.-');
  assert.equal(say('at sign plus exclamation mark dollar percent caret ampersand star'), '@+!$%^&*');
  assert.equal(say('open bracket close bracket open square bracket close square bracket open curly brace close curly brace'), '()[]{}');
  assert.equal(say('equals slash backslash colon semicolon comma question mark tilde backtick pipe'), '=/\\:;,?~`|');
  assert.equal(say('less than greater than double quote single quote apostrophe space'), '<>"\'\' ');
  assert.equal(say('hyphen full stop period point minus hashtag under score'), '-...-#_');
  assert.equal(say('@ # _'), '@#_');
});

test('Hindi number words (Latin and Devanagari) and digits', () => {
  assert.equal(say('ek do teen char paanch chhe saat aath nau shunya'), '1234567890');
  assert.equal(say('chaar panch chah das'), '45610');
  assert.equal(say('एक दो तीन चार पांच छह सात आठ नौ शून्य'), '1234567890');
  assert.equal(say('पाँच'), '5');
  assert.equal(say('१२३'), '123');
  assert.equal(say('gyarah barah bees'), '111220');
});

test('Kannada number words (Latin and Kannada script) and digits', () => {
  assert.equal(say('ondu eradu mooru naalku aidu aaru elu entu ombattu sonne'), '1234567890');
  assert.equal(say('nalku muru yelu yentu hattu'), '437810');
  assert.equal(say('ಒಂದು ಎರಡು ಮೂರು ನಾಲ್ಕು ಐದು ಆರು ಏಳು ಎಂಟು ಒಂಬತ್ತು ಸೊನ್ನೆ'), '1234567890');
  assert.equal(say('೪೫೬'), '456');
  assert.equal(say('double ondu'), '11');
});

test('mixed passwords, fillers, caps lock and corrections', () => {
  assert.equal(say('capital P a s s digit one two three at the rate'), 'Pass123@');
  assert.equal(say('um the letter capital K then underscore and nine'), 'K_9');
  assert.equal(say('caps on a b caps off c'), 'ABc');
  assert.equal(say('a b c backspace d'), 'abd');
  assert.equal(say('a b scratch that c'), 'ac');
  assert.equal(say('Capital T, small r, digit 7.'), 'Tr7');
});

test('unknown words are kept apart, in order, for the local model; resolved parts never in them', () => {
  const r = parse('capital A banana seven to b');
  assert.deepEqual(r.unknown.map((u) => u.words), [['banana'], ['to']]);
  // Each piece is either resolved characters or unknown words: the value is pieced back in order.
  assert.deepEqual(r.pieces.map((p) => (p.kind === 'chars' ? p.text : `?${p.words.join(' ')}`)), ['A', '?banana', '7', '?to', 'b']);
  assert.equal(resolved(r, ['', '2']), 'A72b');
  // Nothing of the resolved parts is in the unknown words.
  for (const u of r.unknown) for (const w of u.words) assert.ok(!['A', '7', 'b'].includes(w));
});

test('commands: a take that is only "enter", "again", "cancel" or "read it back"', () => {
  assert.equal(command('Enter'), 'enter');
  assert.equal(command('enter.'), 'enter');
  assert.equal(command('type it'), 'enter');
  assert.equal(command('again'), 'again');
  assert.equal(command('start again'), 'again');
  assert.equal(command('cancel'), 'cancel');
  assert.equal(command('read it back'), 'readback');
  assert.equal(command('a b c'), null);
  assert.equal(command('enter a'), null);
});

test('the masked preview counts kinds, never shows characters', () => {
  assert.equal(describe('Ab3xY9#k1Lq'), '11 characters: 3 capitals, 4 small letters, 3 digits, 1 symbol');
  assert.equal(describe('123456'), '6 characters: 6 digits');
  assert.equal(describe('A'), '1 character: 1 capital');
  assert.equal(describe('a b'), '3 characters: 2 small letters, 1 space');
  assert.equal(describe('@@'), '2 characters: 2 symbols');
  assert.equal(describe(''), 'nothing yet');
});

test('the read-back spells each character unambiguously', () => {
  assert.equal(spellOut('Ab3@_'), 'capital A, small b, digit 3, at sign, underscore');
  assert.equal(spellOut(' .'), 'space, dot');
});
