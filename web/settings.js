// Settings: the clicker learn screen (press each button, choose what it does, globally or only in review mode; saved
// for the signed-in staff member, else per browser), the TV layout and
// the watchdog (this agent's, kept on the server).
// While this dialog is open the clicker's buttons don't act: a press lights up its row instead, so you can test the map.
// Every setting saves at once, and says so where it is: a kit status() beside the control ("Saved", or why not). What
// is drawn again is drawn in place: the focus stays on the control that was used, and nothing else is rebuilt.

import { ACTIONS, actionLabel, clickerRowsFor, createCapture, createGestures, GESTURES, inputId, inputLabel, matchKey, matchMouse } from './clicker-map.js';
import { BRIDGE_URL, bridgeSetting, bridgeStatus, clickerPins, clickerStatus, clickerWhere, getBindings, hostClickerStatus, inputOf, noteClickerSeen, onClickerStatus, refreshHostClicker, setBindings, setBridgeSetting, setBridgeToken, setCapture, setClickerPin, setHostAirClick } from './clicker.js';
import { ORIGIN } from './app/api.js';
import { openPlayground } from './clickerplay.js';
import { browserWatchOn, setBrowserWatch } from './browserscroll.js';
import { HINT, phoneKeysOn, setPhoneKeys } from './phonekeys.js';
import { icon } from './icons.js';
import { padSettings } from './gamepad.js';
import { HEADLINE } from './help/tagline.js';
import { confirm, status, toggle } from './kit/kit.js';
import { PAUSE_SEC_MAX, PAUSE_SEC_MIN } from './handsfree.js';
import { AWAKE, AWAKE_HINT, wakeLine } from './wakelock.js';
import { handsFreeAutoSend, handsFreePauseSec, keepAwake, sendSendsRecording, setHandsFreeAutoSend, setHandsFreePauseSec, setKeepAwake, setSendSendsRecording } from './voiceprefs.js';

const GESTURE_LABEL = { press: 'press', double: 'double press', long: 'long press' };
const LAYER_LABEL = { global: 'Global', review: 'Review mode' };
const layerOf = (b) => (b.layer === 'review' ? 'review' : 'global');

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

/** The bridge's state in words. */
export function bridgeText({ state, info }) {
  if (state === 'off') return { state: 'never', text: 'Not used here' };
  if (state === 'connecting') return { state: 'idle', text: 'Connecting…' };
  if (state === 'missing' || state === 'error') return { state: 'never', text: 'Not running on this machine' };
  if (state === 'token') return { state: 'idle', text: 'Running, but the token is wrong or missing' };
  const devs = info?.devices ?? [];
  if (!info?.configured) return { state: 'idle', text: 'Running · no presenter learned (clicker-bridge --learn)' };
  if (!devs.length) return { state: 'idle', text: 'Running · presenter not connected (asleep?)' };
  return { state: 'seen', text: `Running · ${devs[0].name}${devs.some((d) => d.grabbed) ? ' · held exclusively' : ' · not grabbed'} · pointer ${info.pointer === 'uinput' ? 'moves the real cursor' : 'via the panel'}` };
}

/** A Kriya Host clicker (host/clicker.go): "Kriya Host clicker: desk connected · Norwii N9S Keyboard (held)". */
export function hostClickerText({ label, online, info }) {
  const who = `Kriya Host clicker: ${label}`;
  if (!online) return { state: 'never', text: `${who} offline` };
  if (!info) return { state: 'idle', text: `${who} connected` };
  if (info.enabled === false) return { state: 'never', text: `${who} · turned off (kriya-host clicker on)` };
  if (!info.configured) return { state: 'idle', text: `${who} connected · no presenter learned (kriya-host clicker learn)` };
  const ok = info.devices.filter((d) => !d.error);
  const bad = info.devices.find((d) => d.error);
  if (!ok.length) return { state: 'idle', text: `${who} connected · presenter ${bad ? `not readable: ${bad.error}` : 'not plugged in (or asleep)'}` };
  const names = [...new Set(ok.map((d) => d.name))].join(', ');
  return { state: 'seen', text: `${who} connected · ${names}${ok.every((d) => d.grabbed) ? ' · held exclusively' : ' · not held: Windows sends its keys to the focused window too (duplicates are dropped)'}` };
}

/**
 * Where a machine's Kriya Host clicker presses go (R20; server inbox.ts clickerRoute): "Desk clicker → this window".
 * route: {tab, why} from the server; here: this tab's id; pinned: this browser chose that machine's clicker.
 */
export function hostClickerRouteText({ label, online, route }, here, pinned = false) {
  if (!online) return '';
  const who = `${label} clicker →`;
  if (!route) return pinned ? `${who} this window (chosen in this browser)` : `${who} no Kriya One window is open`;
  if (route.tab === here) {
    if (route.why === 'pinned') return `${who} this window (chosen in this browser)`;
    if (route.why === 'machine') return `${who} this window (Kriya One on ${label} itself)`;
    return `${who} this window (the one you used last: no Kriya One window is open on ${label})`;
  }
  if (route.why === 'pinned') return `${who} another window chosen for it`;
  if (route.why === 'machine') return `${who} the Kriya One window on ${label}`;
  return `${who} the window you used last (no Kriya One window is open on ${label})`;
}

/**
 * The "Air-mouse click = Talk" setting of a machine's learned presenter (0.4.5 N6): {on, note} or null (no presenter
 * learned there, or the machine is offline). On unless turned off; note: why it can't be Talk now (no /dev/uinput, or
 * on a Mac the permission still to give: Kriya Host's airClickWhy says which, in plain words).
 */
