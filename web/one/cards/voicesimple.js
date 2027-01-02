// SET2 Express › Voice: talk to your assistant, on one page and in plain words: on or off, its voice, the language you
// speak, hands-free, and Try it. Each change is saved at once, into the same settings the full Voice card writes
// (S.voice.native for the background voice on this computer, S.voice.browser for voice in this browser); where voice
// runs and with which models stays as chosen (Advanced › Voice).
import { browserPanel } from '../../onevoice.js';
import { DEFAULT_TTS, TTS_MODELS, WHISPER_LANGUAGES } from '../../browservoicelib.js';
import { toggle } from '../../kit/kit.js';
import { SILENCE_HINT, SILENCE_LABEL, silenceStep } from '../../silencestep.js';
import { modelState, savedText } from '../../modelstate.js';
import { api, panelCall } from '../core.js';
import { reload, render, S } from '../state.js';
import { runtimeCard } from '../runtimecard.js';
import { busy, h, live, msg, pill, say } from '../ui.js';

/** Where voice runs now: 'native' | 'browser' | 'servers' | 'off'. */
const where = () => S.voice.effective ?? 'off';
/** On: back to what was in use (the background voice when this computer has it, else this browser). */
const onMode = () => (S.voice.nativeAvailable ? 'native' : 'browser');

/** “Silence before sending”, kept in this browser and used at once (also in Advanced › Voice). */
export const silenceRow = (h) => h('div', { class: 'silence-row', 'data-silence': '' }, h('span', {}, h('b', {}, SILENCE_LABEL), h('span', { class: 'muted small' }, `For hands-free. ${SILENCE_HINT}. Kept in this browser.`)), silenceStep().el);

