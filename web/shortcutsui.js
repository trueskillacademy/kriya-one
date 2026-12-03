// ⋯ → App → Keyboard shortcuts (0.4.11 KB1, KB2): one table of what the panel does, with the keyboard's key and the
// clicker's buttons for each. The keyboard's keys are set here: Change records a new combination (Esc stops recording),
// a clash with another action asks which one keeps it, keys the browser keeps are refused and busy ones warned about
// (web/shortcuts-map.js check), Default / Clear per row, Reset all. "Same shortcuts in every browser" keeps them on the
// server (web/shortcuts.js setSync). The clicker's buttons (web/clicker-map.js: single press, double press, held, the
// implied holds, review mode's layer) are shown read-only: they are learned in Settings → Clicker (Edit clicker
// buttons…), which already edits them.
import { ACTIONS as CLICKER_ACTIONS, inputLabel, layered } from './clicker-map.js';
import { getBindings } from './clicker.js';
import { icon } from './icons.js';
import { h } from './kit/dom.js';
import { dialog } from './kit/kit.js';
import * as SM from './shortcuts-map.js';
import { getShortcuts, isMac, setRecorder, setShortcuts, setSync, syncOn } from './shortcuts.js';

const GESTURE = { press: '', double: 'twice', long: 'held' };

/** The clicker's buttons for one action: [{ label, review }] (global layer, then review mode's own). */
function clickerFor(action, bindings) {
  const out = [];
  const add = (list, review) => {
    for (const b of list) {
      if (b.action !== action || b.global) continue; // F8 (global) is the keyboard's: it is in the Keyboard column
      const label = `${inputLabel(b.input)}${GESTURE[b.gesture] ? ` ${GESTURE[b.gesture]}` : ''}`;
      if (!out.some((x) => x.label === label && x.review === review)) out.push({ label, review });
    }
  };
  add(layered(bindings, false), false);
  // Review mode: only what it changes.
  const g = layered(bindings, false);
  add(layered(bindings, true).filter((b) => !g.some((x) => x.action === b.action && x.gesture === b.gesture && x.input.key === b.input.key && x.input.button === b.input.button)), true);
  return out;
}

const keys = (c) => (c ? SM.comboKeys(c, { mac: isMac() }).map((k) => h('kbd', { class: 'k-kbd' }, k)) : [h('span', { class: 'ks-none' }, 'Not set')]);
const actionLabel = (a) => SM.ACTIONS.find(([x]) => x === a)?.[1] ?? CLICKER_ACTIONS.find(([x]) => x === a)?.[1] ?? a;

