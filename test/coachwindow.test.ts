import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';

// MEET-CARDS1 (0.5.9), the Meeting Coach's cards without a DOM (web/coach/cardslib.js): the default layout, what the
// editor may save, the names hidden in what is sent, what a `cards` message changes (only the cards it names, never an
// older update over a newer one), the words for "how old", and the names that can change during a meeting.

const REPO = path.resolve(import.meta.dirname, '..');
const load = (f: string) => import(pathToFileURL(path.join(REPO, 'web', 'coach', f)).href);
const c = await load('cardslib.js');
const cl = await load('coachlib.js');

describe('MEET-CARDS1 the layout', () => {
  test('the default: next, terms, careful; the fourth is facts and follow-ups; every card is valid', () => {
    const three = c.defaultLayout();
    assert.equal(three.v, 1);
    assert.equal(three.count, 3);
    assert.deepEqual(three.cards.map((x: any) => [x.id, x.title, x.icon]), [['c1', 'Say or ask next', 'chat'], ['c2', 'Terms explained', 'book'], ['c3', 'Be careful', 'shield']]);
    const four = c.defaultLayout(4);
    assert.deepEqual([four.count, four.cards[3].id, four.cards[3].title, four.cards[3].icon], [4, 'c4', 'Facts and follow-ups', 'list']);
    assert.deepEqual(c.checkLayout(four), []);
    three.cards[0].title = 'changed';
    assert.equal(c.defaultLayout().cards[0].title, 'Say or ask next', 'a fresh copy each time');
  });

  test('3 ↔ 4 cards: the added card has a free id; order and ids survive a move', () => {
    const l = c.defaultLayout();
    const moved = c.moveCard(l, 0, 1);
    assert.deepEqual(moved.cards.map((x: any) => x.id), ['c2', 'c1', 'c3']);
    assert.deepEqual(c.moveCard(l, 0, -1).cards.map((x: any) => x.id), ['c1', 'c2', 'c3'], 'the first cannot go further');
    const four = c.setCount(moved, 4);
    assert.deepEqual(four.cards.map((x: any) => x.id), ['c2', 'c1', 'c3', 'c4']);
    const three = c.setCount(c.moveCard(four, 3, -3), 3);
    assert.equal(three.count, 3);
    assert.deepEqual(three.cards.map((x: any) => x.id), ['c4', 'c2', 'c1'], 'the last one goes');
    assert.deepEqual(c.setCount(three, 4).cards.map((x: any) => x.id), ['c4', 'c2', 'c1', 'c3']);
  });

  test('checkLayout says in plain words what is missing, per card', () => {
    const l = c.defaultLayout();
    l.cards[0].title = ' ';
    l.cards[1].instruction = '';
    l.cards[2].instruction = 'x'.repeat(1001);
    const e = c.checkLayout(l);
    assert.deepEqual(e.map((x: any) => [x.id, x.field]), [['c1', 'title'], ['c2', 'instruction'], ['c3', 'instruction']]);
    for (const x of e) assert.ok(x.text.length < 90, x.text);
  });

  test('cleanLayout: a broken or foreign layout becomes a valid one (caps, unknown sources, double ids)', () => {
    assert.deepEqual(c.cleanLayout(null), c.defaultLayout());
    const l = c.cleanLayout({ v: 1, count: 3, cards: [
      { id: 'c1', title: 'T'.repeat(60), icon: 'No Good!', instruction: 'a', every: 7, sources: [{ type: 'pack' }, { type: 'pack' }, { type: 'file' }, { type: 'url', path: 'x' }, { type: 'file', path: '/a.md' }, { type: 'folder', path: '/b' }, { type: 'master' }] },
      { id: 'c1', title: 'b', icon: 'rocket', instruction: 'b', every: 5, sources: [] }] });
    assert.equal(l.cards.length, 3);
    assert.equal(new Set(l.cards.map((x: any) => x.id)).size, 3);
    assert.equal(l.cards[0].title.length, 40);
    assert.equal(l.cards[0].icon, 'list');
    assert.equal(l.cards[0].every, 'update');
    assert.deepEqual(l.cards[0].sources, [{ type: 'pack' }, { type: 'file', path: '/a.md' }, { type: 'folder', path: '/b' }, { type: 'master' }]);
    assert.equal(l.cards[1].icon, 'rocket', 'an icon of a newer version is kept');
    assert.equal(c.iconFor('rocket'), c.iconFor('list'), 'and drawn as a list');
  });

  test('names are hidden in the titles and instructions sent, never in paths; the saved layout keeps the words', () => {
    const l = c.defaultLayout();
    l.cards[0].instruction = 'What Ravi needs';
    l.cards[0].title = 'Ravi';
    l.cards[0].sources = [{ type: 'file', path: '/home/me/Ravi.md' }];
    const out = c.eachText(l, (s: string) => cl.deidentify(s, cl.tagMap(['Ravi'])));
    assert.equal(out.cards[0].instruction, 'What [Person A] needs');
    assert.equal(out.cards[0].title, '[Person A]');
    assert.equal(out.cards[0].sources[0].path, '/home/me/Ravi.md');
    assert.equal(l.cards[0].title, 'Ravi');
  });

  test('changedCards: only a card whose title, instruction or sources changed starts again; a move or an icon does not', () => {
    const a = c.defaultLayout(4);
    const b = c.moveCard(a, 0, 1);
    b.cards[0] = { ...b.cards[0], icon: 'star' };
    b.cards[2] = { ...b.cards[2], instruction: 'Something else' };
    assert.deepEqual(c.changedCards(a, b), ['c3']);
  });

  test('the examples include the three the user gave', () => {
    const all = c.EXAMPLES.map((x: any) => x.text).join('\n');
    assert.match(all, /file/i);
    assert.match(all, /term/i);
    assert.match(all, /careful/i);
  });
});

