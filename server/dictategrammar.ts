// Secure dictation's grammar (docs/SECURE-DICTATION.md): what a person says, letter by letter, → the characters of a
// password or code. Deterministic and pure: no I/O, no logging. Words it can't place are returned apart (in order,
// with only their own words) for the local model (server/dictate.ts); the characters it did place never go there.
//
//   letters   "a", "bee", NATO ("alpha", "x-ray"), "A for apple" / "d as in delhi"; small unless "capital" / "cap" /
//             "upper" / "big" comes first ("small" / "lower" say it too); "caps on" … "caps off"
//   digits    "five", "digit five", "number five", "5", "1987", "twenty three", "five hundred", "two thousand twenty
//             six", "double seven", "triple zero", "oh" next to a digit; Hindi (ek, do, teen … das; एक दो तीन; १२३) and
//             Kannada (ondu, eradu, mooru … hattu; ಒಂದು ಎರಡು; ೧೨೩)
//   symbols   "at the rate" / "at sign" @, "underscore" _, "hash" #, "dot" ., "dash" -, … (SYMBOLS), "space"
//   fillers   "the", "letter", "then", "and", "um" … are dropped
//   fixes     "backspace", "scratch that", "delete" drop the last character

export type Piece = { kind: 'chars'; text: string } | { kind: 'unknown'; words: string[] };
export type Parsed = { pieces: Piece[]; unknown: { index: number; words: string[] }[] };

// ---------------------------------------------------------------- vocabulary

const NATO: Record<string, string> = {
  alpha: 'a', alfa: 'a', bravo: 'b', charlie: 'c', delta: 'd', echo: 'e', foxtrot: 'f', golf: 'g', hotel: 'h', india: 'i',
  juliet: 'j', juliett: 'j', kilo: 'k', lima: 'l', mike: 'm', november: 'n', oscar: 'o', papa: 'p', quebec: 'q',
  romeo: 'r', sierra: 's', tango: 't', uniform: 'u', victor: 'v', whiskey: 'w', whisky: 'w', xray: 'x', 'x-ray': 'x',
  'x ray': 'x', yankee: 'y', zulu: 'z',
};

// How letters are said by name (English and Indian English).
const LETTER_NAMES: Record<string, string> = {
  ay: 'a', bee: 'b', be: 'b', see: 'c', sea: 'c', cee: 'c', dee: 'd', ee: 'e', ef: 'f', eff: 'f', gee: 'g', jee: 'g',
  aitch: 'h', aych: 'h', haitch: 'h', etch: 'h', eye: 'i', jay: 'j', kay: 'k', el: 'l', ell: 'l', em: 'm', en: 'n',
  pee: 'p', pea: 'p', cue: 'q', queue: 'q', kyu: 'q', are: 'r', ar: 'r', es: 's', ess: 's', tee: 't', tea: 't',
  you: 'u', yu: 'u', vee: 'v', 'double u': 'w', 'double you': 'w', dubya: 'w', ex: 'x', why: 'y', wai: 'y',
  zed: 'z', zee: 'z', zet: 'z',
};

