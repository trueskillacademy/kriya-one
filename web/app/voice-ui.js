// The voice's own chrome: the speaker button (spoken replies on / off, desk.pause), the listening pill, hands-free
// listening, and the voice status chip with the check behind it.
import { cancelHint } from '/ui/clicker.js';
import { micVoiceState, setMicState } from '/ui/composermic.js';
import { icon } from '/ui/icons.js';
import { handsFree, handsFreeState, holdFlash, micAvailable, onHandsFree, onSpeaking, onVoice, recalibrateHandsFree, setHandsFree, stopListening, stopSpeaking, voice, voiceStatusSeen } from '/ui/voice.js';
import { handsFreeAutoSend, setHandsFreeAutoSend } from '/ui/voiceprefs.js';
import { disclosure } from '/ui/kit/kit.js';
import { micState, nativeDownloadText, onVoiceStatus, setNativeBootstrap, voiceStatusNow, warmVoice } from '/ui/voicestatus.js';
import { api } from '/ui/app/api.js';
import { frame } from '/ui/app/canvas.js';
import { companionOpen, onCompanionClosed } from '/ui/app/companion.js';
import { $body, h, toast } from '/ui/app/dom.js';
import { reviewOn, S } from '/ui/app/state.js';
import { renderBlob } from '/ui/app/status-dot.js';
import { $talk, talkToAssistant } from '/ui/app/talk.js';
import { cancelAuto, scheduleAuto } from '/ui/app/updates.js';

// ---------------- voice and hands-free ----------------

const $speakBtn = document.getElementById('btn-speak');

function renderSpeakBtn() {
  $speakBtn.classList.toggle('off', !S.speakOn);
  $speakBtn.replaceChildren(icon(S.speakOn ? 'volume-2' : 'volume-x'));
  $speakBtn.setAttribute('aria-pressed', String(S.speakOn));
  $speakBtn.title = S.speakOn ? 'Spoken replies on (replies to what you say are read aloud)' : 'Spoken replies off';
}
$speakBtn.onclick = () => {
  S.speakOn = !S.speakOn;
  if (!S.speakOn) stopSpeaking();
  try {
    localStorage.setItem('upa.speak', S.speakOn ? '1' : '0');
  } catch {}
  renderSpeakBtn();
  if (S.speakOn) scheduleAuto();
};
renderSpeakBtn();

// desk.pause / desk.resume from the assistant (web/desk.js): voice and mic off on this panel, back on (as saved).
// Paused, no update plays by itself (even if the speaker button is turned on again); resumed, the waiting ones play.
export function deskPause() {
  S.deskPaused = true;
  cancelAuto();
  if (voice.state === 'rec' || voice.state === 'busy') stopListening(false);
  stopSpeaking();
  S.speakOn = false;
  renderSpeakBtn();
}
export function deskResume() {
  S.deskPaused = false;
  try {
    S.speakOn = localStorage.getItem('upa.speak') !== '0';
  } catch {}
  renderSpeakBtn();
  scheduleAuto();
}