describe('MEET-CARDS1 a cards message', () => {
  const NOW = Date.parse('2026-12-24T10:00:00Z');
  const at = (s: number) => new Date(NOW - s * 1000).toISOString();
  const same = (s: string) => s;

  test('only the cards it names change; new items are marked, kept ones are not', () => {
    let st = c.applyCards({}, { cards: [{ id: 'c1', items: [{ text: 'Ask about March' }], state: 'ok', updatedAt: at(5) }, { id: 'c2', items: [], state: 'nothing', updatedAt: at(5) }] }, { now: NOW, restore: same });
    assert.deepEqual(st.c1.items.map((i: any) => i.fresh), [true]);
    const c2 = st.c2;
    st = c.applyCards(st, { cards: [{ id: 'c1', items: [{ text: 'Ask about March' }, { text: 'Offer two years', note: 'from the pack' }], state: 'ok', updatedAt: at(0) }] }, { now: NOW, restore: same });
    assert.deepEqual(st.c1.items.map((i: any) => i.fresh), [false, true]);
    assert.equal(st.c2, c2, 'not touched');
  });

  test('an older update never replaces a newer one; an unreadable or future time counts as now', () => {
    const st = c.applyCards({}, { cards: [{ id: 'c1', items: [{ text: 'new' }], state: 'ok', updatedAt: at(0) }] }, { now: NOW, restore: same });
    assert.equal(c.applyCards(st, { cards: [{ id: 'c1', items: [{ text: 'old' }], state: 'ok', updatedAt: at(60) }] }, { now: NOW, restore: same }).c1.items[0].text, 'new');
    assert.equal(c.applyCards({}, { cards: [{ id: 'c1', items: [], state: 'ok', updatedAt: 'soon' }] }, { now: NOW, restore: same }).c1.at, NOW);
    assert.equal(c.applyCards({}, { cards: [{ id: 'c1', items: [], state: 'ok', updatedAt: at(-900) }] }, { now: NOW, restore: same }).c1.at, NOW);
  });

  test('a source error keeps the last good content and its age under the reason', () => {
    let st = c.applyCards({}, { cards: [{ id: 'c1', items: [{ text: 'Price 40' }], detail: 'More', state: 'ok', from: ['prices.md'], updatedAt: at(120) }] }, { now: NOW, restore: same });
    st = c.applyCards(st, { cards: [{ id: 'c1', items: [], state: 'error', why: 'prices.md is not there any more', updatedAt: at(0) }] }, { now: NOW, restore: same });
    assert.equal(st.c1.state, 'error');
    assert.equal(st.c1.why, 'prices.md is not there any more');
    assert.deepEqual([st.c1.items[0].text, st.c1.items[0].fresh, st.c1.detail, st.c1.at], ['Price 40', false, 'More', NOW - 120_000]);
  });

  test('the names come back in items, notes, the details, the reason and the sources', () => {
    const map = cl.tagMap(['Ravi']);
    const st = c.applyCards({}, { cards: [{ id: 'c1', items: [{ text: 'Ask [Person A]', note: '[Person A] said so' }], detail: '# [Person A]', state: 'ok', why: '[Person A].md', from: ['[Person A].md'], updatedAt: at(0) }] }, { now: NOW, restore: (s: string) => cl.restore(s, map) });
    assert.doesNotMatch(JSON.stringify(st), /Person A/);
    assert.deepEqual(st.c1.from, ['Ravi.md']);
  });

  test('how old, in words', () => {
    assert.equal(c.ageText(NOW - 20_000, NOW), 'Updated just now');
    assert.equal(c.ageText(NOW - 65_000, NOW), 'Updated 1 min ago');
    assert.equal(c.ageText(NOW - 59 * 60_000, NOW), 'Updated 59 min ago');
    assert.equal(c.ageText(NOW - 125 * 60_000, NOW), 'Updated 2 h ago');
  });
});

