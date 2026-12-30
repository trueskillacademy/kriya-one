import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
// @ts-expect-error: plain browser modules without types (no DOM, no imports)
import * as R from '../web/one/routes.js';
// @ts-expect-error: the same
import * as L from '../web/one/lists.js';

// SET1: the lists in Settings that grow have a page of their own (#settings/<section>/<subsection>/all): the
// addresses, the search, the filters and the order, without a browser. The browser half is
// test/set1-lists-browser.test.ts.

const OLD = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'settings-addresses-before.json'), 'utf8')) as Record<string, Record<string, string>>;
const said = (r: any) => (r.home ? 'home' : [`${r.sec.id}/${r.sub.key}`, r.key ?? '', r.adv ? 'banner' : '', r.replace ?? ''].join(' | '));

test('every Settings address from before the list pages opens what it opened then, in both modes', () => {
  assert.ok(Object.keys(OLD).length > 100);
  for (const [hash, was] of Object.entries(OLD)) for (const mode of R.MODES) assert.equal(said(R.resolve(hash, mode, {})), was[mode], `${mode}: ${hash}`);
});

test('a list page has an address, also by the older categories, and with a query', () => {
  const at = (h: string, mode = 'advanced') => {
    const r = R.resolve(h, mode, {});
    return r.home ? 'home' : [`${r.sec.id}/${r.sub.key}`, r.all ?? '', r.adv];
  };
  assert.deepEqual(at('#settings/work/skills/all'), ['work/skills', 'skills', false]);
  assert.deepEqual(at('#settings/work/skills/all?q=weekly%20report&f=off'), ['work/skills', 'skills', false]);
  assert.deepEqual(at('#settings/work/skills/all', 'express'), ['work/skills', 'skills', true], 'only Advanced has it: with the banner');
  assert.deepEqual(at('#settings/code/devterm/all'), ['code/devterm', '', false], 'a card without a list: the card');
  assert.equal(at('#settings/nope/nope/all'), 'home');
  for (const key of Object.keys(R.LISTS)) {
    for (const mode of R.MODES) assert.equal(R.resolve(R.listHref(key, mode), mode, {}).all, key, `${mode}: ${key}`);
    const cat = Object.keys(R.LEGACY).find((c) => R.LEGACY[c].includes(key));
    assert.equal(R.resolve(`#settings/${cat}/${key}/all`, 'advanced', {}).all, key, `the older #settings/${cat}/${key} with /all`);
  }
});

test('the Settings search offers a list page next to its card, once, and not for every word of its section', () => {
  for (const [key, l] of Object.entries(R.LISTS) as [string, { title: string }][]) {
    const r = R.search(l.title, 'advanced', {});
    const hit = r.here.find((e: any) => e.key === `${key}/all`);
    assert.equal(hit?.href, R.listHref(key, 'advanced'));
  }
  const s = R.search('skills', 'advanced', {}).here.map((e: any) => e.key);
  assert.ok(s.indexOf('skills') < s.indexOf('skills/all'), 'the card first');
  assert.ok(!R.search('automations', 'advanced', {}).here.some((e: any) => e.key === 'skills/all'));
  assert.ok(R.search('all skills', 'express', {}).more.some((e: any) => e.key === 'skills/all'));
});

test('a mode switch stays on the list where the other mode has it', () => {
  const r = R.resolve('#settings/work/skills/all', 'advanced', {});
  assert.equal(R.switchTarget(r, 'advanced', {}), '#settings/work/skills/all');
  assert.equal(R.switchTarget(r, 'express', {}), '#settings/glance/glance');
});

test('the search in a list: every word, anywhere, no case, no accents', () => {
  assert.ok(L.matches('', ['x']));
  assert.ok(L.matches('REPORT week', ['weekly-report', 'Makes the résumé']));
  assert.ok(L.matches('resume', ['weekly', 'Makes the résumé']));
  assert.ok(L.matches('Résumé', ['resume']));
  assert.ok(!L.matches('report month', ['weekly-report', null, undefined]));
});

test('filter and order: unknown ones count as none; what has no date comes last; the list itself is not changed', () => {
  const items = [{ n: 'b10', d: '2026-12-02' }, { n: 'B2', d: null }, { n: 'a', d: '2026-12-01' }];
  const def = { text: (x: any) => [x.n], filters: [{ id: 'b', test: (x: any) => /^b/i.test(x.n) }], sorts: [{ id: 'name', cmp: L.byText((x: any) => x.n) }, { id: 'new', cmp: L.byDate((x: any) => x.d) }, { id: 'next', cmp: L.byDate((x: any) => x.d, { soonest: true }) }] };
  const names = (st: object) => L.pick(items, st, def).map((x: any) => x.n);
  assert.deepEqual(names({}), ['a', 'B2', 'b10']);
  assert.deepEqual(names({ f: 'b' }), ['B2', 'b10']);
  assert.deepEqual(names({ f: 'gone', sort: 'gone' }), ['a', 'B2', 'b10']);
  assert.deepEqual(names({ sort: 'new' }), ['b10', 'a', 'B2']);
  assert.deepEqual(names({ sort: 'next' }), ['a', 'b10', 'B2']);
  assert.deepEqual(names({ q: 'B', sort: 'new' }), ['b10', 'B2']);
  assert.deepEqual(items.map((x) => x.n), ['b10', 'B2', 'a']);
});

test('the address of a list as it shows: written and read back, odd characters too', () => {
  const base = '#settings/work/skills/all';
  assert.equal(L.listHash(`${base}?q=old`, {}), base);
  for (const st of [{ view: 'uses', q: '50% & more #1', f: 'off', sort: 'new' }, { view: '', q: 'résumé', f: '', sort: '' }]) assert.deepEqual(L.readList(L.listHash(base, st)), st);
  assert.deepEqual(L.readList('#settings/work/skills/all?q=%'), { view: '', q: '%', f: '', sort: '' });
  assert.equal(L.plural(1, 'skill'), '1 skill');
  assert.equal(L.plural(0, 'skill'), '0 skills');
});

test('a .csv file as the table the import reads (VOC1)', () => {
  assert.equal(L.csvTable('Word,Sounds like\r\nKriya,"Kria, Discria"\r\n\r\nAcme Bakes,acne bakes,ack me\r\nPlain'), '| Word | Sounds like |\n| Kriya | Kria, Discria |\n| Acme Bakes | acne bakes, ack me |\n| Plain |  |');
  assert.equal(L.csvTable('\uFEFFGranite;grenade'), '| Granite | grenade |');
  assert.equal(L.csvTable('"say ""hi""",a|b'), '| say "hi" | a b |');
});