// The listening pill.
const $vo = document.getElementById('voice-overlay');
/** A touch screen without a keyboard or mouse (a phone): no "Press Esc" there. */
const touchOnly = () => matchMedia('(hover: none) and (pointer: coarse)').matches;
let voTick = null;
let busyPollT = null;
function syncBusyNativePoll(state) {
  const want = voiceEngine === 'native' && state === 'busy';
  if (want && !busyPollT) {
    const tick = async () => {
      if (voice.state !== 'busy' || voiceEngine !== 'native') return void stopBusyNativePoll();
      try {
        const st = await api('/api/voice/status');
        if (st?.engine === 'native') {
          const dl = st?.native?.status?.downloading ?? st?.bootstrap?.downloading ?? null;
          setNativeBootstrap(st?.bootstrap ?? null, dl);
        }
      } catch {}
      if (voice.state === 'busy' && voiceEngine === 'native') busyPollT = setTimeout(tick, 750);
      else busyPollT = null;
    };
    busyPollT = setTimeout(tick, 350);
  } else if (!want && busyPollT) {
    stopBusyNativePoll();
  }
}
function stopBusyNativePoll() {
  clearTimeout(busyPollT);
  busyPollT = null;
}
function renderOverlay(v) {
  syncBusyNativePoll(v.state);
  $talk.classList.toggle('rec', v.state === 'rec');
  micVoiceState(v.state);
  renderBlob();
  for (const b of document.querySelectorAll('.review-ctl .rc-talk')) b.classList.toggle('rec', v.state === 'rec');
  // Only when it changes (this runs on every frame of a take's level meter): a click whose mouse-down landed on a
  // node that is gone by mouse-up is no click at all, and Send would need two tries.
  const face = v.state === 'rec' ? 'send' : 'mic';
  if ($talk.dataset.face !== face) {
    $talk.dataset.face = face;
    $talk.replaceChildren(icon(face), h('span', { class: 'lbl' }, face === 'send' ? 'Send' : 'Talk'));
  }
  if (v.state === 'idle' && !v.status) {
    $vo.hidden = true;
    clearInterval(voTick);
    voTick = null;
    return;
  }
  if (v.state === 'rec' && !voTick) voTick = setInterval(() => renderOverlay(voice), 500);
  if (v.state !== 'rec' && voTick) {
    clearInterval(voTick);
    voTick = null;
  }
  const secs = v.state === 'rec' ? (performance.now() - v.startedAt) / 1000 : 0;
  const live = v.live.length > 260 ? '…' + v.live.slice(-260).replace(/^\S*\s/, '') : v.live;
  // NAT-UX3: surface live on-demand native model download progress inside the Transcribing… pill.
  const vs = voiceStatusNow();
  const nativeDl =
    v.state === 'busy' && voiceEngine === 'native' && vs.engine === 'native'
      ? vs.downloading || (vs.bootstrap?.state === 'downloading_models' ? vs.bootstrap : null)
      : null;
  const statusLine =
    v.state === 'rec'
      ? `● ${Math.floor(secs / 60)}:${String(Math.floor(secs % 60)).padStart(2, '0')}${v.warn ? ` · ${v.warn}` : ''}`
      : nativeDl
        ? nativeDownloadText(nativeDl) || vs.text || v.status
        : v.status;
  const progressVal = v.progress != null ? v.progress : nativeDl && typeof vs.progress === 'number' ? vs.progress : null;
  $vo.hidden = false;
  $vo.className = `voice-overlay${v.target?.kind === 'item' ? ' item' : ''}`;
  // In review mode, above the bars under the item (approval, Point & say), so they stay readable.
  const gap = reviewOn() && frame && $body.contains(frame.el) ? innerHeight - frame.el.getBoundingClientRect().bottom : 0;
  $vo.style.bottom = gap > 1 ? `${Math.round(gap) + 12}px` : '';
  $vo.replaceChildren(...[
    h('div', { class: 'vo-row' },
      h('div', { class: `vo-dot${v.state === 'rec' ? ' rec' : ''}` }, v.state === 'busy' ? '…' : icon(v.target?.kind === 'item' ? 'panel-top' : 'mic')),
      h('div', { class: 'vo-main' },
        h('div', { class: 'vo-status' }, statusLine, v.target ? h('span', { class: 'to' }, `→ ${v.target.label}`) : null),
        v.hint ? h('div', { class: 'vo-hint' }, v.hint) : null,
        // A failure's technical words (0.4.9 R10b): behind a small "details"; open, the line stays until it is closed.
        v.state === 'idle' && v.detail ? disclosure({ summary: 'details', attrs: { class: 'k-disclosure--plain vo-details' }, onToggle: holdFlash }, h('code', { class: 'vo-detail-text' }, v.detail)) : null,
        // Esc stops and drops the take (web/clicker.js escCancel); a clicker button only when the user mapped cancel to one.
        v.state === 'rec' && !touchOnly() ? h('div', { class: 'vo-cancel' }, cancelHint()) : null),
      v.state === 'rec' ? h('div', { class: 'vo-bars' }, (v.level.length ? v.level : new Array(28).fill(0)).map((l) => h('i', { style: `height:${Math.max(4, l * 32)}px` }))) : null),
    progressVal != null ? h('div', { class: 'vo-progress', role: 'progressbar', 'aria-valuenow': String(Math.round(progressVal * 100)) }, h('i', { style: `width:${(progressVal * 100).toFixed(1)}%` })) : null,
    live ? h('div', { class: 'vo-live', style: v.state === 'rec' ? 'opacity:.8' : '' }, live) : null,
  ].filter(Boolean));
}

export let voiceEngine = 'servers';
/** Hands-free listening: migrated from legacy upa.handsFree / autoStop, works for ALL voice modes. */
function handsFreeWanted(st) {
  return !companionOpen() && handsFreeAutoSend(st); // COMPANION1: its window listens then, this one doesn't
}
export function setHandsFreeEnabled(on) {
  const want = !!on;
  setHandsFreeAutoSend(want);
  void setHandsFree(want, talkToAssistant, { calibrate: true });
  if (!want) toast('Hands-free off', 2200);
}
export function toggleHandsFree() {
  setHandsFreeEnabled(!handsFree());
}

