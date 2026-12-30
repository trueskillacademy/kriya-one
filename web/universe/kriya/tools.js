// The small controls of Kriya's window, made of Classic's own parts: the engine, model and effort (web/onechrome.js), Compact
// and Clear with how full the conversation is (web/app/housekeeping.js), and the voice settings behind a gear.
import { api } from '/ui/app/api.js';
import { h } from '/ui/app/dom.js';
import { clearChat, compactChat, ctxLevel, ctxTitle } from '/ui/app/housekeeping.js';
import { icon } from '/ui/icons.js';
import { headerChips } from '/ui/onechrome.js';
import { panelFetch, trusted } from '/ui/panelauth.js';
import { failedCount, openFailedRecordings } from '/ui/voicefailed.js';
import { earView } from '/ui/companion/companionlib.js';
import { SILENCE_HINT, SILENCE_LABEL, silenceStep } from '/ui/silencestep.js';
import { cueSettings, playCue, setCueSetting, testCues } from '/ui/cue.js';
import { setBeeps } from '/ui/turncues.js';
import { handsFreeState, setUploadFormat, uploadFormat } from '/ui/voice.js';
import { CUES_TESTED, CUE_SWITCHES, formatChoices } from '/ui/voicechoices.js';
import { measureView, WAYS, wayHint } from './rules.js';