export function airClickView({ online, info }) {
  if (!online || !info?.configured || info.enabled === false) return null;
  const on = info.airClick !== 'mouse' || !!info.airClickWhy;
  return { on, note: on && info.airClick === 'mouse' && info.airClickWhy ? `Not working now: ${info.airClickWhy}` : '' };
}

/** "seen 4 s ago" / "idle for 6 min" / "not seen yet". */
export function seenText({ seen, lastSeen }, now = Date.now()) {
  if (!lastSeen) return { state: seen ? 'idle' : 'never', text: seen ? 'Clicker used before in this browser · not since this page opened' : 'No clicker seen yet in this browser' };
  const s = Math.round((now - lastSeen) / 1000);
  const ago = s < 60 ? `${s} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${Math.round(s / 3600)} h`;
  if (s < 120) return { state: 'seen', text: `Clicker seen ${ago} ago` };
  return { state: 'idle', text: `Clicker idle for ${ago} · Bluetooth presenters sleep: the first press only wakes them` };
}

const selectOf = (opts, value, onchange, label) => {
  const s = h('select', { 'aria-label': label, onchange: (e) => onchange(e.target.value) }, opts.map(([v, l]) => h('option', { value: v, selected: v === value }, l)));
  return s;
};

/** "Saved" beside a control, for a moment. */
const saved = (st, text = 'Saved') => st.set(text, 'ok', { ms: 2500 });

/** A setting's control with its result before it (the control stays at the row's right edge). */
function withStatus(st, ...controls) {
  const el = h('span', { class: 'set-ctl' }, st, ...controls);
  Object.assign(el.style, { display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: '8px 10px', minWidth: '0' });
  return el;
}

/**
 * A row of choices, one chosen (the dialog's .seg): the chosen one changes in place, so the focus stays on the button
 * that was pressed. pick(value, was) saves it. .mark(value) shows another one as chosen (a save that failed).
 */
function segOf(label, opts, value, pick) {
  const el = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': label },
    opts.map(([v, l]) => h('button', { type: 'button', role: 'radio', 'data-v': v, onclick: () => {
      const was = el.querySelector('[aria-checked="true"]')?.dataset.v;
      el.mark(v);
      pick(v, was);
    } }, l)));
  el.mark = (now) => {
    for (const b of el.children) {
      b.setAttribute('aria-checked', String(b.dataset.v === now));
      b.classList.toggle('on', b.dataset.v === now);
      // A radio group is one Tab stop: the chosen option (the first when none is).
      b.tabIndex = b.dataset.v === now ? 0 : -1;
    }
    if (![...el.children].some((b) => b.tabIndex === 0) && el.firstElementChild) el.firstElementChild.tabIndex = 0;
  };
  // ← → ↑ ↓ (wrapping), Home and End move to an option and choose it, as radios do.
  el.addEventListener('keydown', (e) => {
    const all = [...el.children];
    const i = all.indexOf(document.activeElement);
    const to = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: all.length - 1 }[e.key];
    if (i < 0 || to === undefined || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    const b = all[(to + all.length) % all.length];
    b.focus();
    if (b.getAttribute('aria-checked') !== 'true') b.click();
  });
  el.mark(value);
  return el;
}

/** Draw a part again (paint()) and give the focus back to the control that had it: the same group's chosen button, the same switch or select. */
function keepFocus(root, paint) {
  const a = document.activeElement;
  const inside = !!a && a !== root && root.contains(a);
  const group = inside ? a.closest('[role=radiogroup]')?.getAttribute('aria-label') : null;
  const name = inside ? a.getAttribute('name') : null;
  const label = inside ? a.getAttribute('aria-label') : null;
  paint();
  if (!inside) return;
  const next = group ? root.querySelector(`[role=radiogroup][aria-label="${CSS.escape(group)}"] [aria-checked="true"]`)
    : name ? root.querySelector(`[name="${CSS.escape(name)}"]`)
    : label ? root.querySelector(`[aria-label="${CSS.escape(label)}"]`) : null;
  next?.focus({ preventScroll: true });
}

let dlg = null;