// ---- NAT-HANDSFREE1: calibration & listening status pop-up (popover="manual") ----
let $hfPop = null;
function ensureHfPopover() {
  if ($hfPop && $hfPop.isConnected) return $hfPop;
  $hfPop = h('div', { id: 'hf-popover', class: 'hf-pop', popover: 'manual', role: 'status', 'aria-live': 'polite' });
  document.body.append($hfPop);
  return $hfPop;
}
export function renderHandsFreePopover(st = handsFreeState()) {
  if (!st || st.phase === 'off') {
    if ($hfPop) {
      try {
        $hfPop.hidePopover?.();
      } catch {}
      $hfPop.classList.remove('hf-pop--open');
      $hfPop.hidden = true;
    }
    return;
  }
  const el = ensureHfPopover();
  el.hidden = false;
  el.dataset.phase = st.phase;
  if (st.phase === 'calibrating') {
    el.replaceChildren(
      h('span', { class: 'hf-dot hf-dot--cal', 'aria-hidden': 'true' }),
      h('div', { class: 'hf-copy' },
        h('strong', { class: 'hf-title' }, 'Calibrating background noise…'),
        h('span', { class: 'hf-sub' }, 'Stay quiet for a moment')),
      h('div', { class: 'hf-bar', 'aria-hidden': 'true' }, h('i')),
    );
  } else {
    el.replaceChildren(
      h('span', { class: 'hf-dot hf-dot--live', 'aria-hidden': 'true' }),
      h('div', { class: 'hf-copy' },
        h('strong', { class: 'hf-title' }, 'Listening'),
        h('span', { class: 'hf-sub' }, 'Hands-free · sends when you pause')),
      h('button', { type: 'button', class: 'hf-recal', 'data-hf-recalibrate': '', onclick: () => recalibrateHandsFree() }, 'Re-calibrate'),
    );
  }
  try {
    if (!el.matches(':popover-open')) el.showPopover?.();
  } catch {
    el.classList.add('hf-pop--open');
  }
}
onHandsFree(renderHandsFreePopover);
onCompanionClosed(() => void checkVoice()); // hands-free again, if it was on

// Voice in this browser: is it ready? (web/voicestatus.js, item U8) The chip says "Voice loading… speech recognition
// ✓ · voice 60%", then "Voice ready" for a moment; the Talk button says why it isn't ready yet (a press records and
// waits for speech recognition, web/voice.js). The composer's mic gets the same status (micState).
let voiceProblems = [];
let voiceProblemTitle = '';
let readyUntil = 0;
let readyT = null;
let lastPhase = '';
let nativePollT = null;
const TALK_TITLE = $talk.title;
function renderVoiceChip(st = voiceStatusNow()) {
  const el = document.getElementById('voice-status');
  const browserVoice = voiceEngine === 'browser' && st.engine === 'browser';
  const nativeVoice = voiceEngine === 'native' && st.engine === 'native';
  const managed = browserVoice || nativeVoice;
  if (managed && st.phase === 'ready' && lastPhase && lastPhase !== 'ready') {
    readyUntil = Date.now() + 2800;
    clearTimeout(readyT);
    readyT = setTimeout(() => renderVoiceChip(), 2900);
  }
  lastPhase = managed ? st.phase : '';
  const loading = managed && (st.phase === 'loading' || st.phase === 'error');
  const ready = managed && st.phase === 'ready' && Date.now() < readyUntil;
  const say = loading || ready ? st.text : '';
  el.hidden = !voiceProblems.length && !say;
  el.classList.toggle('loading', loading);
  el.classList.toggle('ready', ready && !loading && !voiceProblems.length);
  el.classList.toggle('failed', managed && st.phase === 'error');
  el.style.setProperty('--vprog', `${Math.round((st.progress ?? 0) * 100)}%`);
  el.replaceChildren(h('span', { class: 'vs-long' }, [...voiceProblems, say].filter(Boolean).join(' · ')));
  el.title = say
    ? nativeVoice
      ? st.bootstrap?.engineSummary
        ? `${st.text} · ${st.bootstrap.engineSummary}`
        : st.text
      : `${st.text}${st.ms !== null && ready ? ` (${(st.ms / 1000).toFixed(1)} s${st.cold ? ', downloaded' : ', from this browser’s cache'})` : ''}`
    : voiceProblemTitle;
  const mic = micState(st, voice);
  $talk.dataset.mic = mic.state;
  $talk.classList.toggle('loading', mic.state === 'loading');
  $talk.style.setProperty('--vprog', `${Math.round((mic.progress ?? 0) * 100)}%`);
  const keys = $talk.dataset.keys ?? 'Tab or F8'; // the keyboard's talk keys (web/app/controls.js talkHint)
  $talk.title = mic.state === 'loading' && mic.why ? `${mic.why}${keys ? ` (${keys})` : ''}` : $talk.dataset.title ?? TALK_TITLE;
  // The composer's mic (U7) follows it: loading (with its ring) until speech recognition is ready, then ready.
  // Listening and transcribing come from the recorder itself (renderOverlay → micVoiceState).
  if (mic.state === 'loading') setMicState('loading', mic.progress, mic.why);
  else setMicState('ready');
}