const SYMBOLS: [string, string[]][] = [
  ['@', ['at the rate of', 'at the rate', 'at rate', 'at sign', 'at symbol', 'at']],
  ['_', ['underscore', 'under score', 'low dash']],
  ['#', ['hash', 'hashtag', 'hash sign', 'hash key', 'pound', 'number sign']],
  ['.', ['dot', 'period', 'point', 'full stop', 'fullstop']],
  ['-', ['dash', 'hyphen', 'minus', 'minus sign']],
  ['+', ['plus', 'plus sign']],
  ['!', ['exclamation mark', 'exclamation point', 'exclamation', 'bang']],
  ['$', ['dollar', 'dollar sign']],
  ['%', ['percent', 'percentage', 'percent sign']],
  ['^', ['caret', 'carrot', 'hat']],
  ['&', ['ampersand', 'and sign', 'and symbol']],
  ['*', ['star', 'asterisk', 'asterix']],
  ['(', ['open bracket', 'opening bracket', 'open paren', 'open parenthesis', 'left bracket', 'left parenthesis']],
  [')', ['close bracket', 'closing bracket', 'close paren', 'close parenthesis', 'right bracket', 'right parenthesis']],
  ['[', ['open square bracket', 'left square bracket']],
  [']', ['close square bracket', 'right square bracket']],
  ['{', ['open curly bracket', 'open curly brace', 'open brace', 'left brace', 'left curly brace']],
  ['}', ['close curly bracket', 'close curly brace', 'close brace', 'right brace', 'right curly brace']],
  ['=', ['equals', 'equal to', 'equal', 'equals sign']],
  ['/', ['slash', 'forward slash', 'stroke']],
  ['\\', ['backslash', 'back slash']],
  [':', ['colon']],
  [';', ['semicolon', 'semi colon']],
  [',', ['comma']],
  ['?', ['question mark']],
  ['~', ['tilde']],
  ['`', ['backtick', 'back tick', 'grave']],
  ['|', ['pipe', 'vertical bar']],
  ['<', ['less than']],
  ['>', ['greater than']],
  ['"', ['double quote', 'quote', 'quotes']],
  ["'", ['single quote', 'apostrophe']],
  [' ', ['space']],
];
const SYMBOL_OF = new Map<string, string>(SYMBOLS.flatMap(([c, names]) => names.map((n) => [n, c] as [string, string])));
const SYMBOL_NAME = new Map<string, string>(SYMBOLS.map(([c, names]) => [c, c === '@' ? 'at sign' : names[0]!]));
const RAW_SYMBOLS = new Set(SYMBOLS.map(([c]) => c).filter((c) => c !== ' '));

// English numbers.
const UNITS: Record<string, number> = { zero: 0, nought: 0, naught: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };
const TEENS: Record<string, number> = { ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };

// Hindi and Kannada number words (Latin spellings as recognisers write them, and the scripts): one value each.
const INDIAN: Record<string, number> = {
  // Hindi
  shunya: 0, shoonya: 0, sunya: 0, sifar: 0, ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, pach: 5,
  chhe: 6, chhah: 6, che: 6, chah: 6, cheh: 6, saat: 7, sat: 7, aath: 8, aat: 8, nau: 9, das: 10, dus: 10,
  gyarah: 11, gyara: 11, barah: 12, bara: 12, terah: 13, tera: 13, chaudah: 14, chauda: 14, pandrah: 15, pandra: 15,
  solah: 16, sola: 16, satrah: 17, satra: 17, atharah: 18, athara: 18, unnis: 19, unees: 19, bees: 20, bis: 20,
  'शून्य': 0, 'एक': 1, 'दो': 2, 'तीन': 3, 'चार': 4, 'पांच': 5, 'पाँच': 5, 'छह': 6, 'छः': 6, 'छे': 6, 'सात': 7, 'आठ': 8,
  'नौ': 9, 'दस': 10,
  // Kannada
  sonne: 0, sonnay: 0, ondu: 1, eradu: 2, yeradu: 2, mooru: 3, muru: 3, naalku: 4, nalku: 4, aidu: 5, aydu: 5,
  aaru: 6, aru: 6, elu: 7, yelu: 7, eelu: 7, entu: 8, yentu: 8, ombattu: 9, ombhattu: 9, hattu: 10,
  hannondu: 11, hanneradu: 12, hadimooru: 13, hadinalku: 14, hadinaidu: 15, hadinaaru: 16, hadinaru: 16, hadinelu: 17,
  hadinentu: 18, hattombattu: 19, ippattu: 20,
  'ಸೊನ್ನೆ': 0, 'ಒಂದು': 1, 'ಎರಡು': 2, 'ಮೂರು': 3, 'ನಾಲ್ಕು': 4, 'ಐದು': 5, 'ಆರು': 6, 'ಏಳು': 7, 'ಎಂಟು': 8, 'ಒಂಬತ್ತು': 9,
  'ಹತ್ತು': 10,
};

