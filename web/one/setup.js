// Kriya One's first run (web/one.html, server/one.ts): the steps password (on another device with the setup code
// the installer printed; on the machine Kriya One runs on without it: server/onethismachine.ts) → name
// and brand → the engine and its sign-in → voice (and its models' warm-up) → done. The cards of steps 2 to 4 are the
// settings' own (cards/brand.js, cards/engine.js, cards/voice.js, cards/vocab.js), made with a "next".
import { HEADLINE, SUBLINE } from '../help/tagline.js';
import { configureBrowserVoice } from '../onevoice.js';
import { onVoiceStatus, warmVoice } from '../voicestatus.js';
import { api } from './core.js';
import { load, pending, render, S, setStep, step } from './state.js';
import { $app, busy, h, msg, pwEye, restartNotice, say } from './ui.js';
import { themePicker } from './cards/appearance.js';
import { brandCard } from './cards/brand.js';
import { engineCard, engineOf } from './cards/engine.js';
import { vocabCard } from './cards/vocab.js';
import { voiceCard } from './cards/voice.js';

const code = new URLSearchParams(location.search).get('code') || '';
const STEPS = ['Password', 'Name & brand', 'Engine', 'Voice', 'Done'];

function steps() {
  return h('ol', { class: 'steps', 'aria-label': 'Steps' }, STEPS.map((s, i) => h('li', { class: i === step ? 'on' : i < step ? 'done' : '' }, `${i + 1}. ${s}`)));
}

function passwordSetup() {
  // The setup code only from another device (the server decides, and checks it again on Set password).
  const needCode = pending?.codeNeeded !== false;
  const $code = needCode ? h('input', { name: 'code', autocomplete: 'off', placeholder: 'ABCD-EFGH', value: code, required: true, 'aria-label': 'Setup code' }) : null;
  const $pw = h('input', { type: 'password', name: 'password', autocomplete: 'new-password', minlength: '8', required: true, 'aria-label': 'Password' });
  const $pw2 = h('input', { type: 'password', name: 'password2', autocomplete: 'new-password', required: true, 'aria-label': 'Password again' });
  const $m = msg();
  const $go = h('button', { class: 'primary', type: 'submit' }, 'Set password');
  return h(
    'form',
    {
      class: 'card',
      onsubmit: (e) => {
        e.preventDefault();
        if ($pw.value !== $pw2.value) return say($m, 'The two passwords are not the same.', 'err');
        busy($go, async () => {
          try {
            await api('/api/one/setup/password', { code: $code?.value ?? '', password: $pw.value });
            history.replaceState(null, '', '/setup');
            await load();
            setStep(1);
            render();
          } catch (err) {
            say($m, err.message, 'err');
          }
        });
      },
    },
    h('h2', {}, 'Choose a password'),
    pending?.startedAgain ? h('p', { class: 'msg err', 'data-started-again': '' }, 'Kriya One started again without the settings it had: it found its folder not its own and kept it aside (the log says where). Choose a password to set it up again.') : null,
    h('p', { class: 'muted small' }, 'You sign in to this assistant with it. Kriya One keeps only a hash of it, in its own folder.'),
    needCode ? h('label', {}, 'Setup code ', h('span', { class: 'muted' }, '(you are setting this up from another device: the code is in the install output, or run kriya-one open on the computer Kriya One runs on)'), $code) : null,
    h('div', { class: 'grid2' }, h('label', {}, 'Password', pwEye($pw)), h('label', {}, 'Again', pwEye($pw2))),
    h('p', { class: 'muted small' }, '8 or more characters.'),
    h('div', { class: 'row' }, $go),
    $m,
  );
}

// ---------------------------------------------------------------- setup: the voice models, downloaded and warmed up

let warming = false; // setup's Voice step, after "Save and continue": the models' progress (voiceWarmCard)
let unWarm = null;

/** "Downloading voice model… 120/300 MB" → "Setting up…" → "Ready", with Skip (they go on loading meanwhile). */
function voiceWarmCard(next) {
  configureBrowserVoice(S);
  const $bar = h('div', { class: 'qbar', role: 'progressbar', 'aria-label': 'Voice models', 'aria-valuemin': '0', 'aria-valuemax': '100' }, h('i', { style: 'width:0%' }));
  const $line = h('p', { class: 'vw-line', 'data-voice-warm': 'line', role: 'status', 'aria-live': 'polite' }, 'Starting…');
  const $parts = h('p', { class: 'small muted', 'data-voice-warm': 'parts' });
  const $m = msg();
  const $skip = h('button', { type: 'button', 'data-voice-warm': 'skip' }, 'Skip: keep loading in the background');
  const $go = h('button', { class: 'primary', type: 'button', disabled: true, 'data-voice-warm': 'continue' }, 'Continue');
  const leave = () => {
    unWarm?.();
    unWarm = null;
    warming = false;
    next();
  };
  $skip.addEventListener('click', leave);
  $go.addEventListener('click', leave);
  let auto = null;
  unWarm?.();
  unWarm = onVoiceStatus((st) => {
    const p = Math.round((st.progress ?? 0) * 100);
    // Not rounded to a whole percent: with "1/96 MB" in the line the bar is at 0.5 %, not an empty 0 %.
    $bar.firstChild.style.width = `${Math.min(100, Math.max(0, (st.progress ?? 0) * 100)).toFixed(3)}%`; // (never 1e-7: no exponent in CSS)
    $bar.setAttribute('aria-valuenow', String(p));
    $line.textContent = st.detail || 'Starting…';
    $parts.textContent = st.phase === 'loading' ? st.text.replace(/^Voice loading… /, '') : st.phase === 'ready' ? `Speech recognition on ${String(st.parts.asr.device ?? '').toUpperCase()}, voice on ${String(st.parts.tts.device ?? '').toUpperCase()} · ${(st.ms / 1000).toFixed(1)} s${st.cold ? '' : ' (from this browser’s cache)'}` : '';
    $bar.classList.toggle('low', st.phase === 'error');
    if (st.phase === 'error') say($m, `${st.detail} You can go on and try again later in Settings → Voice.`, 'err');
    $go.disabled = st.phase !== 'ready' && st.phase !== 'error';
    $skip.hidden = st.phase === 'ready' || st.phase === 'error';
    // Ready: on to the last step by itself, after a moment to read "Ready".
    if (st.phase === 'ready' && auto === null) auto = setTimeout(() => $go.isConnected && warming && leave(), 1200);
  });
  void warmVoice();
  return h(
    'section',
    { class: 'card', 'data-voice-warm': 'card' },
    h('h2', {}, 'Getting your voice ready'),
    h('p', { class: 'muted small' }, 'The speech-to-text and voice models download into this browser once and warm up now, so talking works the moment the chat opens. Next time they load from this browser’s cache.'),
    $bar,
    $line,
    $parts,
    $m,
    h('div', { class: 'row' }, $skip, $go),
  );
}