describe('MEET-CARDS1 names to hide during a meeting; the pop-up; the files', () => {
  test('a name keeps its tag when the list changes; a removed one is still put back on screen', () => {
    const p = new cl.People();
    p.set(['Ravi', 'Acme']);
    p.set(['Asha', 'Acme']);
    assert.deepEqual(p.hide(), [{ name: 'Asha', tag: '[Person C]' }, { name: 'Acme', tag: '[Person B]' }]);
    assert.equal(p.out('Asha, Ravi and Acme'), '[Person C], Ravi and [Person B]');
    assert.equal(p.back('[Person A] [Person B] [Person C]'), 'Ravi Acme Asha');
    p.set(['ravi']);
    assert.deepEqual(p.hide(), [{ name: 'ravi', tag: '[Person A]' }], 'the same person again, the same tag');
  });

  test('lines waiting to be sent take a name added later', () => {
    const p = new cl.People();
    const l = new cl.Lines();
    l.add({ t: 1, speaker: 'them', text: 'Asha agrees' });
    p.set(['Asha']);
    l.map((s: string) => p.out(s));
    assert.equal(l.take('s').lines[0].text, '[Person A] agrees');
  });

  test('popupSize: landscape is a wide strip, portrait narrow; both fit the screen', () => {
    for (const [w, h] of [[1280, 720], [1920, 1080], [1024, 600]]) {
      const l = c.popupSize('landscape', { availWidth: w, availHeight: h });
      const p = c.popupSize('portrait', { availWidth: w, availHeight: h });
      assert.ok(l.width > l.height * 2 && l.width <= w && l.height <= h, JSON.stringify(l));
      assert.ok(p.width <= 460 && p.height <= h);
    }
  });

  test('file names from Linux, Mac and Windows paths', () => {
    assert.equal(c.baseName('/home/me/a b.md'), 'a b.md');
    assert.equal(c.baseName('C:\\Users\\Me\\notes\\'), 'notes');
    assert.equal(c.baseName('/'), '/');
  });
});
