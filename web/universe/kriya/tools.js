// The small controls of Kriya's window, made of Classic's own parts: the engine, model and effort (web/onechrome.js), Compact
// and Clear with how full the conversation is (web/app/housekeeping.js), and the voice settings behind a gear.
import { api } from '/ui/app/api.js';
import { h } from '/ui/app/dom.js';
import { clearChat, compactChat, ctxLevel, ctxTitle } from '/ui/app/housekeeping.js';
import { icon } from '/ui/icons.js';
import { headerChips } from '/ui/onechrome.js';
import { panelFetch, trusted } from '/ui/panelauth.js';
import { failedCount, openFailedRecordings } from '/ui/voicefailed.js';
import { WAYS, wayHint } from './rules.js';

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
  function shut(back = true) {
    if (!pop) return;
    pop.remove();
    pop = null;
    gear.setAttribute('aria-expanded', 'false');
    removeEventListener('pointerdown', outside, true);
    removeEventListener('keydown', onKey, true);
    if (back) gear.focus({ preventScroll: true });
  }
  const outside = (e) => !pop.contains(e.target) && !gear.contains(e.target) && shut(false);
  const onKey = (e) => e.key === 'Escape' && (e.stopPropagation(), shut());
  function open() {
    const ways = h('div', { class: 'k-ways', role: 'radiogroup', 'aria-label': 'How you talk to Kriya' }, WAYS.map(([w, label]) => h('button', { type: 'button', role: 'radio', 'data-way': w, onclick: (e) => trusted(e) && talk.setWay(w) }, icon('check'), h('span', {}, h('b', {}, w === 'press' && L.phone ? 'Tap, tap' : label), h('small', {}, wayHint(w, L.phone))))));
    const aloud = h('button', { type: 'button', role: 'switch', 'data-aloud': '', onclick: () => talk.setAloud(!L.aloud) }, h('span', {}, h('b', {}, 'Read replies aloud'), h('small', {}, 'The answer to what you said')), h('i', { class: 'k-sw', 'aria-hidden': 'true' }));
    const mute = h('button', { type: 'button', role: 'switch', 'data-mute': '', onclick: (e) => trusted(e) && talk.mute(!L.muted) }, h('span', {}, h('b', {}, 'Microphone off'), h('small', {}, 'I cannot hear you until you turn it on')), h('i', { class: 'k-sw', 'aria-hidden': 'true' }));
    const again = h('button', { type: 'button', 'data-recalibrate': '', onclick: (e) => trusted(e) && talk.recalibrate() }, icon('refresh-cw'), h('span', {}, h('b', {}, 'Re-calibrate'), h('small')));
    pop = h('div', { class: 'kw-pop', role: 'dialog', 'aria-label': 'Voice settings' }, h('h2', {}, 'How you talk to Kriya'), ways, again, h('hr'), aloud, mute,
      failedCount() ? h('button', { type: 'button', onclick: () => (shut(), openFailedRecordings()) }, `Recordings not sent (${failedCount()})`) : null,
      h('button', { type: 'button', class: 'k-more', onclick: () => (shut(), desk.openApp('settings', { tab: 'voice' })) }, 'More voice settings'));
    document.body.append(pop);
    const r = gear.getBoundingClientRect();
    const up = innerHeight - r.bottom < pop.offsetHeight + 14 && r.top > innerHeight - r.bottom;
    Object.assign(pop.style, { left: `${Math.round(Math.max(8, Math.min(r.right - pop.offsetWidth, innerWidth - pop.offsetWidth - 8)))}px`, maxHeight: `${Math.round((up ? r.top : innerHeight - r.bottom) - 14)}px`, ...(up ? { bottom: `${Math.round(innerHeight - r.top + 6)}px` } : { top: `${Math.round(r.bottom + 6)}px` }) });
    gear.setAttribute('aria-expanded', 'true');
    addEventListener('pointerdown', outside, true);
    addEventListener('keydown', onKey, true);
    draw();
    pop.querySelector('[aria-checked="true"]')?.focus({ preventScroll: true });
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
    const again = pop.querySelector('[data-recalibrate]');
    const measuring = L.mic === 'calibrating';
    again.hidden = L.way !== 'hands' || L.muted;
    again.toggleAttribute('data-busy', measuring);
    again.setAttribute('aria-disabled', String(measuring));
    again.querySelector('b').textContent = measuring ? 'Calibrating background noise…' : 'Re-calibrate';
    again.querySelector('small').textContent = measuring ? 'Stay quiet for a moment' : L.measured ? 'Done. I am listening' : 'Measure room noise for 1–2 seconds';
    pop.querySelector('[data-aloud]').setAttribute('aria-checked', String(L.aloud));
    pop.querySelector('[data-mute]').setAttribute('aria-checked', String(L.muted));
  }
  return { chip, compact, clear, gear, draw, close: () => shut(false) };
}
