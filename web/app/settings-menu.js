// The sliders button's menu (voice audio, voice feedback, updates, hands-free, clicker, TV layout, update the app)
// and settings(), which opens the Settings dialog with what it needs from the panel.
import { panelVersion, updatePanel } from '/ui/appupdate.js';
import { openPlayground } from '/ui/clickerplay.js';
import { cueSettings, playCue, setCueSetting, testCues } from '/ui/cue.js';
import { isDesk } from '/ui/desk.js';
import { icon } from '/ui/icons.js';
import { openSettings } from '/ui/settings.js';
import { openShortcuts } from '/ui/shortcutsui.js';
import { compressedMime, handsFree, OPUS_BPS, recalibrateHandsFree, setUploadFormat, uploadFormat } from '/ui/voice.js';
import { failedCount, openFailedRecordings } from '/ui/voicefailed.js';
import { api } from '/ui/app/api.js';
import { setBeeps } from '/ui/app/cues.js';
import { h, toast } from '/ui/app/dom.js';
import { setTv, tvOn } from '/ui/app/layout.js';
import { compactBar, setCompactBar } from '/ui/app/master-status.js';
import { S } from '/ui/app/state.js';
import { $timers, activity, gotActivity } from '/ui/app/timers.js';
import { aloudOn, autoOn, setAloud, setAutoOn } from '/ui/app/updates.js';
import { setHandsFreeEnabled, toggleHandsFree } from '/ui/app/voice-ui.js';
import { setVoiceOnly } from '/ui/app/voice-only.js';
import { wake } from '/ui/app/wake.js';