/** Returns { chip, compact, clear, gear, draw() }: the elements, for whoever lays them out. */
export function createTools(desk, talk) {
  const { L, feed } = talk;
  const toast = (t) => (desk.toast ? desk.toast(t) : talk.note(t));

  // ---- engine, model, effort: Classic's chip with its menu
  const [chip] = headerChips({
    call: panelFetch, cls: 'k-engine', touchPeek: false,
    onSettings: () => desk.openApp('settings', { tab: 'assistant/brain' }), // where the engine is chosen in the OS view's Settings
    chatModel: {
      master: () => feed.master, choices: () => feed.config?.modelChoices ?? [], api, toast, effortNow: true,
      load: async () => {
        const r = await api('/api/master/models');
        if (feed.config && Array.isArray(r.models)) feed.config.modelChoices = r.models;
      },
    },
  });

  // ---- Compact and Clear
  const full = h('b', { class: 'k-full' });
  const compact = h('button', { type: 'button', class: 'k-tool', 'data-tool': 'compact', onclick: () => void compactChat({ api, toast }) }, icon('minimize-2'), full, h('span', { class: 'k-lbl' }, 'Compact'));
  const clear = h('button', { type: 'button', class: 'k-tool', 'data-tool': 'clear', 'aria-label': 'Clear the conversation', title: 'Clear all messages and start a fresh conversation', onclick: () => void clearChat({ api }) }, icon('eraser'), h('span', { class: 'k-lbl' }, 'Clear'));

  // ---- the voice settings
  const gear = h('button', { type: 'button', class: 'k-tool k-gear', 'aria-label': 'Voice settings', title: 'Voice settings', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: () => (pop ? shut() : open()) }, icon('settings'));
  let pop = null;
  let step = null; // the stepper in it
  let told = null; // what a screen reader heard last about the measuring
  function shut(back = true) {
    if (!pop) return;
    pop.remove();
    step.close();
    pop = null;
    wordsLive(true);
    gear.setAttribute('aria-expanded', 'false');
    removeEventListener('pointerdown', outside, true);
    removeEventListener('keydown', onKey, true);
    if (back) gear.focus({ preventScroll: true });
  }
  const outside = (e) => !pop.contains(e.target) && !gear.contains(e.target) && shut(false);
  const onKey = (e) => e.key === 'Escape' && (e.stopPropagation(), shut());
  // While the gear is open it tells about the measuring itself; the window's own line would tell it a second time.
  const wordsLive = (on) => document.querySelectorAll('.k-word').forEach((w) => w.setAttribute('aria-live', on ? 'polite' : 'off'));
  /** The part below “Hands-free”, open while that is chosen: the measuring and its result, Re-calibrate, and the silence. */
  function handsPart() {
    step = silenceStep();
    const again = h('button', { type: 'button', 'data-recalibrate': '', onclick: (e) => trusted(e) && (measureView(seen()).state === 'failed' ? (talk.mute(true), talk.mute(false)) : talk.recalibrate()) }, icon('refresh-cw'), h('span'));
    return h('div', { class: 'k-hands', role: 'group', 'aria-label': 'Hands-free' },
      h('div', { class: 'k-cal' }, h('span', {}, h('b'), h('small')), again),
      h('div', { class: 'k-bar', role: 'progressbar', 'aria-label': 'Measuring the room’s noise', 'aria-valuemin': '0', 'aria-valuemax': '100' }, h('i')),
      h('div', { class: 'k-silence' }, h('span', {}, h('b', {}, SILENCE_LABEL), h('small', {}, SILENCE_HINT)), step.el));
  }
  // ---- two parts that are opened for a moment, so the rest stays in view: the beeps, and how recordings are sent
  let folds = [];
  const fold = (name, title, ...rows) => {
    const now = h('small');
    const el = h('details', { class: 'k-fold', 'data-fold': name, ontoggle: () => pop && (place(), el.open && el.scrollIntoView({ block: 'nearest' })) }, h('summary', {}, h('span', {}, h('b', {}, title), now), icon('chevron-down')), h('div', {}, rows));
    return { el, now };
  };
  function beepsPart() {
    const rows = CUE_SWITCHES.map(([k, label, sub]) => h('button', { type: 'button', role: 'switch', 'data-cue': k, onclick: () => (k === 'on' ? setBeeps(!cueSettings.on) : setCueSetting(k, !cueSettings[k]), draw()) },
      h('span', {}, h('b', {}, label), h('small', {}, k === 'on' ? 'All of these on or off' : sub[0].toUpperCase() + sub.slice(1))), h('i', { class: 'k-sw', 'aria-hidden': 'true' })));
    const said = h('b');
    const vol = h('input', { type: 'range', min: '20', max: '100', step: '5', 'aria-label': 'Volume of the beeps', oninput: () => (setCueSetting('volume', Number(vol.value) / 100), draw()), onchange: () => playCue('tick', { force: true }) });
    vol.value = String(Math.round(cueSettings.volume * 100));
    const test = h('small', { role: 'status' }, CUES_TESTED);
    let t = 0;
    const f = fold('beeps', 'Beeps', ...rows, h('label', { class: 'k-vol' }, said, vol), h('button', { type: 'button', 'data-cue-test': '', onclick: () => (testCues(), (test.textContent = 'playing…'), clearTimeout(t), (t = setTimeout(() => (test.textContent = CUES_TESTED), 4000))) }, h('span', {}, h('b', {}, 'Test the beeps'), test), icon('play')));
    return { el: f.el, draw() {
      f.now.textContent = cueSettings.on ? `On · ${Math.round(cueSettings.volume * 100)}%` : 'Off';
      said.textContent = `Volume · ${Math.round(cueSettings.volume * 100)}%`;
      for (const b of rows) b.setAttribute('aria-checked', String(cueSettings[b.dataset.cue])), b.classList.toggle('k-dim', b.dataset.cue !== 'on' && !cueSettings.on);
    } };
  }
  function formatPart() {
    const list = formatChoices();
    const rows = list.map(([f, label, sub]) => h('button', { type: 'button', role: 'radio', 'data-format': f, onclick: () => (setUploadFormat(f), draw()) }, icon('check'), h('span', {}, h('b', {}, label), h('small', {}, sub[0].toUpperCase() + sub.slice(1)))));
    const f = fold('format', 'Voice audio', h('div', { role: 'radiogroup', 'aria-label': 'Voice audio' }, rows));
    return { el: f.el, draw() {
      f.now.textContent = list.find(([k]) => k === uploadFormat())[1];
      for (const b of rows) b.setAttribute('aria-checked', String(b.dataset.format === uploadFormat()));
    } };
  }
  const seen = () => ({ ...L, ear: earView({ ...L, hint: '' }) });
  /** Beside the gear, on the side with more room; again when the part for hands-free opens or closes. */
  function place() {
    Object.assign(pop.style, { maxHeight: '', top: '', bottom: '' });
    const r = gear.getBoundingClientRect();
    const up = innerHeight - r.bottom < pop.offsetHeight + 14 && r.top > innerHeight - r.bottom;
    Object.assign(pop.style, { left: `${Math.round(Math.max(8, Math.min(r.right - pop.offsetWidth, innerWidth - pop.offsetWidth - 8)))}px`, maxHeight: `${Math.round((up ? r.top : innerHeight - r.bottom) - 14)}px`, ...(up ? { bottom: `${Math.round(innerHeight - r.top + 6)}px` } : { top: `${Math.round(r.bottom + 6)}px` }) });
  }
  function open() {
    const ways = h('div', { class: 'k-ways', role: 'radiogroup', 'aria-label': 'How you talk to Kriya' }, WAYS.map(([w, label]) => h('button', { type: 'button', role: 'radio', 'data-way': w, onclick: (e) => trusted(e) && talk.setWay(w) }, icon('check'), h('span', {}, h('b', {}, w === 'press' && L.phone ? 'Tap, tap' : label), h('small', {}, wayHint(w, L.phone))))));
    ways.firstChild.after(handsPart()); // “Hands-free” is the first
    const aloud = h('button', { type: 'button', role: 'switch', 'data-aloud': '', onclick: () => talk.setAloud(!L.aloud) }, h('span', {}, h('b', {}, 'Read replies aloud'), h('small', {}, 'The answer to what you said')), h('i', { class: 'k-sw', 'aria-hidden': 'true' }));
    const sw = (attr, label, sub, f) => h('button', { type: 'button', role: 'switch', [attr]: '', onclick: f }, h('span', {}, h('b', {}, label), h('small', {}, sub)), h('i', { class: 'k-sw', 'aria-hidden': 'true' }));
    const up = talk.updates;
    const focusAloud = sw('data-updates-aloud', 'Read updates aloud when this window is in focus', '', () => up.setAloud(!up.choices().aloud));
    const auto = sw('data-updates-auto', 'Auto-play spoken updates', 'As they arrive, in focus or not, while Kriya is open', () => up.setAuto(!up.choices().auto));
    const mute = h('button', { type: 'button', role: 'switch', 'data-mute': '', onclick: (e) => trusted(e) && talk.mute(!L.muted) }, h('span', {}, h('b', {}, 'Microphone off'), h('small', {}, 'I cannot hear you until you turn it on')), h('i', { class: 'k-sw', 'aria-hidden': 'true' }));
    folds = [beepsPart(), formatPart()];
    pop = h('div', { class: 'kw-pop', role: 'dialog', 'aria-label': 'Voice settings' }, h('h2', {}, 'How you talk to Kriya'), ways, h('p', { class: 'k-say', role: 'status' }), h('hr'), aloud, focusAloud, auto, mute, sw('data-tv', 'TV mode', 'This screen is a TV: the clicker plugged into its computer works here. Classic shows its TV layout', () => talk.setTv(!talk.tv())), h('hr'), folds.map((f) => f.el),
      h('button', { type: 'button', 'data-voice-only': '', onclick: () => (shut(false), talk.voiceOnly.set(true)) }, h('span', {}, h('b', {}, 'Voice-only mode'), h('small', {}, 'One big button over the whole screen'))),
      failedCount() ? h('button', { type: 'button', onclick: () => (shut(), openFailedRecordings()) }, `Recordings not sent (${failedCount()})`) : null,
      h('button', { type: 'button', class: 'k-more', onclick: () => (shut(), desk.openApp('settings', { tab: 'voice' })) }, 'More voice settings'));
    document.body.append(pop);
    told = L.way === 'hands' ? measureView(seen()).state : null; // it was so before: nothing new to tell
    wordsLive(false);
    drawHands();
    place();
    gear.setAttribute('aria-expanded', 'true');
    addEventListener('pointerdown', outside, true);
    addEventListener('keydown', onKey, true);
    draw();
    pop.querySelector('[aria-checked="true"]')?.focus({ preventScroll: true });
  }

  function drawHands() {
    const part = pop.querySelector('.k-hands');
    const on = L.way === 'hands';
    const moved = part.hidden === on;
    part.hidden = !on;
    if (moved) place();
    if (!on) return void (told = null);
    const v = measureView(seen());
    const cal = part.querySelector('.k-cal');
    cal.dataset.calState = v.state;
    const say = (el, t) => el.textContent !== t && (el.textContent = t);
    say(cal.querySelector('b'), v.title);
    say(cal.querySelector('small'), v.sub);
    const again = part.querySelector('[data-recalibrate]');
    again.hidden = v.state === 'off';
    again.setAttribute('aria-disabled', String(v.state === 'measuring'));
    say(again.querySelector('span'), v.state === 'failed' ? 'Try again' : 'Re-calibrate');
    const bar = part.querySelector('.k-bar');
    bar.hidden = v.state !== 'measuring';
    if (!bar.hidden) {
      // The measuring's own count of the sound it has heard (web/handsfree.js), not a clock.
      const n = Math.round(100 * handsFreeState().progress);
      bar.setAttribute('aria-valuenow', String(n));
      bar.firstChild.style.width = `${n}%`;
      cancelAnimationFrame(drawHands.next);
      drawHands.next = requestAnimationFrame(() => pop && drawHands());
    }
    if (told === v.state) return;
    told = v.state;
    if (v.state !== 'off') say(pop.querySelector('.k-say'), `${v.title}${/…$/.test(v.title) ? '' : '.'} ${v.sub}`);
  }
  function draw() {
    const m = feed.master;
    chip.syncMaster?.();
    const pct = m?.contextPct === null || m?.contextPct === undefined ? null : Math.round(m.contextPct);
    const words = pct === null ? '' : `${pct}%`;
    if (full.textContent !== words) full.textContent = words;
    full.className = `k-full ${pct === null ? '' : ctxLevel(m, pct)}`;
    const says = `Compact the conversation.${pct === null ? '' : ` ${ctxTitle(m, pct)}`}`;
    if (compact.title !== says) compact.title = says;
    compact.setAttribute('aria-label', says);
    compact.disabled = clear.disabled = !!m?.op;
    if (!pop) return;
    for (const b of pop.querySelectorAll('[data-way]')) b.setAttribute('aria-checked', String(b.dataset.way === L.way));
    drawHands();
    pop.querySelector('[data-aloud]').setAttribute('aria-checked', String(L.aloud));
    const up = talk.updates.choices();
    const focusAloud = pop.querySelector('[data-updates-aloud]');
    focusAloud.setAttribute('aria-checked', String(up.aloud));
    focusAloud.querySelector('small').textContent = L.aloud ? 'A chime, then each update, then they clear on every device' : '“Read replies aloud” is off, so nothing is read';
    pop.querySelector('[data-updates-auto]').setAttribute('aria-checked', String(up.auto));
    pop.querySelector('[data-tv]').setAttribute('aria-checked', String(talk.tv()));
    folds.forEach((f) => f.draw());
    pop.querySelector('[data-mute]').setAttribute('aria-checked', String(L.muted));
  }
  return { chip, compact, clear, gear, draw, close: () => shut(false) };
}
