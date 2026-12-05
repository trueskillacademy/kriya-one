// ⋯ → App → Keyboard shortcuts (0.4.11 KB1, KB2): one table of what the panel does, with the keyboard's key and the
// clicker's buttons for each. The keyboard's keys are set here: Change records a new combination (Esc stops recording),
// a clash with another action asks which one keeps it, keys the browser keeps are refused and busy ones warned about
// (web/shortcuts-map.js check), Default / Clear per row, Reset all. "Same shortcuts in every browser" keeps them on the
// server (web/shortcuts.js setSync). The clicker's buttons (web/clicker-map.js: single press, double press, held, the
// implied holds, review mode's layer) are edited where they always were, Settings → Clicker: each row's clicker cell
// has Change… (or Add… when no button runs it) that opens it at that action's buttons, highlighted, or with Learn a
// button set to that action (0.4.12 KB2). Settings → Clicker → Keyboard shortcuts… comes back here.
// Talk / send has two rows (KB5): Tab by default, F8 the second key. "F8 only" (accessibility: keyboard and
// screen-reader users need Tab to move the focus) sets Talk / send to F8 with no second key; Reset all brings Tab back.
import { ACTIONS as CLICKER_ACTIONS, clickerButtons, downHoldModel, NORWII_DOWN_HOLD_NOTE } from './clicker-map.js';
import { bridgeStatus, getBindings, hostClickerStatus } from './clicker.js';
import { icon } from './icons.js';
import { h } from './kit/dom.js';
import { dialog } from './kit/kit.js';
import * as SM from './shortcuts-map.js';
import { getShortcuts, isMac, setRecorder, setShortcuts, setSync, syncOn } from './shortcuts.js';

/** The clicker's buttons for one action (web/clicker-map.js clickerButtons), with the Norwii's ▼ hold as Kriya Host sends it. */
const clickerFor = (action, bindings) => clickerButtons(action, bindings, holdModel());
const holdModel = () => downHoldModel(hostClickerStatus(), bridgeStatus().state === 'connected');

const keys = (c) => (c ? SM.comboKeys(c, { mac: isMac() }).map((k) => h('kbd', { class: 'k-kbd' }, k)) : [h('span', { class: 'ks-none' }, 'Not set')]);
const actionLabel = (a) => SM.ACTIONS.find(([x]) => x === a)?.[1] ?? CLICKER_ACTIONS.find(([x]) => x === a)?.[1] ?? a;

/** Open the dialog. o = { openClicker(action?) } (Settings → Clicker, at that action's buttons). */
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
      h('td', { class: 'ks-clicker' },
        clicker.length ? clicker.map((x) => h('span', { class: 'ks-btn-label' }, x.label, x.review ? h('small', {}, ' in review mode') : null)) : h('span', { class: 'ks-none' }, '—'),
        o.openClicker && !recording
          ? h('button', { type: 'button', class: 'ks-clk', 'aria-label': `${clicker.length ? 'Change the clicker buttons' : 'Add a clicker button'} for ${label} (Settings → Clicker)`, onclick: () => (closeBox(), o.openClicker(editable ? SM.runsAs(action) : action)) }, clicker.length ? 'change…' : 'add…')
          : null),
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
    // The Norwii's ▼ hold is Review mode through Kriya Host (R5d); when the panel can't tell the clicker, say so.
    holdNote.hidden = holdModel() !== 'unknown';
  }

  const holdNote = h('p', { class: 'ks-holdnote', title: 'A Norwii presenter through Kriya Host: holding ▼ turns review mode on or off (other clickers: as in the table)' }, NORWII_DOWN_HOLD_NOTE);
  draw();
  const body = h('div', { class: 'ks' },
    h('p', { class: 'ks-intro' }, 'Shortcuts work anywhere in the panel and on a canvas page, but not while you type in a text box (F-keys excepted: they type nothing). Tab talks from the page, the panel\'s buttons and the chat box; in other boxes, dialogs, menus and canvas pages, and with Shift, it moves the focus. Esc cancels only while a voice message is recorded.'),
    h('div', { class: 'ks-scroll' },
      h('table', { class: 'ks-table' },
        h('caption', { class: 'k-sr' }, 'Keyboard and clicker shortcuts'),
        h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Action'), h('th', { scope: 'col' }, 'Keyboard'), h('th', { scope: 'col' }, 'Clicker'), h('th', { scope: 'col' }, h('span', { class: 'k-sr' }, 'Change')))),
        tbody)),
    holdNote,
    note,
    h('div', { class: 'ks-foot' },
      h('label', { class: 'ks-synclabel', for: 'ks-sync' }, syncBox, h('span', {}, 'Same shortcuts in every browser', h('small', {}, 'kept on this Kriya; off: this browser only'))),
      h('span', { class: 'ks-foot-acts' },
        o.openClicker ? h('button', { type: 'button', class: 'k-btn k-btn--ghost k-btn--sm', onclick: () => (closeBox(), o.openClicker()) }, icon('presentation'), 'Edit clicker buttons…') : null,
        h('button', { type: 'button', class: 'k-btn k-btn--ghost k-btn--sm ks-f8only', title: 'Tab moves the focus again (keyboard and screen-reader use); F8 talks and sends', onclick: () => (setShortcuts({ ...getShortcuts(), talk: SM.DEFAULTS.talk2, talk2: null }), say('ok', `Talk / send: ${SM.comboLabel(SM.DEFAULTS.talk2, { mac: isMac() })} only. Tab moves the focus again.`), draw()) }, 'F8 only (Tab moves the focus)'),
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