export function voiceSimpleCard() {
  const $m = msg();
  const $state = modelState({ match: (k) => /^(voice|browser)\./.test(k), call: panelCall });
  const $result = h('div', { class: 'small', 'data-voice-result': '' });
  const $card = h('section', { class: 'card voice-simple', 'data-voice-simple': '' });
  // The voice in force and its saved choices (the part the page writes back).
  const cfg = () => {
    const w = where();
    if (w === 'native') return { mode: 'native', key: 'native', v: { ...(S.voice.native ?? {}) } };
    if (w === 'browser') return { mode: 'browser', key: 'browser', v: { ...(S.voice.browser ?? {}) } };
    return { mode: w, key: null, v: {} };
  };
  const save = async (patchV, note) => {
    const c = cfg();
    try {
      const body = c.key ? { mode: c.mode, [c.key]: { ...c.v, ...patchV } } : { mode: c.mode };
      const r = await api('/api/one/voice', body);
      await reload();
      say($m, savedText(r, note), 'ok');
      draw();
      render();
    } catch (err) {
      say($m, err.message, 'err');
      draw();
    }
  };
  const setOn = async (on) => {
    try {
      if (!on) await api('/api/one/voice', { mode: 'off' });
      else if (onMode() === 'native') await api('/api/one/voice', { mode: 'native', native: { ...(S.voice.native ?? {}) } });
      else await api('/api/one/voice', { mode: 'browser', browser: { ...(S.voice.browser ?? {}) } });
      await reload();
      say($m, on ? 'Voice is on.' : 'Voice is off. You can still type.', 'ok');
      draw();
      render();
    } catch (err) {
      say($m, err.message, 'err');
      throw err;
    }
  };
  let browserTest = null; // made on the first Try it with voice in this browser (it loads the models there)
  const test = async () => {
    const c = cfg();
    $result.replaceChildren();
    say($m, 'Trying it: your assistant says a line, then hears it back…');
    try {
      if (c.mode === 'browser') {
        browserTest ??= browserPanel({ S, h, flat: true });
        await browserTest.test();
        $result.replaceChildren(h('p', {}, pill('ok', 'Speaking works'), ' ', pill('ok', 'Listening works')));
        return say($m, 'Voice works in this browser.', 'ok');
      }
      const r = await api('/api/one/voice/test', c.key ? { mode: c.mode, [c.key]: c.v } : {});
      const part = (name, x) => (x ? pill(x.ok ? 'ok' : 'warn', `${name} ${x.ok ? 'works' : 'didn’t work'}`) : null);
      $result.replaceChildren(h('p', {}, part('Speaking', r.tts), ' ', part('Listening', r.asr), r.asr?.ok && r.asr.text ? ` · it heard “${r.asr.text}”` : ''));
      say($m, r.ok ? 'Voice works.' : 'Something didn’t work. Voice may still be getting ready: try again in a minute, or ask a technical person to look under Advanced › Voice.', r.ok ? 'ok' : 'err');
    } catch (err) {
      say($m, `It didn’t work: ${err.message}`, 'err');
    }
  };
  const $silence = silenceRow(h);
  function draw() {
    const c = cfg();
    const on = c.mode !== 'off';
    const tts = c.v.tts && c.v.tts !== 'auto' ? c.v.tts : (S.voice.engine?.profile?.defaultTts ?? DEFAULT_TTS);
    const voices = Object.entries(TTS_MODELS[tts]?.voices ?? {});
    const ready = S.voice.engine?.autoSetup?.state;
    const needs = c.mode === 'native' ? S.voice.engine?.block?.needs : null;
    const $voice = h('select', { name: 'simple-voice', 'aria-label': 'Your assistant’s voice', disabled: !c.key || !voices.length || undefined, onchange: (e) => save({ ttsVoice: e.target.value }, 'Voice saved.') },
      h('option', { value: '', selected: !c.v.ttsVoice }, 'The usual voice'),
      voices.map(([v, l]) => h('option', { value: v, selected: c.v.ttsVoice === v }, l)));
    const $lang = h('select', { name: 'simple-language', 'aria-label': 'Language you speak', disabled: !c.key || undefined, onchange: (e) => save({ language: e.target.value }, 'Language saved.') },
      Object.entries(WHISPER_LANGUAGES).map(([v, l]) => h('option', { value: v, selected: (c.v.language || 'en') === v }, l)));
    const $hands = h('label', { class: 'choice' },
      h('input', { type: 'checkbox', name: 'simple-handsfree', checked: !!c.v.handsFree, disabled: !c.key || undefined, onchange: (e) => save({ handsFree: e.target.checked, autoStop: e.target.checked }, e.target.checked ? 'Hands-free is on.' : 'Hands-free is off.') }),
      h('span', {}, h('b', {}, 'Hands-free: send automatically when I stop talking'), h('span', { class: 'muted small' }, 'Just talk — sends automatically after a short pause, without pressing the mic button.')));
    const $test = h('button', { type: 'button', name: 'simple-voice-test', onclick: (e) => busy(e.currentTarget, test) }, 'Try it');
    $card.replaceChildren(...[
      h('h2', {}, 'Voice'),
      h('p', { class: 'muted small' }, 'Talk to your assistant and hear it answer. Changes are saved at once.'),
      toggle({ label: 'Talk to your assistant', checked: on, name: 'simple-voice-on', onChange: setOn }),
      on && needs ? runtimeCard({ h, api, needs, windowVoice: S.voice.fallback, onReady: () => void reload().then(draw) }) : on ? h('p', { class: 'small', 'data-voice-ready': ready ?? 'ok' }, ready === 'installing' || ready === 'testing' ? pill('warn', 'Getting your voice ready…') : ready === 'error' ? pill('warn', 'Voice needs a look') : pill('ok', 'Voice is ready')) : null,
      on && !c.key ? h('p', { class: 'note' }, 'Voice uses your own voice setup. A technical person can change it under Advanced › Voice.') : null,
      on ? h('div', { class: 'grid2' }, h('label', {}, 'Your assistant’s voice', $voice), h('label', {}, 'Language you speak', $lang)) : null,
      on ? $state : null,
      on ? $hands : null,
      on ? $silence : null,
      on && !needs ? h('div', { class: 'row' }, $test) : null,
      $result,
      $m,
    ].filter(Boolean));
  }
  draw();
  return live($card, draw);
}
