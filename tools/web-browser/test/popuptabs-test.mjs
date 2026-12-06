// BR3, unit: each pop-up / new tab as its own canvas tab (lib/popuptabs.mjs). The option is off by default; the
// browser settings (KRIYA_BROWSER_POPUP_TABS=1, the org's browserPopupTabs) or the live view's own switch
// (state/popuptabs.json, which wins) turn it on. On: a pop-up the session follows gets a canvas tab of its own (a
// live view pinned to that tab) when the session's live view is on the canvas, once; a closed pop-up's tab is closed.
//   node --test test/popuptabs-test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

process.env.WEB_BROWSER_STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-popuptabs-'));
delete process.env.KRIYA_BROWSER_POPUP_TABS;
const T = await import('../lib/popuptabs.mjs');
const { getSession, saveSession } = await import('../lib/browser.mjs');
const { readSettings } = await import('../lib/settings.mjs');
const STATE = process.env.WEB_BROWSER_STATE;

const fakeUpa = () => {
  const calls = [];
  let n = 0;
  const upa = async (verb, args) => (calls.push([verb, args]), verb === 'canvas_open_tool' ? { item_id: `it-${++n}` } : { ok: true });
  return { upa, calls };
};

test('the option: off by default; the settings turn it on; the live view\'s switch wins either way', () => {
  assert.equal(readSettings(STATE).popupTabs, false, 'off by default (fresh install, and an upgrade: no such key)');
  assert.equal(T.popupTabsOn(), false);
  process.env.KRIYA_BROWSER_POPUP_TABS = '1';
  assert.equal(T.popupTabsOn(), true, 'KRIYA_BROWSER_POPUP_TABS=1');
  T.setPopupTabs(false);
  assert.equal(T.popupTabsOn(), false, 'the switch off wins over the env');
  delete process.env.KRIYA_BROWSER_POPUP_TABS;
  fs.writeFileSync(path.join(STATE, 'settings.json'), JSON.stringify({ popupTabs: true }));
  assert.equal(readSettings(STATE).popupTabs, true, 'the agent\'s browser_settings (state/settings.json)');
  assert.equal(T.popupTabsOn(), false, 'still the switch');
  T.setPopupTabs(true);
  assert.equal(T.popupTabsOn(), true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(STATE, 'popuptabs.json'), 'utf8')).on, true);
  fs.rmSync(path.join(STATE, 'settings.json'));
});

test('on: a followed pop-up gets its own canvas tab (pinned live view), once; not without a live view; nothing when off', async () => {
  T.setPopupTabs(true);
  const { upa, calls } = fakeUpa();
  saveSession('main', { id: 'A' });
  assert.equal(await T.openPopupTab(upa, 'main', { id: 'P1', title: 'Sign in with Example', url: 'https://accounts.example.test/' }), null, 'no live view on the canvas: no tab');
  assert.equal(calls.length, 0);

  saveSession('main', { id: 'P1', item: 'it-main' });
  const item = await T.openPopupTab(upa, 'main', { id: 'P1', title: 'Sign in with Example', url: 'https://accounts.example.test/' });
  assert.equal(item, 'it-1');
  assert.deepEqual(calls, [['canvas_open_tool', { tool: 'web-browser', title: 'Pop-up · Sign in with Example', state: { session: 'main', tab: 'P1', popup: true }, focus: true }]]);
  assert.deepEqual(getSession('main').popupItems, { P1: 'it-1' });
  assert.equal(getSession('main').item, 'it-main', 'the session\'s own live view stays its item');
  assert.equal(await T.openPopupTab(upa, 'main', { id: 'P1', title: 'x' }), 'it-1', 'once per pop-up');
  assert.equal(calls.length, 1);

  // A long title is cut; an empty one falls back to the address.
  await T.openPopupTab(upa, 'main', { id: 'P2', title: '', url: 'https://pay.example.test/checkout?x=1' });
  assert.equal(calls[1][1].title, 'Pop-up · pay.example.test');
  await T.openPopupTab(upa, 'main', { id: 'P3', title: 'A'.repeat(200) });
  assert.ok(calls[2][1].title.length <= 60, calls[2][1].title);

  T.setPopupTabs(false);
  assert.equal(await T.openPopupTab(upa, 'main', { id: 'P4', title: 'Later' }), null, 'off: no tab');
  assert.equal(calls.length, 3);
});

test('a closed pop-up\'s canvas tab is closed; the open ones stay', async () => {
  const { upa, calls } = fakeUpa();
  saveSession('main', { popupItems: { P1: 'it-1', P2: 'it-2', P3: 'it-3' } });
  await T.closeGonePopupTabs(upa, 'main', ['A', 'P2']);
  assert.deepEqual(calls.map(([v, a]) => [v, a.item_id]).sort(), [['canvas_close', 'it-1'], ['canvas_close', 'it-3']]);
  assert.deepEqual(getSession('main').popupItems, { P2: 'it-2' });
  // Already closed by the user on the canvas: no error, forgotten all the same.
  const failing = async () => { throw new Error('no such item'); };
  await T.closeGonePopupTabs(failing, 'main', []);
  assert.deepEqual(getSession('main').popupItems, {});
});
