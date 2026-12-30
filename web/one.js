// Kriya One: the first-run setup and the settings (web/one.html, server/one.ts). First run walks the steps: password
// (from another device with the setup code from the log; none on this machine) → name and brand → the engine and its sign-in → voice → done. Once set up, the same page is
// the settings: a home page of categories (web/one/sections.js: Assistant, Models & services, Voice & speech, Devices,
// Security & logins, Work, Coming later) with a search box, and each category's cards on a page of its own (#settings/<category>).
// Every change carries the page's panel token (server/panelauth.ts), so a canvas page with the cookie can't make one.
//
// This file is the entry only: it paints (the first run or the settings), loads the state and listens to the hash.
// The modules are in web/one/ (web/one/README.md says which owns what, and which may import which).

import { canChange, isTransientError, takeRenewNote } from './one/core.js';
import { load, onRender, render, S, setStep, step } from './one/state.js';
import { $app, h } from './one/ui.js';
import { place } from './one/place.js';
import { renderSetup } from './one/setup.js';
import { header, renderSettings } from './one/shell.js';

// The page loaded itself again for a new panel token (web/one/core.js renewToken): say why without shifting layout.
{
  const note = takeRenewNote();
  if (note) {
    const $n = h(
      'p',
      { class: 'note renewed', role: 'status', 'data-renewed': '' },
      h('span', {}, note),
      h('button', { type: 'button', class: 'renewed-close', 'aria-label': 'Dismiss notice', onclick: () => $n.remove() }, '×'),
    );
    document.body.append($n);
    setTimeout(() => $n.remove(), 30_000);
  }
}

// A page without a panel token can't change anything (R9: the assistant's web browser, a framed page, plain http from
// another device): it says so at once rather than at the first Save.
if (!canChange()) {
  (place.root.querySelector('.s-layout') ?? $app)?.before(h('p', { class: 'note readonly', role: 'note', 'data-readonly': '' },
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

// SETUP2: if Kriya restarts while setup or settings is loading, never hang on "Loading…" or give up after a few
// seconds. Show a clear recovery card right away, keep checking until Kriya answers again, and recover automatically.
let retryT = null;
let startSeq = 0;
let firstFailAt = 0;

function showRecovery({ transient, message, status, slow }) {
  const title = transient ? 'Waiting for Kriya to come back…' : status === 401 ? 'Sign in to continue' : 'Could not load setup';
  const detail = transient
    ? slow
      ? 'Kriya is taking longer than usual to restart. Check that Kriya is running on this computer, or try again below.'
      : 'Kriya appears to be restarting. This page will continue automatically as soon as it is back.'
    : status === 401
      ? 'Your sign-in session ended during setup. Sign in again to pick up where you left off.'
      : `Kriya One didn’t answer: ${message}`;
  const actions = [
    ...(status === 401 ? [h('a', { href: '/login' }, h('button', { type: 'button', class: 'primary' }, 'Sign in'))] : []),
    h('button', { type: 'button', class: status === 401 ? '' : 'primary', 'data-act': 'setup-retry', onclick: () => start(0) }, 'Try again'),
    h('button', { type: 'button', 'data-act': 'setup-reload', onclick: () => location.reload() }, 'Reload page'),
  ];
  $app.replaceChildren(
    h(
      'section',
      { class: 'card', 'data-setup-recover': transient ? 'waiting' : 'error', role: 'status', 'aria-live': 'polite' },
      h('h2', {}, title),
      h('p', { class: transient ? 'muted small' : 'msg err' }, detail),
      h('div', { class: 'row' }, ...actions),
    ),
  );
}

const start = (tries = 0) => {
  clearTimeout(retryT);
  retryT = null;
  const mine = ++startSeq;
  return load()
    .then(() => {
      if (mine !== startSeq) return;
      firstFailAt = 0;
      if (S && !S.setupDone && step === 0) setStep(1);
      render();
    })
    .catch((e) => {
      if (mine !== startSeq) return;
      const transient = isTransientError(e);
      if (transient) {
        firstFailAt ||= Date.now();
        const elapsed = Date.now() - firstFailAt;
        showRecovery({ transient: true, message: e?.message || 'Connection lost', status: e?.status, slow: elapsed >= 30_000 });
        if (elapsed < 120_000) {
          const delay = Math.min(2000, 500 * 2 ** Math.min(tries, 2));
          retryT = setTimeout(() => start(tries + 1), delay);
        }
        return;
      }
      firstFailAt = 0;
      showRecovery({ transient: false, message: e?.message || 'Unknown error', status: e?.status, slow: false });
    });
};

for (const ev of ['online', 'focus']) addEventListener(ev, () => retryT && start(0));
document.addEventListener('visibilitychange', () => !document.hidden && retryT && start(0));
start();