// Voice settings: how recordings upload and spoken replies download. Compressed (Opus) is about a tenth of WAV up
// and half of MP3 down, for slow connections.
export const $voiceOpts = document.getElementById('btn-voice-opts');
export const settings = (tab, focusAction) => openSettings({ focusAction, tv: tvOn, setTv, toast, compact: () => compactBar, setCompact: setCompactBar, activity: () => activity, saveActivity: (patch) => api('/api/activity', patch, 'PUT').then((v) => (gotActivity(v), v)), wake: () => wake.state(), voiceOnly: (on) => setVoiceOnly(on), setHandsFree: (on) => setHandsFreeEnabled(on), recalibrateHandsFree: () => recalibrateHandsFree() || setHandsFreeEnabled(true), shortcuts: () => openKeyboardShortcuts() }, tab);
/** ⋯ / the sliders menu / Settings → Clicker → Keyboard shortcuts (web/shortcutsui.js; KB6: its own place, for everyone). */
export const openKeyboardShortcuts = () => void openShortcuts({ openClicker: (action) => settings('clicker', action) });
let voMenu = null;
function closeVoiceOpts() {
  voMenu?.remove();
  voMenu = null;
  $voiceOpts.classList.remove('active');
  $voiceOpts.setAttribute('aria-expanded', 'false');
}
function openVoiceOpts() {
  closeVoiceOpts();
  const mime = compressedMime();
  const codec = !mime ? null : mime.includes('mp4') ? 'AAC' : 'Opus';
  const replyOpus = !!new Audio().canPlayType('audio/webm; codecs="opus"');
  const opt = (f, label, sub) =>
    h('button', { type: 'button', role: 'menuitemradio', 'aria-checked': String(uploadFormat() === f), class: 'vo-opt', onclick: () => (setUploadFormat(f), closeVoiceOpts(), toast(`Voice audio: ${label}`, 1800)) },
      icon('check', 'tick'), h('span', { class: 'lp-label' }, label, h('small', {}, sub)));
  const versionLine = h('small', { 'data-panel-version': '' }, 'loads the newest files');
  voMenu = h('div', { class: 'lp-menu vo-menu', role: 'menu', 'aria-label': 'Settings' },
    h('div', { class: 'lp-h' }, 'Voice audio'),
    opt('compressed', `Compressed (${codec ?? 'Opus'} ~${OPUS_BPS / 1000} kbps)`, `${mime ? 'recordings ~10× smaller' : 'recording not supported here: WAV is sent'} · replies ${replyOpus ? 'as Opus, ~2× smaller' : 'as MP3'} · for slow connections`),
    opt('wav', 'WAV (lossless)', 'recordings 16 kHz mono, ~32 KB a second · replies as MP3'),
    h('button', { type: 'button', role: 'menuitem', class: 'vo-opt vo-failed', onclick: () => (closeVoiceOpts(), openFailedRecordings()) }, icon('mic-off'), h('span', { class: 'lp-label' }, `Failed recordings${failedCount() ? ` (${failedCount()})` : ''}…`, h('small', {}, 'voice messages not sent yet: resend or save them'))),
    h('hr'),
    h('div', { class: 'lp-h' }, 'Voice feedback'),
    ...cueOptions(),
    h('hr'),
    h('div', { class: 'lp-h' }, 'Updates'),
    h('button', { type: 'button', role: 'menuitemcheckbox', 'aria-checked': String(aloudOn), class: 'vo-opt vo-aloud', onclick: () => (closeVoiceOpts(), setAloud(!aloudOn)) },
      icon('check', 'tick'), h('span', { class: 'lp-label' }, 'Read updates aloud when this window is in focus', h('small', {}, S.speakOn ? 'a chime, then each update, then they clear on every device' : 'spoken replies are off (the speaker button), so nothing is read'))),
    h('button', { type: 'button', role: 'menuitemcheckbox', 'aria-checked': String(autoOn), class: 'vo-opt vo-autoplay', onclick: () => (closeVoiceOpts(), setAutoOn(!autoOn)) },
      icon('check', 'tick'), h('span', { class: 'lp-label' }, 'Auto-play spoken updates', h('small', {}, `as they arrive, in focus or not, while this panel is open and not paused · ${isDesk() ? 'on by default on the UPA Desk' : 'off by default in a browser'}`))),
    h('hr'),
    h('div', { class: 'lp-h' }, 'Hands-free'),
    h('button', { type: 'button', role: 'menuitemcheckbox', 'aria-checked': String(handsFree()), class: 'vo-opt vo-handsfree', onclick: () => (closeVoiceOpts(), toggleHandsFree()) },
      icon('check', 'tick'), h('span', { class: 'lp-label' }, 'Hands-free: send automatically when I stop talking', h('small', {}, 'detects silence locally on the mic — works with browser, native, and server voice'))),
    handsFree()
      ? h('button', { type: 'button', role: 'menuitem', class: 'vo-opt vo-recal', onclick: () => (closeVoiceOpts(), recalibrateHandsFree()) },
          icon('refresh-cw'), h('span', { class: 'lp-label' }, 'Re-calibrate background noise', h('small', {}, 'measure room noise for 1–2 seconds')))
      : null,
    h('button', { type: 'button', role: 'menuitem', class: 'vo-opt vo-voice-only', onclick: () => (closeVoiceOpts(), setVoiceOnly(true)) }, icon('audio-lines'), h('span', { class: 'lp-label' }, 'Voice-only mode', h('small', {}, 'Hands-free or Tap to talk'))),
    h('button', { type: 'button', role: 'menuitem', class: 'vo-opt vo-voice-settings', onclick: () => (closeVoiceOpts(), settings('voice')) }, icon('mic'), h('span', { class: 'lp-label' }, 'Voice settings…', h('small', {}, 'hands-free, pause before sending, keep screen awake'))),
    h('button', { type: 'button', role: 'menuitem', class: 'vo-opt vo-shortcuts', onclick: () => (closeVoiceOpts(), openKeyboardShortcuts()) }, icon('keyboard'), h('span', { class: 'lp-label' }, 'Keyboard shortcuts…', h('small', {}, 'the keyboard\'s keys: talk, send, tabs, review mode'))),
    h('button', { type: 'button', role: 'menuitem', class: 'vo-opt', onclick: () => (closeVoiceOpts(), settings('clicker')) }, icon('presentation'), h('span', { class: 'lp-label' }, 'Clicker…', h('small', {}, 'learn your presenter\'s buttons'))),
    h('button', { type: 'button', role: 'menuitem', class: 'vo-opt', onclick: () => (closeVoiceOpts(), openPlayground({ toast })) }, icon('crosshair'), h('span', { class: 'lp-label' }, 'Clicker playground…', h('small', {}, 'press a button: see what it would do, without running it'))),
    h('button', { type: 'button', role: 'menuitemcheckbox', 'aria-checked': String(tvOn()), class: 'vo-opt', onclick: () => (closeVoiceOpts(), setTv(!tvOn())) }, icon('tv'), h('span', { class: 'lp-label' }, 'TV layout', h('small', {}, tvOn() ? 'on · canvas first, large type' : 'off · canvas first, large type, for a TV'))),
    h('hr'),
    h('div', { class: 'lp-h' }, 'App'),
    h('button', { type: 'button', role: 'menuitem', name: 'update-app', class: 'vo-opt', onclick: () => (closeVoiceOpts(), toast('Updating…'), updatePanel()) }, icon('refresh-cw'), h('span', { class: 'lp-label' }, 'Update / reload app', versionLine)));
  panelVersion().then((v) => (versionLine.textContent = v ? `this panel: ${v} · loads the newest files` : 'loads the newest files'));
  document.body.append(voMenu);
  const r = $voiceOpts.getBoundingClientRect();
  voMenu.style.top = `${r.bottom + 4}px`;
  voMenu.style.right = `${Math.max(8, innerWidth - r.right)}px`;
  if (r.right < voMenu.offsetWidth + 8) voMenu.style.cssText = `top:${r.bottom + 4}px;left:8px`;
  voMenu.style.maxHeight = `${innerHeight - r.bottom - 12}px`;
  $voiceOpts.classList.add('active');
  $voiceOpts.setAttribute('aria-expanded', 'true');
  voMenu.querySelector('[aria-checked="true"]')?.focus();
}
/** The cue switches (they keep the menu open, so several can be set), the cue volume and Test cues. */
function cueOptions() {
  const sw = (k, label, sub) => {
    const b = h('button', { type: 'button', role: 'menuitemcheckbox', 'aria-checked': String(cueSettings[k]), class: 'vo-opt vo-cue', 'data-cue': k }, icon('check', 'tick'), h('span', { class: 'lp-label' }, label, sub ? h('small', {}, sub) : null));
    b.onclick = () => {
      if (k === 'on') setBeeps(!cueSettings.on);
      else setCueSetting(k, !cueSettings[k]);
      b.setAttribute('aria-checked', String(cueSettings[k]));
      if (k === 'on') for (const x of voMenu?.querySelectorAll('.vo-cue-dep') ?? []) x.classList.toggle('vo-dim', !cueSettings.on);
    };
    if (k !== 'on') b.classList.add('vo-cue-dep', ...(cueSettings.on ? [] : ['vo-dim']));
    return b;
  };
  const vol = h('input', { type: 'range', min: '20', max: '100', step: '5', value: String(Math.round(cueSettings.volume * 100)), 'aria-label': 'Cue volume' });
  // The volume says what it is set to beside its name, as it moves (and a tick plays at the new volume).
  const volText = h('span', { 'data-cue-volume': '' }, `Cue volume · ${vol.value}%`);
  vol.oninput = () => (setCueSetting('volume', Number(vol.value) / 100), (volText.textContent = `Cue volume · ${vol.value}%`));
  vol.onchange = () => playCue('tick', { force: true });
  // Test cues: the line under it says what is playing (the menu stays open), then its own words again.
  const TEST_SUB = 'thinking, two ticks, not landed';
  const testSub = h('small', { role: 'status' }, TEST_SUB);
  let testT = 0;
  const testBtn = h('button', { type: 'button', role: 'menuitem', class: 'vo-opt vo-test', onclick: () => {
    testCues();
    testSub.textContent = 'playing…';
    clearTimeout(testT);
    testT = setTimeout(() => (testSub.textContent = TEST_SUB), 4000);
  } }, icon('play'), h('span', { class: 'lp-label' }, 'Test cues', testSub));
  return [
    sw('on', 'Beeps', 'the bell in the bar: all of these on or off'),
    sw('thinking', 'Thinking cue', 'a rising chime when the assistant starts on it'),
    sw('ticks', 'Waiting ticks', 'a quiet tick every 5 s while it waits its turn'),
    sw('typed', 'For typed messages too', 'else only for what you say'),
    h('label', { class: 'vo-vol' }, volText, vol),
    testBtn,
  ];
}
$voiceOpts.replaceChildren(icon('sliders-horizontal'));
$voiceOpts.onclick = (e) => (e.stopPropagation(), voMenu ? closeVoiceOpts() : openVoiceOpts());
document.addEventListener('pointerdown', (e) => voMenu && !voMenu.contains(e.target) && e.target !== $voiceOpts && !$voiceOpts.contains(e.target) && closeVoiceOpts(), true);
document.addEventListener('keydown', (e) => {
  if (!voMenu || e.key !== 'Escape') return;
  e.preventDefault();
  e.stopPropagation();
  closeVoiceOpts();
  $voiceOpts.focus();
}, true);

// The usage timers in the top bar (timers.js) open the break reminder settings.
$timers.onclick = () => settings('breaks');