/** The last step: the voice models still loading (Skip) say how far they are. */
function voiceBackgroundNote() {
  const $p = h('p', { class: 'small muted', 'data-voice-warm': 'background', hidden: true });
  const off = onVoiceStatus((st) => {
    if (!$p.isConnected && $p.dataset.shown) return off();
    $p.hidden = st.engine !== 'browser' || st.phase === 'idle';
    if ($p.hidden) return;
    $p.dataset.shown = '1';
    $p.textContent = st.phase === 'ready' ? 'Voice ready.' : st.phase === 'error' ? st.text : `${st.text}: it goes on loading in the chat if you open it now.`;
  });
  return $p;
}

function doneCard() {
  const $go = h('button', { class: 'primary', type: 'button' }, 'Open the chat');
  const $m = msg();
  $go.addEventListener('click', () =>
    busy($go, async () => {
      const r = await api('/api/one/setup/finish', {});
      // Finished onto another engine than the one Kriya One started on: it restarts onto it first.
      if (r.restart) return restartNotice($m, `Kriya One restarts to run on ${engineOf().label}…`, '/', false);
      location.href = '/';
    }),
  );
  const v = S.voice;
  return h(
    'div',
    { class: 'card' },
    h('h2', {}, `${S.name || 'Your assistant'} is ready`),
    h('ul', { class: 'list' }, h('li', {}, 'Password', h('span', { class: 'pill ok' }, 'set')), h('li', {}, 'Name and brand', h('span', { class: 'pill ok' }, S.org ? `${S.name} · ${S.org}` : S.name || 'Kriya')), h('li', {}, 'Engine', h('span', { class: `pill ${engineOf().signedIn ? 'ok' : ''}`, 'data-engine-done': engineOf().id }, engineOf().id === 'local' ? `Local model · ${S.engine.chosen?.model || ''} · no sign-in needed` : `${engineOf().label} · ${engineOf().signedIn ? 'signed in' : 'not signed in yet'}`)), h('li', {}, 'Voice', h('span', { class: `pill ${v.effective !== 'off' ? 'ok' : ''}` }, v.effective === 'native' ? 'native background service' : v.effective === 'browser' ? 'in this browser' : v.effective === 'servers' && v.mode === 'servers' ? 'your servers' : 'off'))),
    h('p', { class: 'muted small' }, 'Change any of this later: the ⋯ menu → Kriya One settings, or /setup.'),
    h('div', { class: 'row' }, $go),
    $m,
  );
}

/** The first run's page: the password while there is none (S is null), then the step's card. */
export function renderSetup() {
  if (!S) {
    // No password yet: always the first step, whatever step this tab remembers (never "5. Done" over the password).
    if (step !== 0) setStep(0);
    sessionStorage.removeItem('kriya-one-step');
    $app.replaceChildren(h('div', {}, h('h1', {}, 'Set up Kriya One'), h('p', { class: 'one-tagline' }, h('b', {}, HEADLINE), ' ', SUBLINE), h('p', { class: 'muted' }, 'It runs in one container on this machine.'), steps()), passwordSetup());
    return;
  }
  const go = (n) => () => (setStep(n), render());
  if (step !== 3) warming = false;
  const body = [[themePicker({ setup: true }), brandCard(go(2))], engineCard(go(3)), warming ? voiceWarmCard(go(4)) : [voiceCard(go(4), () => ((warming = true), render())), vocabCard()], [doneCard(), voiceBackgroundNote()]][Math.max(0, step - 1)];
  $app.replaceChildren(...[h('div', {}, h('h1', {}, 'Set up Kriya One'), steps()), ...[body].flat(), step > 1 ? h('div', { class: 'row' }, h('button', { class: 'link', type: 'button', onclick: warming ? () => ((warming = false), unWarm?.(), (unWarm = null), render()) : go(step - 1) }, '← Back')) : null].filter(Boolean));
}