const UPPER = new Set(['capital', 'cap', 'caps', 'upper', 'uppercase', 'upper case', 'big', 'capital letter']);
const LOWER = new Set(['small', 'lower', 'lowercase', 'lower case', 'small letter']);
const REPEAT: Record<string, number> = { double: 2, triple: 3, treble: 3, quadruple: 4 };
const DIGIT_PREFIX = new Set(['digit', 'number', 'numeral']);
const FILLERS = new Set(['the', 'a letter', 'letter', 'then', 'and', 'next', 'followed by', 'um', 'umm', 'uh', 'uhh', 'er', 'hmm', 'okay', 'ok', 'symbol', 'character', 'is', 'my', 'password', 'code']);
const UNDO = new Set(['backspace', 'back space', 'scratch that', 'delete', 'delete that', 'undo', 'oops']);

// Longest phrase first, up to 4 words.
const PHRASES = new Set<string>([...Object.keys(NATO), ...Object.keys(LETTER_NAMES), ...SYMBOL_OF.keys(), ...UPPER, ...LOWER, ...FILLERS, ...UNDO, 'caps on', 'caps lock on', 'caps lock', 'all caps', 'caps off', 'caps lock off']);
const MAX_PHRASE = 4;

// ---------------------------------------------------------------- words

const SCRIPT_DIGITS: [number, number][] = [
  [0x0966, 0x096f], // Devanagari ०-९
  [0x0ce6, 0x0cef], // Kannada ೦-೯
];
function asciiDigits(s: string) {
  return s.replace(/[०-९೦-೯]/g, (c) => {
    const cp = c.codePointAt(0)!;
    for (const [lo] of SCRIPT_DIGITS) if (cp >= lo && cp <= lo + 9) return String(cp - lo);
    return c;
  });
}