/** Open the dialog. o = { openClicker() } (Settings → Clicker). */
export async function openShortcuts(o = {}) {
  let rec = null; // the action being recorded
  const note = h('div', { class: 'ks-notes', role: 'status', 'aria-live': 'polite' });
  const tbody = h('tbody');
  const syncBox = h('input', { type: 'checkbox', class: 'ks-sync', id: 'ks-sync' });
  syncBox.checked = syncOn();
  syncBox.addEventListener('change', async () => {
    const err = await setSync(syncBox.checked);
    say(err ? 'warn' : 'ok', err ? `Couldn't change that: ${err}` : syncBox.checked ? 'Saved on this Kriya: every browser signed in here uses these shortcuts.' : 'Only this browser keeps its shortcuts now.');
    if (err) syncBox.checked = !syncBox.checked;
  });

  function say(kind, text, ...extra) {
    note.replaceChildren(h('p', { class: 'ks-note', 'data-kind': kind }, icon(kind === 'ok' ? 'check' : 'triangle-alert'), h('span', {}, text), ...extra));
  }

  function stopRecording() {
    rec = null;
    setRecorder(null);
    draw();
  }

  function startRecording(action) {
    rec = action;
    note.replaceChildren();
    setRecorder((e) => {
      if (e.key === 'Escape' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && action !== 'cancel') return stopRecording();
      const c = SM.comboOf(e);
      if (!c) return; // a modifier alone: wait for the key
      const map = getShortcuts();
      const clickerKeys = getBindings().filter((b) => b.input.type === 'key' && !b.global).map((b) => b.input);
      const r = SM.check(c, action, map, { clickerKeys, mac: isMac() });
      stopRecording();
      if (r.block) return say('block', `${r.block}. Pick another key.`);
      const label = SM.comboLabel(c, { mac: isMac() });
      const apply = (map2) => {
        setShortcuts(map2);
        draw();
        const warn = r.warn.join(' ');
        say(warn ? 'warn' : 'ok', `${actionLabel(action)}: ${label}.${warn ? ` ${warn}` : ''}`);
        tbody.querySelector(`tr[data-action="${action}"] button.ks-rec`)?.focus();
      };
      if (r.clash) {
        const other = actionLabel(r.clash);
        const use = h('button', { type: 'button', class: 'k-btn k-btn--primary k-btn--sm', onclick: () => apply({ ...map, [r.clash]: null, [action]: c }) }, `Use it for ${actionLabel(action)}`);
        const keep = h('button', { type: 'button', class: 'k-btn k-btn--secondary k-btn--sm', onclick: () => (say('ok', `${label} stays on ${other}.`), tbody.querySelector(`tr[data-action="${action}"] button.ks-rec`)?.focus()) }, `Keep it on ${other}`);
        say('clash', `${label} is already ${other}'s key. Move it here (${other} then has none)?`, h('span', { class: 'ks-note-acts' }, use, keep));
        note.querySelector('[data-kind="clash"]').dataset.kind = 'clash';
        use.focus();
        return;
      }
      apply({ ...map, [action]: c });
    });
    draw();
  }

  function row(action, label, sub, bindings, map) {
    const c = map[action];
    const editable = SM.ACTION_IDS.includes(action);
    const isDefault = editable && SM.comboId(c) === SM.comboId(SM.DEFAULTS[action]);
    const clicker = clickerFor(action, bindings);
    const recording = rec === action;
    return h('tr', { 'data-action': action, class: recording ? 'ks-recording' : null },
      h('th', { scope: 'row' }, h('span', { class: 'ks-act' }, label), sub ? h('small', {}, sub) : null),
      h('td', { class: 'ks-key' }, editable ? (recording ? h('span', { class: 'ks-press' }, 'Press the new keys…', h('small', {}, action === 'cancel' ? 'Click Stop to keep the old one' : 'Esc: keep the old one')) : keys(c)) : h('span', { class: 'ks-none', title: 'Only from the clicker (or the panel itself)' }, '—')),
      h('td', { class: 'ks-clicker' }, clicker.length ? clicker.map((x) => h('span', { class: 'ks-btn-label' }, x.label, x.review ? h('small', {}, ' in review mode') : null)) : h('span', { class: 'ks-none' }, '—')),
      h('td', { class: 'ks-do' }, editable
        ? [
            h('button', { type: 'button', class: `k-btn k-btn--${recording ? 'primary' : 'secondary'} k-btn--sm ks-rec`, 'aria-label': recording ? `Stop recording the key for ${label}` : `Change the key for ${label}`, onclick: () => (recording ? stopRecording() : startRecording(action)) }, recording ? 'Stop' : 'Change'),
            !isDefault && !recording ? h('button', { type: 'button', class: 'k-btn k-btn--ghost k-btn--sm', 'aria-label': `Back to the default key for ${label}`, onclick: () => (setShortcuts({ ...getShortcuts(), [action]: SM.DEFAULTS[action] }), say('ok', `${label}: ${SM.DEFAULTS[action] ? SM.comboLabel(SM.DEFAULTS[action], { mac: isMac() }) : 'no key'} (the default).`), draw()) }, 'Default') : null,
            c && !recording ? h('button', { type: 'button', class: 'k-btn k-btn--ghost k-btn--sm', 'aria-label': `No key for ${label}`, onclick: () => (setShortcuts({ ...getShortcuts(), [action]: null }), say('ok', `${label}: no key.`), draw()) }, 'Clear') : null,
          ]
        : null));
  }

  function draw() {
    const map = getShortcuts();
    const bindings = getBindings();
    const rows = SM.ACTIONS.map(([a, label, sub]) => row(a, label, sub, bindings, map));
    // The clicker's other actions that have a button: the same table, keyboard "—".
    const more = CLICKER_ACTIONS.filter(([a]) => !SM.ACTION_IDS.includes(a) && clickerFor(a, bindings).length).map(([a, label]) => row(a, label, null, bindings, map));
    tbody.replaceChildren(...rows, ...(more.length ? [h('tr', { class: 'ks-sep' }, h('th', { colspan: '4', scope: 'colgroup' }, 'Clicker only'))] : []), ...more);
  }

  draw();
  const body = h('div', { class: 'ks' },
    h('p', { class: 'ks-intro' }, 'Shortcuts work anywhere in the panel and on a canvas page, but not while you type in a text box (F-keys excepted: they type nothing). Esc cancels only while a voice message is recorded.'),
    h('div', { class: 'ks-scroll' },
      h('table', { class: 'ks-table' },
        h('caption', { class: 'k-sr' }, 'Keyboard and clicker shortcuts'),
        h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Action'), h('th', { scope: 'col' }, 'Keyboard'), h('th', { scope: 'col' }, 'Clicker'), h('th', { scope: 'col' }, h('span', { class: 'k-sr' }, 'Change')))),
        tbody)),
    note,
    h('div', { class: 'ks-foot' },
      h('label', { class: 'ks-synclabel', for: 'ks-sync' }, syncBox, h('span', {}, 'Same shortcuts in every browser', h('small', {}, 'kept on this Kriya; off: this browser only'))),
      h('span', { class: 'ks-foot-acts' },
        o.openClicker ? h('button', { type: 'button', class: 'k-btn k-btn--ghost k-btn--sm', onclick: () => (closeBox(), o.openClicker()) }, icon('presentation'), 'Edit clicker buttons…') : null,
        h('button', { type: 'button', class: 'k-btn k-btn--secondary k-btn--sm', onclick: () => (setShortcuts(SM.resolve(null)), say('ok', 'Back to the default keys.'), draw()) }, 'Reset all'))));

  const shown = dialog({ title: 'Keyboard shortcuts', body, actions: [{ label: 'Done', value: true, variant: 'primary' }] });
  const box = document.querySelector('dialog.k-dialog:last-of-type');
  box?.classList.add('ks-dialog');
  const closeBox = () => box?.close();
  try {
    await shown;
  } finally {
    setRecorder(null);
  }
}