async function checkVoice() {
  clearTimeout(nativePollT);
  nativePollT = null;
  const st = await api('/api/voice/status').catch(() => null);
  voiceStatusSeen(st);
  const el = document.getElementById('voice-status');
  const problems = [];
  voiceEngine = st?.engine ?? 'servers';
  // Voice in this browser (Kriya One): nothing to be offline; hands-free listening as this browser last had it. The
  // models load now (once per page; the same settings again are a no-op), so the first take isn't a cold one; a heavy
  // speech-to-text model (Fluid Speech Mini, Parakeet Ultra) waits for the first take (lazyAsr).
  if (voiceEngine === 'browser') {
    if (!micAvailable()) problems.push('mic needs HTTPS or localhost');
    voiceProblems = problems;
    voiceProblemTitle = st?.httpsUrl ? `Open ${st.httpsUrl}` : 'Open Kriya One on localhost or over HTTPS';
    void warmVoice({ lazyAsr: true });
    renderVoiceChip();
    if (handsFreeWanted(st) && !handsFree()) void setHandsFree(true, talkToAssistant);
    return;
  }
  if (voiceEngine === 'native') {
    if (!micAvailable()) problems.push('mic needs HTTPS or localhost');
    voiceProblems = problems;
    voiceProblemTitle = st?.httpsUrl ? `Open ${st.httpsUrl}` : 'Open Kriya One on localhost or over HTTPS';
    const bs = st?.bootstrap ?? null;
    const dl = st?.native?.status?.downloading ?? bs?.downloading ?? null;
    if (bs || dl) setNativeBootstrap(bs, dl);
    const activeStates = new Set(['checking', 'downloading_engine', 'downloading_models', 'testing']);
    if ((bs && activeStates.has(bs.state)) || dl) {
      nativePollT = setTimeout(checkVoice, 1500);
      renderVoiceChip();
      return;
    }
    if (st && !st.asr && !bs) problems.push('voice not installed yet');
    voiceProblems = problems;
    renderVoiceChip();
    if (handsFreeWanted(st) && !handsFree()) void setHandsFree(true, talkToAssistant);
    return;
  }
  voiceProblems = [];
  if (handsFreeWanted(st) && !handsFree()) void setHandsFree(true, talkToAssistant);
  // configured false: no such service in the launchpad's Settings → Services (off), else set up but not answering.
  const off = (k) => st?.configured && !st.configured[k];
  // A server down with the browser fallback on (0.4.7 U11): that half runs in this browser, and the chip says so.
  const fb = (k) => !!st?.fallback && !off(k);
  if (st && !st.asr) problems.push(off('asr') ? 'speech recognition off' : fb('asr') ? 'speech recognition: this browser’s (server down)' : 'speech recognition offline');
  if (st && !st.tts) problems.push(off('tts') ? 'TTS off' : fb('tts') ? 'voice: this browser’s (server down)' : 'TTS offline');
  if (!micAvailable()) problems.push('mic needs HTTPS');
  el.hidden = !problems.length;
  el.classList.remove('loading', 'ready', 'failed');
  el.textContent = problems.join(' · ');
  // Kriya One has no launchpad: its voice servers are in its own settings (/setup).
  const where = S.mode === 'one' ? 'Kriya One settings → Voice (the ⋯ menu)' : 'the launchpad: Settings → Services';
  el.title = !micAvailable() && st?.httpsUrl ? `Open ${st.httpsUrl}` : off('asr') || off('tts') ? `Set up the speech services in ${where}` : `Start the speech services (speech-to-text and text-to-speech), or check them in ${where}`;
}

/** Boot (app.js): follow the recorder and the speech, and check the voice now and every minute. */
export function wireVoice() {
  onVoice(renderOverlay);
  onSpeaking((on) => ($speakBtn.classList.toggle('speaking', on), renderBlob()));
  onVoiceStatus((st) => {
    renderVoiceChip(st);
    if (voice.state === 'busy' && voiceEngine === 'native') renderOverlay(voice);
  });
  onVoice(() => renderVoiceChip());
  // Back to the app (another app or tab was in front): the models are still loaded in this page; if the worker went
  // (the GPU was lost) or loading failed, it starts again and the chip says so.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || voiceEngine !== 'browser') return;
    const st = voiceStatusNow();
    if (st.phase === 'error' || st.phase === 'idle') void warmVoice({ lazyAsr: true });
  });
  checkVoice();
  setInterval(checkVoice, 60_000);
}
