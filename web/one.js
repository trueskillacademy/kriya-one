// Kriya One: the first-run setup and the settings (web/one.html, server/one.ts). First run walks the steps: password
// (from another device with the setup code from the log; none on this machine) → name and brand → the engine and its sign-in → voice → done. Once set up, the same page is
// the settings: a home page of categories (web/one/sections.js: Assistant, Models & services, Voice & speech, Devices,
// Security & logins, Work, Coming later) with a search box, and each category's cards on a page of its own (#settings/<category>).
// Every change carries the page's panel token (server/panelauth.ts), so a canvas page with the cookie can't make one.
//
// This file is the entry only: it paints (the first run or the settings), loads the state and listens to the hash.
// The modules are in web/one/ (web/one/README.md says which owns what, and which may import which).

import { canChange, takeRenewNote } from './one/core.js';
import { load, onRender, render, S, setStep, step } from './one/state.js';
import { $app, h } from './one/ui.js';
import { renderSetup } from './one/setup.js';
import { header, renderSettings } from './one/shell.js';

// The page loaded itself again for a new panel token (web/one/core.js renewToken): say why without shifting layout.
{
  const note = takeRenewNote();
  if (note) {
    const $n = h(
      'p',
      { class: 'note renewed', role: 'status', 'data-renewed': '' },
      h('span', {}, `Kriya One restarted since this page was opened, so the page loaded again. ${note.trim()}`.trim()),
      h('button', { type: 'button', class: 'renewed-close', 'aria-label': 'Dismiss notice', onclick: () => $n.remove() }, '×'),
    );
    document.body.append($n);
    setTimeout(() => $n.remove(), 30_000);
  }
}

// A page without a panel token can't change anything (R9: the assistant's web browser, a framed page, plain http from
// another device): it says so at once rather than at the first Save.
if (!canChange()) {
  (document.querySelector('.s-layout') ?? document.getElementById('app'))?.before(h('p', { class: 'note readonly', role: 'note', 'data-readonly': '' },
    h('b', {}, 'Read-only here. '), 'Settings can only be changed by you, in your own browser: this page was opened without the settings key (by the assistant’s web browser, inside another page, or over plain http from another device; use HTTPS there).'));
}

// ---------------------------------------------------------------- the page

onRender(() => {
  header(S);
  sessionStorage.setItem('kriya-one-step', String(step));
  if (!S?.setupDone) renderSetup();
  else renderSettings();
});
addEventListener('hashchange', () => S?.setupDone && render());

// A request the network dropped (a TypeError from fetch: the machine's network changed mid-load, the server restarted)
// is tried again a few times before the page says so; an answer of the server's is not.
const start = (tries = 0) => load()
  .then(() => {
    if (S && !S.setupDone && step === 0) setStep(1);
    render();
  })
  .catch((e) => {
    if (e instanceof TypeError && tries < 4) return void setTimeout(() => start(tries + 1), 500 * 2 ** tries);
    $app.replaceChildren(h('p', { class: 'msg err' }, `Kriya One didn’t answer: ${e.message}`));
  });
start();
