// "Silence before sending" as a small stepper: how long hands-free waits after the last word (web/voiceprefs.js keeps it in
// this browser, and web/voice.js uses a change at once). The same control stands in the voice gear of Kriya's window
// (web/universe/kriya/tools.js) and in Settings → Voice (web/one/cards/); each place brings its own styles (.silence-step).
import { PAUSE_SEC_DEFAULT, PAUSE_SEC_MAX, PAUSE_SEC_MIN } from './handsfree.js';
import { handsFreePauseSec, onVoicePrefs, setHandsFreePauseSec } from './voiceprefs.js';

export const SILENCE_LABEL = 'Silence before sending';
export const SILENCE_HINT = `How long I wait after your last word (usually ${PAUSE_SEC_DEFAULT.toFixed(1)} seconds)`;

/** { el, close }: close() when it leaves the page. */
export function silenceStep() {
  const make = (tag, attrs, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    e.append(...kids);
    return e;
  };
  const by = (n) => {
    // Not `disabled` at the end of the range: the keyboard would lose its place.
    const b = make('button', { type: 'button', 'data-step': String(n), 'aria-label': n < 0 ? 'Shorter' : 'Longer' }, n < 0 ? '−' : '+');
    b.onclick = () => b.getAttribute('aria-disabled') !== 'true' && setHandsFreePauseSec(handsFreePauseSec() + n / 10);
    return b;
  };
  const [less, more, value] = [by(-1), by(1), make('output', {})];
  const el = make('span', { class: 'silence-step', role: 'group', 'aria-label': SILENCE_LABEL }, less, value, more);
  const draw = () => {
    const v = handsFreePauseSec();
    value.textContent = `${v.toFixed(1)} s`;
    less.setAttribute('aria-disabled', String(v <= PAUSE_SEC_MIN));
    more.setAttribute('aria-disabled', String(v >= PAUSE_SEC_MAX));
  };
  let shown = false;
  const close = onVoicePrefs((k) => {
    if (el.isConnected) shown = true;
    else if (shown) return void close(); // its page is gone
    if (k === 'handsFreePauseSec') draw();
  });
  draw();
  return { el, close };
}