/** The words of a take: lower case, script digits as 0-9, punctuation glued to a word dropped, "x-ray" kept. */
export function words(text: string): string[] {
  const s = asciiDigits(String(text ?? '').normalize('NFKC')).toLowerCase();
  const out: string[] = [];
  for (let w of s.split(/\s+/)) {
    if (!w) continue;
    if (w.length > 1) w = w.replace(/^[.,!?;:"']+|[.,!?;:"']+$/g, '');
    if (!w) continue;
    // twenty-three → twenty three (x-ray stays one word, NATO has it).
    if (/^[a-z]+-[a-z]+$/.test(w) && !NATO[w]) out.push(...w.split('-'));
    else out.push(w);
  }
  return out;
}

const isLetter = (w: string) => /^[a-z]$/.test(w);
const isDigits = (w: string) => /^[0-9]+$/.test(w);
const numberWord = (w: string | undefined) => !!w && (w in UNITS || w in TEENS || w in TENS || w in INDIAN || isDigits(w) || w === 'oh');

/** A letter from one word or phrase (a, bee, alpha), else null. */
function letterOf(p: string): string | null {
  if (isLetter(p)) return p;
  return NATO[p] ?? LETTER_NAMES[p] ?? null;
}

/** An English number starting at i (twenty three, five hundred, two thousand twenty six): [digits, words used]. */
function englishNumber(w: string[], i: number): [string, number] | null {
  const sub100 = (j: number): [number, number] | null => {
    const a = w[j];
    if (!a) return null;
    if (a in TENS) {
      const b = w[j + 1];
      if (b && b in UNITS && UNITS[b]! > 0) return [TENS[a]! + UNITS[b]!, 2];
      return [TENS[a]!, 1];
    }
    if (a in TEENS) return [TEENS[a]!, 1];
    if (a in UNITS) return [UNITS[a]!, 1];
    return null;
  };
  const sub1000 = (j: number): [number, number] | null => {
    const s = sub100(j);
    if (!s) return null;
    if (w[j + s[1]] !== 'hundred') return s;
    let n = s[0] * 100;
    let used = s[1] + 1;
    const and = w[j + used] === 'and' ? 1 : 0;
    const rest = sub100(j + used + and);
    if (rest) ((n += rest[0]), (used += and + rest[1]));
    return [n, used];
  };
  const first = sub1000(i);
  if (!first) return null;
  if (w[i + first[1]] !== 'thousand') return [String(first[0]), first[1]];
  let n = first[0] * 1000;
  let used = first[1] + 1;
  const and = w[i + used] === 'and' ? 1 : 0;
  const rest = sub1000(i + used + and);
  if (rest) ((n += rest[0]), (used += and + rest[1]));
  return [String(n), used];
}

// ---------------------------------------------------------------- the parser

export function parse(text: string): Parsed {
  const w = words(text);
  const pieces: Piece[] = [];
  let caseNext: 'upper' | 'lower' | null = null;
  let capsLock = false;
  let repeat = 1;

  const lastPiece = () => pieces[pieces.length - 1];
  const emit = (unit: string, isAlpha: boolean) => {
    let s = unit;
    if (isAlpha) s = caseNext === 'upper' || (capsLock && caseNext !== 'lower') ? s.toUpperCase() : s.toLowerCase();
    s = s.repeat(repeat);
    caseNext = null;
    repeat = 1;
    const last = lastPiece();
    if (last?.kind === 'chars') last.text += s;
    else pieces.push({ kind: 'chars', text: s });
  };
  const unknown = (word: string) => {
    caseNext = null;
    repeat = 1;
    const last = lastPiece();
    if (last?.kind === 'unknown') last.words.push(word);
    else pieces.push({ kind: 'unknown', words: [word] });
  };
  const undo = () => {
    const last = lastPiece();
    if (!last) return;
    if (last.kind === 'unknown') last.words.pop();
    else last.text = last.text.slice(0, -1);
    if ((last.kind === 'unknown' && !last.words.length) || (last.kind === 'chars' && !last.text)) pieces.pop();
  };
  const lastChar = () => {
    const last = lastPiece();
    return last?.kind === 'chars' ? last.text.slice(-1) : '';
  };

  let i = 0;
  while (i < w.length) {
    const word = w[i]!;
    // "a for apple", "capital b for ball", "d as in delhi": the letter, checked against the word's first letter.
    const L = letterOf(word);
    if (L) {
      const k = w[i + 1] === 'for' ? 2 : w[i + 1] === 'as' && w[i + 2] === 'in' ? 3 : 0;
      const example = k ? w[i + k] : undefined;
      if (example && example[0] === L && example.length > 1) {
        emit(L, true);
        i += k + 1;
        continue;
      }
    }
    // The longest phrase here.
    let phrase = '';
    let n = 0;
    for (let len = Math.min(MAX_PHRASE, w.length - i); len >= 1; len--) {
      const p = w.slice(i, i + len).join(' ');
      if (PHRASES.has(p)) {
        phrase = p;
        n = len;
        break;
      }
    }
    // "double u" / "double you" is w, but "double" + a letter or digit repeats it.
    if (phrase && n === 1 && REPEAT[word] && w[i + 1]) phrase = '';
    if (phrase) {
      i += n;
      if (UNDO.has(phrase)) undo();
      else if (phrase === 'caps on' || phrase === 'caps lock on' || phrase === 'caps lock' || phrase === 'all caps') capsLock = true;
      else if (phrase === 'caps off' || phrase === 'caps lock off') capsLock = false;
      else if (UPPER.has(phrase)) caseNext = 'upper';
      else if (LOWER.has(phrase)) caseNext = 'lower';
      else if (FILLERS.has(phrase)) {
        // "number" etc. are prefixes (DIGIT_PREFIX), not here; a filler is just dropped.
      } else if (SYMBOL_OF.has(phrase)) emit(SYMBOL_OF.get(phrase)!, false);
      else {
        const l = letterOf(phrase);
        if (l) emit(l, true);
      }
      continue;
    }
    if (REPEAT[word]) {
      repeat = REPEAT[word]!;
      i++;
      continue;
    }
    if (DIGIT_PREFIX.has(word) && numberWord(w[i + 1])) {
      i++;
      continue;
    }
    // "oh": zero next to digits (one oh one, double oh seven), else the letter o.
    if (word === 'oh') {
      const prevDigit = /[0-9]/.test(lastChar());
      const nextDigit = numberWord(w[i + 1]) && w[i + 1] !== 'oh';
      emit(prevDigit || nextDigit ? '0' : 'o', !(prevDigit || nextDigit));
      i++;
      continue;
    }
    const num = englishNumber(w, i);
    if (num) {
      emit(num[0], false);
      i += num[1];
      continue;
    }
    if (word in INDIAN) {
      emit(String(INDIAN[word]), false);
      i++;
      continue;
    }
    if (isDigits(word)) {
      emit(word, false);
      i++;
      continue;
    }
    if (isLetter(word)) {
      emit(word, true);
      i++;
      continue;
    }
    if (word.length === 1 && RAW_SYMBOLS.has(word)) {
      emit(word, false);
      i++;
      continue;
    }
    unknown(word);
    i++;
  }
  const unknownList = pieces.flatMap((p, index) => (p.kind === 'unknown' ? [{ index, words: p.words }] : []));
  return { pieces, unknown: unknownList };
}

/** The value: the resolved pieces in order, each unknown piece replaced by `fills` (in the order of `unknown`). */
export function resolved(p: Parsed, fills: string[] = []): string {
  let k = 0;
  return p.pieces.map((x) => (x.kind === 'chars' ? x.text : (fills[k++] ?? ''))).join('');
}

// ---------------------------------------------------------------- commands, preview, read-back

const COMMANDS: Record<string, 'enter' | 'again' | 'cancel' | 'readback'> = {
  enter: 'enter', 'type it': 'enter', 'type it in': 'enter', submit: 'enter', 'okay enter': 'enter', 'ok enter': 'enter', done: 'enter',
  again: 'again', 'start again': 'again', 'try again': 'again', redo: 'again', retry: 'again', 'once more': 'again',
  cancel: 'cancel', stop: 'cancel', 'never mind': 'cancel', nevermind: 'cancel',
  'read back': 'readback', 'read it back': 'readback', 'read it': 'readback', repeat: 'readback',
};

/** A take that is only a command ("enter", "again", "cancel", "read it back"), else null. */
export function command(text: string): 'enter' | 'again' | 'cancel' | 'readback' | null {
  return COMMANDS[words(text).join(' ')] ?? null;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The masked preview: how many characters of each kind, never which. */
export function describe(value: string): string {
  const chars = [...value];
  if (!chars.length) return 'nothing yet';
  let cap = 0, small = 0, digit = 0, space = 0, sym = 0;
  for (const c of chars) {
    if (/[A-Z]/.test(c)) cap++;
    else if (/[a-z]/.test(c)) small++;
    else if (/[0-9]/.test(c)) digit++;
    else if (c === ' ') space++;
    else sym++;
  }
  const parts = [
    cap && plural(cap, 'capital', 'capitals'),
    small && plural(small, 'small letter', 'small letters'),
    digit && plural(digit, 'digit', 'digits'),
    sym && plural(sym, 'symbol', 'symbols'),
    space && plural(space, 'space', 'spaces'),
  ].filter(Boolean);
  return `${plural(chars.length, 'character', 'characters')}: ${parts.join(', ')}`;
}

/** The value spelled for a read-back in the earpiece: "capital A, small b, digit 3, at sign". */
export function spellOut(value: string): string {
  return [...value]
    .map((c) => {
      if (/[A-Z]/.test(c)) return `capital ${c}`;
      if (/[a-z]/.test(c)) return `small ${c}`;
      if (/[0-9]/.test(c)) return `digit ${c}`;
      return SYMBOL_NAME.get(c) ?? `symbol ${c}`;
    })
    .join(', ');
}