/** Open Settings. o = { tv: () => bool, setTv(on), toast }. */
export function openSettings(o, tab = 'clicker') {
  dlg?.close();
  let learning = null; // null, 'wait', or { input, gesture }
  let bindings = getBindings();
  // Opened from the Keyboard shortcuts table's clicker cell (0.4.12 KB2): that action's rows are highlighted, and Learn a
  // button starts with it chosen.
  const focusAction = ACTIONS.some(([a]) => a === o.focusAction) ? o.focusAction : null;
  const flashT = new Map();
  const statusEl = h('div', { class: 'cl-status', role: 'status', 'aria-live': 'polite' });
  const listEl = h('div', { class: 'cl-list' });
  const learnEl = h('div', { class: 'cl-learn' });

  const bridgeEl = h('div', { class: 'cl-bridge' });
  const hostEl = h('div', { class: 'cl-host' });
  // A chip's words, only when they changed (this runs every second).
  const chipText = (chip, t) => {
    if (chip.dataset.state === t.state && chip.textContent === t.text) return;
    chip.dataset.state = t.state;
    chip.replaceChildren(h('span', { class: 'dot' }), t.text);
  };
  const airSt = new Map(); // machine → the result of its air-click switch (kept when the machines are drawn again)
  const airStatus = (machine) => airSt.get(machine) ?? (airSt.set(machine, status()), airSt.get(machine));
  let hostShown = null;
  const paintStatus = () => {
    chipText(statusEl, seenText(clickerStatus()));
    const chip = bridgeEl.querySelector('.cl-status');
    if (chip) chipText(chip, bridgeText(bridgeStatus()));
    // Kriya One: presenters read by Kriya Host on joined machines (docs/CLICKER.md). Drawn again only when what
    // they report changed, and then the focus stays on the switch that had it.
    const hosts = hostClickerStatus();
    const now = JSON.stringify([hosts, clickerPins()]);
    if (now === hostShown) return;
    hostShown = now;
    keepFocus(hostEl, () => hostEl.replaceChildren(...hosts.flatMap((m) => {
      const t = hostClickerText(m);
      const air = airClickView(m);
      const st = airStatus(m.machine);
      const pinned = clickerPins().includes(m.machine);
      const route = hostClickerRouteText(m, ORIGIN, pinned);
      return [
        h('div', { class: 'cl-status', 'data-state': t.state, 'data-machine': m.machine }, h('span', { class: 'dot' }), t.text),
        // R20: where its presses go (the Kriya One window on that machine, unless a browser chose it), and the choice.
        route ? h('div', { class: 'cl-route', 'data-machine': m.machine },
          h('div', { class: 'small', 'data-route': m.route?.tab === ORIGIN ? 'here' : 'elsewhere' }, route),
          h('div', { class: 'row' },
            toggle({ label: `Send ${m.label}'s clicker to this window`, checked: pinned, name: `clicker-here-${m.machine}`, onChange: (on) => setClickerPin(m.machine, on) })),
          h('div', { class: 'small muted' }, `Off: its presses go to the Kriya One window open on ${m.label} itself, else to the window you used last. On: to this window, kept in this browser.`)) : null,
        // The air mouse's centre / left button: Talk (Kriya Host takes it; the pointer still moves) or a mouse click.
        // The kit's switch (web/kit); a failed call puts it back and says why, beside the switch.
        air ? h('div', { class: 'cl-air', 'data-machine': m.machine },
          h('div', { class: 'row' },
            toggle({ label: 'Air-mouse click = Talk', checked: air.on, name: `air-click-${m.machine}`, onChange: async (on) => {
              st.set('Saving…', 'busy');
              const err = await setHostAirClick(m.machine, on);
              if (err) throw (st.set(`Not changed: ${err}`, 'down'), o.toast?.(`Air-mouse click not changed: ${err}`), new Error(err));
              saved(st, on ? 'Saved: it talks' : 'Saved: a mouse click');
            } }),
            st),
          h('div', { class: 'small muted' }, `${m.label}: the presenter's air-mouse click talks to the assistant (press again to send, hold to push to talk); the pointer still moves. Off: an ordinary mouse click. Works on Linux, macOS (Kriya Host asks for Accessibility and Input Monitoring) and Windows.${air.note ? ` ${air.note}` : ''}`)) : null,
      ].filter(Boolean);
    })));
  };
  // The TV mini PC's clicker bridge: the presenter held exclusively by a helper, so no text box swallows its keys.
  // Drawn once: a choice changes in place, and each of the three says "Saved" where it is.
  const paintBridge = () => {
    const cur = bridgeSetting();
    const modeSt = status();
    const fieldSt = status();
    const url = h('input', { class: 'text mono', value: cur.url, 'aria-label': 'Clicker bridge address', placeholder: BRIDGE_URL, onchange: (e) => (setBridgeSetting(bridgeSetting().mode, e.target.value.trim()), paintStatus(), saved(fieldSt, 'Address saved')) });
    // The kiosk passes the token on by itself; typing it here is for a bridge set up by hand.
    const token = h('input', { class: 'text mono', type: 'password', value: cur.token, 'aria-label': 'Clicker bridge token', placeholder: 'token (from setup.sh)', autocomplete: 'off', onchange: (e) => (setBridgeToken(e.target.value), paintStatus(), saved(fieldSt, 'Token saved')) });
    bridgeEl.replaceChildren(
      h('div', { class: 'set-row' },
        h('div', {}, h('b', {}, 'Clicker bridge (TV mini PC)'), h('div', { class: 'small muted' }, 'A helper on the TV\'s PC holds the presenter for itself, so a text box or a canvas page can\'t swallow its presses (docs/tv-kiosk.md). Automatic: used in the TV layout.')),
        withStatus(modeSt, segOf('Clicker bridge', [['auto', 'Automatic'], ['on', 'On'], ['off', 'Off']], cur.mode, (v) => (setBridgeSetting(v), paintStatus(), saved(modeSt))))),
      h('div', { class: 'row cl-bridge-row' }, h('span', { class: 'cl-status' }), url, token, fieldSt));
  };
  paintBridge();

  const flash = (id, gesture) => {
    const row = listEl.querySelector(`[data-layer="global"][data-input="${CSS.escape(id)}"][data-gesture="${gesture}"]`);
    if (!row) return;
    row.classList.add('hit');
    clearTimeout(flashT.get(row));
    flashT.set(row, setTimeout(() => row.classList.remove('hit'), 900));
  };

  // The result of the last change in the list: in the row it was about (or at its layer's heading, once the row is gone).
  const listSt = status();
  listSt.style.gridColumn = '1 / -1';
  const learnSt = status(); // … and of Reset to defaults, beside that button
  /** Save the map and draw the list again. at: { b: the changed binding as it is now, focus: which of its selects had the focus } or { layer }, with the words to show. */
  const save = (list, at = null) => {
    bindings = setBindings(list);
    paintList();
    if (!at) return;
    const row = at.b ? listEl.querySelector(`.cl-row[data-layer="${layerOf(at.b)}"][data-input="${CSS.escape(inputId(at.b.input))}"][data-gesture="${at.b.gesture}"]`) : null;
    (row ?? listEl.querySelector(`.cl-layer[data-layer="${at.b ? layerOf(at.b) : at.layer}"] .cl-lh`) ?? listEl).append(listSt);
    saved(listSt, at.text ?? 'Saved');
    if (row && at.focus !== undefined) row.querySelectorAll('select')[at.focus]?.focus({ preventScroll: true });
  };

  function paintList() {
    const row = (b, i) =>
      h('div', { class: focusAction && clickerRowsFor(focusAction, bindings).includes(i) ? 'cl-row cl-row--focus' : 'cl-row', 'data-input': inputId(b.input), 'data-gesture': b.gesture, 'data-layer': layerOf(b), 'data-action': b.action },
        h('span', { class: 'cl-in' }, h('kbd', {}, inputLabel(b.input)), b.global ? h('small', {}, ' from anywhere') : null),
        selectOf(GESTURES.map((g) => [g, GESTURE_LABEL[g]]), b.gesture, (g) => save(bindings.map((x, j) => (j === i ? { ...x, gesture: g } : x)), { b: { ...b, gesture: g }, focus: 0 }), `How ${inputLabel(b.input)} is pressed`),
        selectOf(ACTIONS, b.action, (a) => save(bindings.map((x, j) => (j === i ? { ...x, action: a } : x)), { b: { ...b, action: a }, focus: 1 }), `What ${inputLabel(b.input)} does`),
        h('button', { type: 'button', class: 'ghost icon-btn', title: `Remove ${inputLabel(b.input)} · ${GESTURE_LABEL[b.gesture]}`, 'aria-label': 'Remove', onclick: () => save(bindings.filter((_, j) => j !== i), { layer: layerOf(b), text: `Removed ${inputLabel(b.input)} · ${GESTURE_LABEL[b.gesture]}` }) }, icon('x')),
      );
    const layer = (l, note) => {
      // The keyboard's own keys (F8: `global`, "from anywhere") are the Keyboard shortcuts' (KB6): not listed here.
      const rows = bindings.map((b, i) => (layerOf(b) === l && !b.global ? row(b, i) : null)).filter(Boolean);
      return h('div', { class: 'cl-layer', 'data-layer': l },
        h('div', { class: 'cl-lh' }, h('b', {}, LAYER_LABEL[l]), h('span', { class: 'small muted' }, note)),
        ...(rows.length ? rows : [h('div', { class: 'muted small' }, 'Nothing mapped here.')]));
    };
    listEl.replaceChildren(
      layer('global', 'everywhere'),
      layer('review', 'while an item is reviewed full screen: replaces the global action of the same button and press'));
  }

  // ---- capture ----
  const cap = createCapture({
    done: (r) => {
      learning = r;
      paintLearn();
    },
  });
  // Test mode (the dialog is open, not learning): presses light up their row and do nothing else.
  const test = createGestures({ fire: (action, info) => flash(info.id, info.gesture) });
  function onRaw(e) {
    const isKey = e.type === 'keydown' || e.type === 'keyup';
    if (isKey && e.key === 'Escape' && !learning) return; // closes the dialog
    const input = inputOf(e);
    if (!input) return;
    if (!isKey && e.target?.closest?.('.settings') && learning !== 'wait') return;
    e.preventDefault?.();
    e.stopPropagation?.();
    if (e.repeat) return;
    const down = e.type === 'keydown' || e.type === 'mousedown';
    if (down) noteClickerSeen();
    if (learning === 'wait') return down ? cap.down(input) : cap.up(input);
    const m = isKey ? matchKey(bindings, e) : matchMouse(bindings, e.button);
    if (!m) return;
    if (down) test.down(m, true);
    else test.up(m.id);
  }

  function paintLearn() {
    if (!learning) {
      learnEl.replaceChildren(
        h('button', { type: 'button', class: 'primary', onclick: () => ((learning = 'wait'), cap.cancel(), paintLearn()) }, icon('plus'), 'Learn a button'),
        h('button', { type: 'button', title: 'Press any button and see what it would do, without running it', onclick: () => {
          // After this dialog has given the presses back (its close handler), the playground takes them.
          dlg.addEventListener('close', () => openPlayground({ toast: o.toast }), { once: true });
          dlg.close();
        } }, icon('crosshair'), 'Playground'),
        h('button', { type: 'button', onclick: async () => (await confirm({ title: 'Reset to defaults?', message: 'Go back to the USB clicker mapping (PageUp / PageDown, Tab / Enter, F5 / Esc, "." / "b", F8; in review mode a double or long ▲ ▼ scrolls half a page)?', ok: 'Reset' })) && (save(null), saved(learnSt, 'Back to the defaults')) }, icon('rotate-ccw'), 'Reset to defaults'),
        learnSt,
      );
      return;
    }
    if (learning === 'wait') {
      learnEl.replaceChildren(
        h('div', { class: 'cl-wait' }, h('b', {}, 'Press a button on the clicker'), h('span', {}, 'once, twice quickly (double press), or hold it (long press). Mouse buttons other than the left one count too.')),
        h('button', { type: 'button', onclick: () => ((learning = null), cap.cancel(), paintLearn()) }, 'Cancel'),
      );
      return;
    }
    const got = learning;
    let gesture = got.gesture;
    let action = focusAction ?? 'talk';
    let lyr = 'global';
    const same = () => bindings.find((b) => inputId(b.input) === inputId(got.input) && b.gesture === gesture && layerOf(b) === lyr);
    const now = h('div', { class: 'small muted' });
    const paintNow = () => (now.textContent = same() ? `Now: ${actionLabel(same().action)} (saving replaces it)` : 'Not mapped yet');
    paintNow();
    learnEl.replaceChildren(
      h('div', { class: 'cl-got' },
        h('div', {}, 'Got ', h('kbd', {}, inputLabel(got.input)), got.input.code && got.input.type === 'key' ? h('small', { class: 'mono' }, ` code ${got.input.code}`) : null),
        h('div', { class: 'row' },
          selectOf(GESTURES.map((g) => [g, GESTURE_LABEL[g]]), gesture, (g) => ((gesture = g), paintNow()), 'How it is pressed'),
          selectOf(ACTIONS, action, (a) => (action = a), 'What it does'),
          selectOf(Object.entries(LAYER_LABEL), lyr, (l) => ((lyr = l), paintNow()), 'Where it applies')),
        now),
      h('button', { type: 'button', class: 'primary', onclick: () => { const nb = { input: got.input, gesture, action, ...(lyr === 'review' ? { layer: 'review' } : {}) }; save([...bindings.filter((b) => !(inputId(b.input) === inputId(got.input) && b.gesture === gesture && layerOf(b) === lyr)), nb], { b: nb }); learning = null; paintLearn(); o.toast(`${LAYER_LABEL[lyr]} · ${inputLabel(got.input)} · ${GESTURE_LABEL[gesture]}: ${actionLabel(action)}`, 2500); } }, icon('check'), 'Save'),
      h('button', { type: 'button', onclick: () => ((learning = 'wait'), paintLearn()) }, 'Try again'),
      h('button', { type: 'button', class: 'ghost', onclick: () => ((learning = null), paintLearn()) }, 'Cancel'),
    );
  }

  // ---- display ----
  const OFF_ON = [['off', 'Off'], ['on', 'On']];
  // Off / On for a setting of this browser: it changes in place and says "Saved" beside it (or goes back, and says why).
  const seg = (label, on, set) => {
    const st = status();
    const el = segOf(label, OFF_ON, on ? 'on' : 'off', (v, was) => {
      try {
        set(v === 'on');
        saved(st);
      } catch (e) {
        el.mark(was);
        st.set(e?.message ?? 'Could not save', 'down');
      }
    });
    return withStatus(st, el);
  };

  const tvRow = () => h('div', { class: 'set-row' },
    h('div', {}, h('b', {}, 'TV layout'), h('div', { class: 'small muted' }, 'Canvas first and full screen, large type, the latest reply as a slim line, readable from the sofa. Also with ?tv=1 in the address, or from the launchpad\'s settings.')),
    seg('TV layout', o.tv(), (on) => o.setTv(on)));

  // The compact top bar (item 71): this browser's, on by default.
  const compactRow = () => (!o.compact ? null : h('div', { class: 'set-row', 'data-set': 'compact' },
    h('div', {}, h('b', {}, 'Compact top bar'), h('div', { class: 'small muted' }, 'Workers as one number, the model\'s name alone, context, 5-hour and weekly limits as three coloured percentages, and the usage timers instead of the clock. Off: the full chips, with the timers next to the clock.')),
    seg('Compact top bar', o.compact(), (on) => o.setCompact(on))));

  // ---- voice (0.4.11 MV1–MV3): this browser's ----
  // Keep the screen awake (web/wakelock.js through web/app/wake.js), Send sends a take being recorded (web/app/composer.js),
  // voice-only mode (web/app/voice-only.js). o.wake: the lock's state(); o.voiceOnly(on): the mode.
  const awakeRow = () => {
    const st = status();
    const el = segOf('Keep screen awake', AWAKE, keepAwake(), (v, was) => {
      try {
        setKeepAwake(v);
        saved(st);
      } catch (e) {
        el.mark(was);
        st.set(e?.message ?? 'Could not save', 'down');
      }
    });
    // What the lock really does now (WAKELOCK2), told of each change until the dialog has left the page.
    const now = h('div', { class: 'small', 'data-wake': '', 'aria-live': 'polite' });
    const draw = () => {
      const { is, text } = wakeLine(o.wake ? o.wake() : { supported: !!navigator.wakeLock, secure: window.isSecureContext !== false, mode: keepAwake() });
      now.dataset.wake = is;
      if (now.textContent !== text) now.textContent = text;
      el.mark(keepAwake());
    };
    draw();
    let seen = false;
    const off = window.kriyaWake?.on(() => {
      if (now.isConnected) seen = true;
      else if (seen) return off();
      draw();
    });
    return h('div', { class: 'set-row', 'data-set': 'keep-awake' },
      h('div', {}, h('b', {}, 'Keep screen awake'), h('div', { class: 'small muted' }, AWAKE_HINT), now),
      withStatus(st, el));
  };
  const handsFreeRow = () => {
    const st = status();
    const on = handsFreeAutoSend();
    const recalBtn = h('button', { type: 'button', class: 'k-btn k-btn--secondary k-btn--sm', 'data-set-recalibrate': '', onclick: () => (o.recalibrateHandsFree?.(), saved(st, 'Calibrating…')) }, 'Re-calibrate');
    const el = segOf('Hands-free: send automatically when I stop talking', OFF_ON, on ? 'on' : 'off', (v) => {
      const want = v === 'on';
      setHandsFreeAutoSend(want);
      o.setHandsFree?.(want);
      saved(st, want ? 'Hands-free on' : 'Hands-free off');
    });
    return h('div', { class: 'set-row', 'data-set': 'hands-free' },
      h('div', {}, h('b', {}, 'Hands-free: send automatically when I stop talking'), h('div', { class: 'small muted' }, 'Detects silence locally on your microphone and sends when you stop talking — works with browser, native, and server voice. Auto-calibrates background noise for 1–2 seconds on start, and pauses while Kriya is speaking.')),
      withStatus(st, el, recalBtn));
  };
  const pauseRow = () => {
    const st = status();
    const cur = handsFreePauseSec();
    const out = h('output', { class: 'mono hf-pause-val', 'data-set-pause-val': '' }, `${cur.toFixed(1)} s`);
    const slider = h('input', {
      type: 'range',
      name: 'hands-free-pause',
      min: String(PAUSE_SEC_MIN),
      max: String(PAUSE_SEC_MAX),
      step: '0.1',
      value: String(cur),
      'aria-label': 'Silence before sending (seconds)',
      oninput: (e) => {
        const v = setHandsFreePauseSec(Number(e.target.value));
        out.textContent = `${v.toFixed(1)} s`;
      },
      onchange: () => saved(st),
    });
    return h('div', { class: 'set-row', 'data-set': 'hands-free-pause' },
      h('div', {}, h('b', {}, 'Silence before sending'), h('div', { class: 'small muted' }, 'How long to wait after you stop talking before sending automatically (0.5–3.0 seconds, usually 1.0).')),
      withStatus(st, h('span', { class: 'hf-pause-ctl' }, slider, out)));
  };
  const sendRecRow = () => h('div', { class: 'set-row', 'data-set': 'send-rec' },
    h('div', {}, h('b', {}, 'Send button sends the recording too'), h('div', { class: 'small muted' }, 'While a take is being recorded, the blue Send button (and Enter in an empty message box) sends it, as the mic\'s own send icon does. Off: only the mic sends it; Send sends what is typed.')),
    seg('Send button sends the recording too', sendSendsRecording(), (on) => setSendSendsRecording(on)));
  const voiceOnlyRow = () => (!o.voiceOnly ? null : h('div', { class: 'set-row', 'data-set': 'voice-only' },
    h('div', {}, h('b', {}, 'Voice-only mode'), h('div', { class: 'small muted' }, 'Full-screen voice with two choices: Hands-free (just talk; sends when you pause) and Tap to talk. Made for a phone (its switch is in the top bar there); also in the ⋯ menu. "Full panel" goes back.')),
    h('button', { type: 'button', onclick: () => (dlg?.close(), o.voiceOnly(true)) }, icon('audio-lines'), 'Open')));

  // The phone's live view in review mode (item 85, web/phonekeys.js): ↑ ↓ PgUp PgDn scroll the phone. This browser's.
  const phoneKeysRow = () => h('div', { class: 'set-row cl-phonekeys', 'data-set': 'phone-keys' },
    h('div', {}, h('b', {}, 'Phone scroll keys'), h('div', { class: 'small muted' }, `With your phone's live view in review mode or full screen, ↑ ↓ and PageUp / PageDown (the clicker's ▲ ▼ too) scroll inside the phone: a short swipe per arrow, about a screen per page key. ← → and keys mapped to other actions (approve, changes …) keep their meaning. The view shows "${HINT}" while it is on. Off: they do what they do on any other item.`)),
    seg('Phone scroll keys', phoneKeysOn(), (on) => setPhoneKeys(on)));

  // The live browser view (item 104, web/browserscroll.js): the clicker's scroll without Take control. This browser's.
  const browserWatchRow = () => h('div', { class: 'set-row cl-browserwatch', 'data-set': 'browser-watch' },
    h('div', {}, h('b', {}, 'Scroll the live browser without Take control'), h('div', { class: 'small muted' }, 'The scroll you set above (in review mode, by default a double or long ▼ ▲) scrolls the assistant\'s live browser view while you only watch: the drawer or list under the pointer, else the page. Scrolling is all that passes; clicks and typing still need Take control, and a scroll waits while the assistant is in the middle of a step. Off: scrolling needs Take control too.')),
    seg('Scroll the live browser without Take control', browserWatchOn(), (on) => setBrowserWatch(on)));

  // ---- break reminders (the user's, on the server: GET / PUT /api/activity, server/activity.ts) ----
  const breaksEl = h('div', { class: 'set-breaks' });
  const breakSt = new Map(); // a row's title → its result (kept when the rows are drawn again)
  const breakStatus = (k) => breakSt.get(k) ?? (breakSt.set(k, status()), breakSt.get(k));
  const paintBreaks = () => keepFocus(breaksEl, drawBreaks);
  const drawBreaks = () => {
    if (!o.saveActivity) return breaksEl.replaceChildren();
    const s = o.activity?.()?.settings ?? { sessionWarnMin: 20, breakMin: 5, dailyLimitMin: 180, nudge: true, nudgeVoice: false };
    // Saved on the server: "Saving…", then "Saved" (or why not, and the row shows what the server has) in the row.
    const save = async (patch, key) => {
      const st = breakStatus(key);
      st.set('Saving…', 'busy');
      try {
        await o.saveActivity(patch);
        paintBreaks();
        saved(st);
      } catch (e) {
        paintBreaks();
        st.set(e?.message ?? 'Could not save', 'down');
        o.toast(e?.message ?? 'Could not save', 2500);
      }
    };
    const opts = (list, cur, fmt) => (list.includes(cur) ? list : [...list, cur].sort((a, b) => a - b)).map((n) => [String(n), fmt(n)]);
    const hours = (n) => (n % 60 ? `${Math.floor(n / 60)} h ${n % 60} min` : `${n / 60} h`);
    const row = (title, note, control) => h('div', { class: 'set-row' }, h('div', {}, h('b', {}, title), h('div', { class: 'small muted' }, note)), withStatus(breakStatus(title), control));
    breaksEl.replaceChildren(
      h('p', { class: 'small muted' }, 'The timers at the right of the top bar count your active time in Kriya: messages typed or spoken, clicker presses, clicks, keys, scrolling and touches, on every device. A session ends after a break without activity, and the idle time is not counted. The day starts at midnight in your time zone.'),
      row('Time for a break after', 'The session turns amber at three quarters of this, red at it.',
        selectOf(opts([10, 15, 20, 25, 30, 45, 60, 90], s.sessionWarnMin, (n) => `${n} min`), String(s.sessionWarnMin), (n) => save({ sessionWarnMin: Number(n) }, 'Time for a break after'), 'Time for a break after')),
      row('A break is', 'This long without activity ends the session; the next one starts green.',
        selectOf(opts([2, 3, 5, 10, 15], s.breakMin, (n) => `${n} min`), String(s.breakMin), (n) => save({ breakMin: Number(n) }, 'A break is'), 'A break is')),
      row('Daily limit', 'Today\'s total turns red over this.',
        selectOf(opts([60, 120, 150, 180, 240, 300, 360, 480], s.dailyLimitMin, hours), String(s.dailyLimitMin), (n) => save({ dailyLimitMin: Number(n) }, 'Daily limit'), 'Daily limit')),
      row('Nudge', `A small message when the session turns red: "${s.sessionWarnMin} minutes — time to rest your neck". No sound.`, segOf('Nudge', OFF_ON, s.nudge ? 'on' : 'off', (v) => save({ nudge: v === 'on' }, 'Nudge'))),
      row('Spoken nudge', 'Also one short spoken line then, only while spoken replies are on.', segOf('Spoken nudge', OFF_ON, s.nudgeVoice ? 'on' : 'off', (v) => save({ nudgeVoice: v === 'on' }, 'Spoken nudge'))),
    );
  };
  paintBreaks();

  // ---- the watchdog (per agent, on the server: GET / POST /api/watchdog) ----
  const wdEl = h('div', { class: 'set-row' }, h('div', { class: 'small muted' }, 'Loading…'));
  const wdSt = status(); // made once: the result of the last change, beside the two controls
  const paintWatchdog = (w) => {
    if (!w) return wdEl.replaceChildren(h('div', { class: 'small muted' }, 'Not available'));
    const post = async (patch) => {
      wdSt.set('Saving…', 'busy');
      try {
        const r = await fetch('/api/watchdog', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) });
        const j = await r.json().catch(() => null);
        if (!r.ok) throw new Error(j?.error ?? `HTTP ${r.status}`);
        keepFocus(wdEl, () => paintWatchdog(j));
        saved(wdSt);
      } catch (e) {
        // Not saved: the controls show what the server has again, and the reason is beside them.
        keepFocus(wdEl, () => paintWatchdog(w));
        wdSt.set(e?.message ?? 'Could not save', 'down');
        o.toast(e?.message ?? 'Could not save', 2500);
      }
    };
    const mins = [5, 10, 15, 20, 30, 60];
    if (!mins.includes(w.minutes)) mins.push(w.minutes), mins.sort((a, b) => a - b);
    wdEl.replaceChildren(
      h('div', {}, h('b', {}, 'Watchdog'), h('div', { class: 'small muted' }, 'While workers or jobs run, the assistant checks on them every few minutes and fixes what is stuck. All-OK checks stay out of the chat; you hear about it only when something went wrong.')),
      withStatus(wdSt,
        segOf('Watchdog', OFF_ON, w.on ? 'on' : 'off', (v) => post({ on: v === 'on' })),
        selectOf(mins.map((m) => [String(m), `every ${m} min`]), String(w.minutes), (m) => post({ minutes: Number(m) }), 'Watchdog interval')));
  };
  fetch('/api/watchdog').then((r) => (r.ok ? r.json() : null)).then(paintWatchdog, () => paintWatchdog(null));

  // ---- about (GET /api/about, server/about.ts): this agent's Kriya and the Claude Code it runs (item 82) ----
  const aboutEl = h('div', { class: 'set-about' }, h('div', { class: 'small muted' }, 'Loading…'));
  const paintAbout = (a) => {
    if (!a) return aboutEl.replaceChildren(h('div', { class: 'small muted' }, 'Not available'));
    const cc = a.claudeCode ?? {};
    const row = (title, value, note, key) => h('div', { class: 'set-row', 'data-about': key }, h('div', {}, h('b', {}, title), note ? h('div', { class: 'small muted' }, note) : null), h('span', { class: 'mono' }, value));
    const ccNote = cc.note || (!cc.version ? '' : cc.version === cc.pinned ? 'the version Kriya is built and tested with' : `Kriya is tested with ${cc.pinned}`);
    aboutEl.replaceChildren(row('Kriya', a.kriya ?? '—', HEADLINE, 'kriya'), row('Claude Code', cc.version ?? 'not found', ccNote, 'claude-code'));
  };
  fetch('/api/about').then((r) => (r.ok ? r.json() : null)).then(paintAbout, () => paintAbout(null));

  // KB6: the keyboard's keys have their own place (⋯ → Keyboard shortcuts); this section is the clicker's buttons.
  const kbdRow = () => o.shortcuts
    ? h('div', { class: 'cl-kbd set-row' },
        h('div', {}, h('b', {}, 'Keyboard'), h('div', { class: 'small muted' }, 'Every action with its keyboard keys (Tab and F8 talk and send, Ctrl + ← / → for the tabs, Alt + R for review mode …) and these clicker buttons side by side: Keyboard shortcuts, also in the ⋯ menu.')),
        h('button', { type: 'button', onclick: () => (dlg.addEventListener('close', () => o.shortcuts(), { once: true }), dlg.close()) }, icon('keyboard'), 'Keyboard shortcuts…'))
    : null;
  const focusNote = () => {
    if (!focusAction) return null;
    const label = actionLabel(focusAction);
    return h('p', { class: 'cl-focusnote small', role: 'status' }, icon('presentation'), clickerRowsFor(focusAction, bindings).length
      ? `${label}: its buttons are highlighted below. Change how they are pressed or what they do, or Learn a button for it.`
      : `No clicker button runs ${label} yet: Learn a button, press it on the clicker, and ${label} is already chosen.`);
  };
  const padEl = padSettings();
  const sections = () => [
    h('section', { class: 'set-sec' },
      h('h3', {}, icon('presentation'), 'Clicker'),
      statusEl,
      h('p', { class: 'small muted cl-where' }, `Learn your presenter's buttons (for example a Norwii N9S over Bluetooth): press one, choose what it does, everywhere or only in review mode. ${clickerWhere() === 'staff' ? 'Saved for you: the same buttons in every agent and on the desktop app.' : 'Saved in this browser.'} Press a mapped button any time to see its row light up, or open the Playground to see what each press would do in Normal and Review mode.`),
      focusNote(),
      learnEl,
      listEl,
      kbdRow(),
      hostEl,
      bridgeEl,
      phoneKeysRow(),
      browserWatchRow()),
    // The game controller's remap screen (web/gamepad.js, item 98).
    h('section', { class: 'set-sec', 'data-sec': 'gamepad' }, h('h3', {}, icon('gamepad-2'), 'Gamepad'), padEl),
    h('section', { class: 'set-sec' }, h('h3', {}, icon('tv'), 'Display'), tvRow(), compactRow()),
    h('section', { class: 'set-sec', 'data-sec': 'voice' }, h('h3', {}, icon('mic'), 'Voice'), handsFreeRow(), pauseRow(), awakeRow(), sendRecRow(), voiceOnlyRow()),
    o.saveActivity ? h('section', { class: 'set-sec', 'data-sec': 'breaks' }, h('h3', {}, icon('clock'), 'Break reminders'), breaksEl) : null,
    h('section', { class: 'set-sec' }, h('h3', {}, icon('bot'), 'Watchdog'), wdEl),
    h('section', { class: 'set-sec', 'data-sec': 'about' }, h('h3', {}, icon('server'), 'About'), aboutEl),
  ];

  const body = h('div', { class: 'set-body' });
  body.replaceChildren(...sections());
  dlg = h('dialog', { class: 'settings', 'aria-label': 'Settings' },
    h('div', { class: 'set-head' }, h('span', { class: 'kicker' }, h('span', { class: 'slashes' }, '//'), ' Settings'), h('button', { type: 'button', class: 'ghost icon-btn', 'aria-label': 'Close', title: 'Close', onclick: () => dlg.close() }, icon('x'))),
    body);
  document.body.append(dlg);
  paintStatus();
  paintList();
  paintLearn();
  const tick = setInterval(paintStatus, 1000);
  const offStatus = onClickerStatus(paintStatus);
  void refreshHostClicker(); // where each machine's presses go now (R20: this window or another)
  setCapture(onRaw);
  dlg.addEventListener('close', () => {
    clearInterval(tick);
    offStatus();
    cap.cancel();
    setCapture(null);
    padEl.cleanup();
    dlg.remove();
    dlg = null;
  });
  dlg.showModal();
  if (tab === 'clicker' && focusAction) {
    const first = listEl.querySelector('.cl-row--focus');
    if (first) {
      first.scrollIntoView({ block: 'center' });
      first.querySelectorAll('select')[1]?.focus({ preventScroll: true });
    } else {
      learnEl.scrollIntoView({ block: 'center' });
      learnEl.querySelector('button.primary')?.focus({ preventScroll: true });
    }
  }
  if (tab === 'display') body.querySelector('.seg button')?.focus();
  if (tab === 'gamepad') body.querySelector('[data-sec="gamepad"]')?.scrollIntoView({ block: 'start' });
  if (tab === 'voice') {
    const sec = body.querySelector('[data-sec="voice"]');
    sec?.scrollIntoView({ block: 'start' });
    sec?.querySelector('.seg button[aria-checked="true"]')?.focus({ preventScroll: true });
  }
  if (tab === 'breaks') {
    const sec = body.querySelector('[data-sec="breaks"]');
    sec?.scrollIntoView({ block: 'start' });
    sec?.querySelector('select')?.focus({ preventScroll: true });
  }
  return dlg;
}
