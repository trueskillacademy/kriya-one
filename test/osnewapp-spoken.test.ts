import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
// @ts-expect-error a page's own script
import { textInto } from '../web/universe/newapp/spoken.js';

// Spoken words in a box that is typed in at the same time (web/universe/newapp/spoken.js), without a page.

function area(value = '', at = value.length) {
  const on = new Map<string, () => void>();
  const el: any = {
    value, selectionStart: at, selectionEnd: at, scrollTop: 0, scrollHeight: 0, clientHeight: 0,
    addEventListener: (k: string, f: () => void) => void on.set(k, f), removeEventListener: (k: string) => void on.delete(k), dispatchEvent: () => true,
    setRangeText(s: string, a: number, b: number) { el.value = el.value.slice(0, a) + s + el.value.slice(b); },
    setSelectionRange(a: number, b: number) { [el.selectionStart, el.selectionEnd] = [a, b]; },
    /** The person: `s` takes the place of [a, b). */
    type(s: string, a = el.selectionEnd, b = a) { el.setRangeText(s, a, b); el.setSelectionRange(a + s.length, a + s.length); on.get('input')?.(); },
    fire: (k: string) => on.get(k)?.(),
  };
  return el;
}

describe('spoken words in a text box', () => {
  test('part after part, live words first and the final ones in their place, with spaces between', () => {
    const el = area('Typed before.');
    const t = textInto(el);
    const a = t.piece();
    a.live('a list');
    assert.equal(el.value, 'Typed before. a list');
    a.live('a list for orders');
    a.end('A list for orders.');
    assert.equal(el.value, 'Typed before. A list for orders.');
    const b = t.piece();
    b.end('With a tick.');
    assert.equal(el.value, 'Typed before. A list for orders. With a tick.');
    assert.equal(el.selectionEnd, el.value.length, 'the cursor goes along');
  });
  test('at the cursor, in the middle; nothing that is selected is replaced', () => {
    const el = area('One three.', 3);
    textInto(el).piece().end('two');
    assert.equal(el.value, 'One two three.');
    const s = area('Keep this text');
    s.setSelectionRange(5, 9);
    textInto(s).piece().end('new');
    assert.equal(s.value, 'Keep this new text');
  });
  test('typed before and after the part while it is still being said: both stay', () => {
    const el = area('Start');
    const p = textInto(el).piece();
    p.live('hello wor');
    el.type('Oh. ', 0);
    el.type(' typed', el.value.length);
    p.end('hello world');
    assert.equal(el.value, 'Oh. Start hello world typed');
  });
  test('edited inside the part: the edit stays, and only the further words are added', () => {
    const el = area('');
    const p = textInto(el).piece();
    p.live('a list for all orders');
    el.type('EVERY', 11, 14);
    assert.equal(el.value, 'a list for EVERY orders');
    p.live('a list for all orders with a');
    p.end('a list for all orders with a tick');
    assert.equal(el.value, 'a list for EVERY orders with a tick');
  });
  test('all of it deleted while speaking: what was deleted does not come back', () => {
    const el = area('');
    const p = textInto(el).piece();
    p.live('wrong words');
    el.type('', 0, el.value.length);
    p.end('wrong words right ones');
    assert.equal(el.value, 'right ones');
  });
  test('a part that is written down later comes to its own place', () => {
    const el = area('');
    const t = textInto(el);
    const a = t.piece();
    a.live('first par');
    const b = t.piece();
    b.end('second part');
    a.end('first part, longer');
    assert.equal(el.value, 'first part, longer second part');
  });
  test('nothing came of it: what was shown stays; while a letter is being composed nothing moves', () => {
    const el = area('');
    const p = textInto(el).piece();
    p.live('kept');
    el.fire('compositionstart');
    p.live('kept words');
    assert.equal(el.value, 'kept');
    el.fire('compositionend');
    assert.equal(el.value, 'kept words');
    p.end('');
    assert.equal(el.value, 'kept words');
  });
});
