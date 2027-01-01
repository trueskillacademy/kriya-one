// Kriya's window in the OS view: the main Kriya, the same conversation as in Classic. Four forms on a computer: fixed left,
// fixed right, a small window that floats, or only an icon; on a phone the conversation is a tab (mountConversation) and
// the talk button stands between the tabs with a strip above them (mountTalk). It draws itself into the element it is given
// and tells the desk its place with desk.setKriya({ form, width, rect }).
//   el: a child of the element that fills the whole screen, above the desk and below menus. Its place is this file's.
import { fileLink, h, md } from '/ui/app/dom.js';
import { opLabel } from '/ui/app/housekeeping.js';
import { patchActivity } from '/ui/app/steps.js';
import { icon } from '/ui/icons.js';
import { isSpeaking, stopSpeaking, voice } from '/ui/voice.js';
import { followScroll } from '/ui/kit/live.js';
import { trusted } from '/ui/panelauth.js';
import { sentMark } from '/ui/sentmark.js';
import { failedNodes } from '/ui/voicefailed.js';
import { replayButton, spokenPart } from '/ui/voicereplay.js';
import { micTrouble } from '/ui/companion/companionlib.js';
import { borrowStyles } from './borrow.js';
import { createComposer } from './composer.js';
import { below, crew, DISCARD, endHint, FLOAT, FORMS, lastTwo, looking, MINI, nearHome, orbLabel, placeAt, pointing, rows, WIDE } from './rules.js';
import { hasStrip, stripFor } from './strip.js';
import { talkFor } from './talk.js';
import { createTools } from './tools.js';

const KEY = 'kriya-os-window';
const calm = matchMedia('(prefers-reduced-motion: reduce)');
// Four small pictures of the forms: ours, drawn for this window.
const FORM_ICON = {
  left: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18M5.5 7.5h1M5.5 11h1"/>',
  right: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M15 3v18M17.5 7.5h1M17.5 11h1"/>',
  float: '<path d="M21 9V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h5"/><rect width="10" height="8" x="12" y="12" rx="2"/>',
  mini: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5c.4 2.8 1.7 4.1 4.5 4.5-2.8.4-4.1 1.7-4.5 4.5-.4-2.8-1.7-4.1-4.5-4.5 2.8-.4 4.1-1.7 4.5-4.5z"/>',
};
// Esc leaves the full-screen chat last. What else is open or running takes that press for itself, some of it before this window
// hears it: so it is looked at before anyone has acted on it.
const TAKES_ESC = 'dialog[open], [role="menu"]:not([hidden]), .kw-pop, :popover-open';
let escTaken = false;
addEventListener('keydown', (e) => e.key === 'Escape' && (escTaken = e.isComposing || voice.state === 'rec' || !!document.querySelector(TAKES_ESC)), true);
const drawing = (paths) => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('class', 'k-i');
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML = paths;
  return s;
};
const ORB = { thinking: 'ellipsis', speaking: 'volume-2', muted: 'mic-off', ready: 'mic' };
const bars = () => h('span', { class: 'k-lv' }, h('i'), h('i'), h('i'), h('i'));
const mark = () => h('img', { class: 'k-mark', src: document.querySelector('link[rel="icon"]')?.href ?? '/favicon.ico', alt: '', draggable: 'false' });
function style() {
  if (document.getElementById('kriya-css')) return;
  document.head.append(...['voicefailed', 'dictate', 'clicker'].map((f) => h('link', { rel: 'stylesheet', href: `/ui/${f}.css` })), h('link', { id: 'kriya-css', rel: 'stylesheet', href: '/ui/universe/kriya/kriya.css' }));
  // In this order, as on Classic's page.
  void borrowStyles('/ui/style.css', ['.lp-menu', '.vo-menu', '.vo-opt', '.model-menu', '.attachments', '.compose-note', 'dialog.settings', '.set-head', '.set-body']).then(() => borrowStyles('/ui/onechrome.css', ['.one-menu', '.one-engine-full']));
}
const text = (el, t) => el.textContent !== t && (el.textContent = t);
/** Drawn again only when what it shows changed: the focus and a press under way stay. */
function redraw(el, key, make) {
  const k = JSON.stringify(key);
  if (el.k === k) return false;
  el.k = k;
  const at = document.activeElement;
  const had = at !== el && el.contains(at) ? at.dataset.act ?? '' : null; // el itself stays, with its focus
  el.replaceChildren(...[make()].flat().filter(Boolean));
  el.changed = performance.now();
  // Its button is gone: to the conversation, never into a text line, where Space would no longer talk.
  if (had !== null) (el.querySelector(`[data-act="${CSS.escape(had)}"]`) ?? el.closest('.kw')?.querySelector('.k-log'))?.focus({ preventScroll: true });
  return true;
}

/** What was pressed goes away with the press: a second quick tap there is not one on what comes in its place (also an app's page). */
function cover(e) {
  if (!e.detail) return; // the keyboard
  const el = h('div', { 'aria-hidden': 'true', style: `position: fixed; left: ${e.clientX - 24}px; top: ${e.clientY - 24}px; width: 48px; height: 48px; z-index: 2147483647; touch-action: manipulation;` });
  document.body.append(el);
  setTimeout(() => el.remove(), 450);
}

// ================= the parts both views have =================

/** desk, talk: as talkFor(desk). phone: the tab. Returns { el, draw }. */
function parts(desk, talk, phone = false) {
  const { L } = talk;
  /** A real press on something that has stood there for a moment: a question that has only just come up is not answered by it. */
  const meant = (e, box) => trusted(e) && !(e.detail > 0 && performance.now() - (box.changed ?? 0) < 400);
  const button = (id, label, look, f, box) => h('button', { type: 'button', class: `k-btn ${look}`, 'data-act': id, onclick: (e) => meant(e, box) && f() }, label);

  // ---- the round button
  function orb() {
    const b = h('button', { type: 'button', class: 'k-orb' });
    let held = false;
    b.addEventListener('pointerdown', (e) => {
      if (e.button || !e.isPrimary || !trusted(e)) return;
      held = true;
      talk.down();
      const end = (x) => {
        removeEventListener('pointerup', end);
        removeEventListener('pointercancel', end);
        if (!held) return;
        held = false;
        if (x.type === 'pointercancel' && L.way === 'hold') talk.cancel();
        else talk.up();
      };
      addEventListener('pointerup', end);
      addEventListener('pointercancel', end);
    });
    b.drop = () => ((held = false), talk.cancel()); // it was a drag
    // By the keyboard: one press starts, the next one ends, in every way of talking.
    b.addEventListener('click', (e) => e.detail === 0 && trusted(e) && talk.toggle());
    b.addEventListener('contextmenu', (e) => e.preventDefault());
    return b;
  }
  const orbInside = (v) => (v === 'recording' ? bars() : icon(ORB[v] ?? 'mic'));

  // ---- the conversation
  const DO = {
    yes: () => talk.decide(true), no: () => talk.decide(false), undo: () => talk.ask('undo'), redo: () => talk.ask('redo'), 'go-on': () => talk.ask('go-on'),
    'cut-go': () => talk.ask('cut', { again: true }), 'cut-leave': () => talk.ask('cut', {}), show: showMe,
  };
  let seenJob = '';
  function showMe() {
    const last = talk.S?.job?.sent.at(-1);
    if (!last) return;
    seenJob = talk.S.job.id;
    desk.openApp(last.app, { last: true });
    talk.paint();
  }
  const log = h('div', { class: 'k-log', tabindex: '-1', role: 'log', 'aria-label': 'Conversation with Kriya' });
  const logBox = h('div', { class: 'k-follow k-logbox' }, log); // the box of "Jump to latest" (web/kit/live.js), as in Classic
  const follow = followScroll(log, { pill: true, threshold: 80 });
  const draft = h('div', { class: 'k-you k-draft', 'aria-hidden': 'true' }); // the words as they are heard
  const drawn = new Map(); // id → { key, el }
  function rowEl(r) {
    if (r.who === 'you') return h('div', { class: 'k-you' }, r.text, (r.files ?? []).map((f) => h('a', { class: 'k-file', href: fileLink(f.path), target: '_blank', rel: 'noopener' }, f.name)));
    if (r.who === 'sent') return sentMark(r.sent) ?? h('div', { class: 'sent-mark' });
    if (r.who === 'kriya') {
      const el = h('div', { class: `k-kri${r.soft ? ' soft' : ''}`, html: md(r.text) });
      const m = talk.feed.chat.find((x) => x.id === r.id);
      if (m && spokenPart(m)) el.prepend(replayButton(m)); // Play again, as in Classic
      return el;
    }
    if (r.who === 'steps') {
      const el = h('div', { class: 'k-steps' }, h('details', {}, h('summary'), h('ol')));
      patchActivity(el, r);
      return el;
    }
    if (r.who === 'ask') {
      const box = h('div', { class: 'k-kri k-q', 'data-approval': r.approval }, h('b', {}, r.text), r.to.length ? h('p', {}, `To ${r.to.join(', ')}`) : null, r.detail ? h('p', {}, r.detail) : null, r.warnings.map((w) => h('p', { class: 'warn' }, icon('triangle-alert'), w)));
      box.changed = performance.now();
      box.append(h('div', { class: 'k-acts' }, button('a-yes', 'Yes', 'go', () => talk.approve(r.approval, true), box), button('a-no', 'Deny', 'deny', () => talk.approve(r.approval, false), box)));
      return box;
    }
    return h('div', { class: `k-line${r.bad ? ' bad' : ''}` }, r.worker ? h('button', { type: 'button', onclick: () => desk.openApp('workforce', { tab: r.worker }) }, r.text) : r.text,
      r.fix ? h('div', { class: 'k-acts' }, h('button', { type: 'button', class: 'k-btn go', 'data-fix': '', onclick: () => desk.openApp('settings', { tab: r.fix.tab }) }, r.fix.label)) : null);
  }
  /** One node for each message, patched: nothing the person reads jumps. Follows the end only when it was at the end. */
  function drawLog(short) {
    const all = rows(talk.feed.chat, talk.S);
    const list = short ? lastTwo(all) : all;
    const fresh = list.at(-1)?.id !== log.last;
    const mine = fresh && !!list.at(-1)?.here; // said here: one goes along with it. From Classic or another device, one stays where one reads
    follow.update(() => patchLog(list));
    log.last = list.at(-1)?.id ?? '';
    if (mine) follow.toBottom();
  }
  function patchLog(list) {
    let at = null;
    const keep = new Set(list.map((r) => r.id));
    for (const [id, d] of drawn) if (!keep.has(id)) d.el.remove(), drawn.delete(id);
    for (const r of list) {
      const key = JSON.stringify(r);
      let d = drawn.get(r.id);
      if (d && d.key !== key && r.who === 'steps') patchActivity(d.el, r), (d.key = key); // an open list stays open
      else if (!d || d.key !== key) {
        const el = rowEl(r);
        if (d) d.el.replaceWith(el);
        else if (log.last) el.classList.add('new');
        drawn.set(r.id, (d = { key, el }));
      }
      const next = at ? at.nextSibling : log.firstChild;
      if (next !== d.el) log.insertBefore(d.el, next);
      at = d.el;
    }
    // After the messages: what was not sent, and what is being said now.
    // Those are one set of nodes for the page: they stand in the conversation that is on the screen.
    const end = [...(!!desk.phone === phone ? failedNodes() : []), ...(talk.L.draft ? [draft] : [])];
    text(draft, talk.L.draft);
    const own = new Set([...end, ...[...drawn.values()].map((d) => d.el)]);
    for (const el of [...log.children]) if (!own.has(el)) el.remove();
    for (const el of end) {
      const next = at ? at.nextSibling : log.firstChild;
      if (next !== el) log.insertBefore(el, next);
      at = el;
    }
  }
  log.addEventListener('click', (e) => {
    const a = e.target.closest('a[href]');
    if (a && !a.target) (a.target = '_blank'), (a.rel = 'noopener');
  });

  // ---- below it: the question, the running work, Undo
  const box = h('div', { class: 'k-below' });
  function belowOf() {
    const s = talk.S;
    return below(s, L.full ? null : desk.front(), seenJob === s?.job?.id); // full screen: the app in front is not seen, so “Show me” is there
  }
  function drawBelow(b = belowOf(), small = false) {
    if (b?.kind === 'work' && !b.acts.length && !(b.next.length && !small)) b = null;
    box.hidden = !b;
    if (!b) return void redraw(box, null, () => []);
    if (box.dataset.kind !== b.kind) box.dataset.kind = b.kind;
    box.toggleAttribute('data-asks', b.kind === 'ask' || b.kind === 'cut');
    if (b.kind === 'ask') box.setAttribute('role', 'alert');
    else box.removeAttribute('role');
    redraw(box, [b, small], () => [
      b.title ? h('b', {}, b.title) : null,
      b.sub ? h('p', {}, b.sub) : null,
      b.warnings.map((w) => h('p', { class: 'warn' }, icon('triangle-alert'), w)),
      b.next.length && !small ? h('ul', { class: 'k-next' }, b.next.map((n) => h('li', {}, h('span', {}, `Next: ${n.text}`), h('button', { type: 'button', class: 'k-ib', 'aria-label': `Take out: ${n.text}`, onclick: () => talk.ask('remove', { id: n.id }) }, icon('x'))))) : null,
      b.acts.length ? h('div', { class: 'k-acts' }, b.acts.map(([id, label, look]) => button(id, label, look, DO[id], box))) : null,
    ].flat());
  }

  // ---- what Kriya looks at
  const look = h('div', { class: 'k-look' });
  function drawLook(go) {
    const f = desk.front();
    const at = pointing(f, talk.S);
    redraw(look, [f?.id, looking(f), at, !!go], () => {
      const pic = f && desk.iconHtml ? h('span', { class: 'k-app', html: desk.iconHtml(f.id) }) : icon(f ? 'layout-grid' : 'monitor');
      const words = h('span', { class: 'k-tx' }, h('span', {}, h('span', { class: 'k-pre' }, 'Looking at: '), h('em', {}, looking(f))), at ? h('span', { class: 'k-pt' }, `You point at ${at}`) : null);
      return go ? h('button', { type: 'button', class: 'k-go', onclick: go }, pic, words, icon('chevron-right')) : [pic, words];
    });
  }

  // ---- the workers, in a word
  const crewEl = h('button', { type: 'button', class: 'k-crew', onclick: () => desk.openApp('workforce') }, icon('bot'), h('b'));
  function drawCrew() {
    const c = crew(talk.feed.workers, talk.S?.given);
    crewEl.hidden = !c;
    if (!c) return;
    crewEl.title = c;
    crewEl.setAttribute('aria-label', `${c}. Open AI Workforce`);
    text(crewEl.lastChild, String(talk.feed.workers.filter((w) => ['working', 'starting', 'waiting'].includes(w.status)).length));
  }
  /** The small ✕ beside the state while it records: the recording is thrown away. */
  const dropButton = () => h('button', { type: 'button', class: 'k-ib k-drop', hidden: true, 'aria-label': 'Discard the recording', title: DISCARD.esc ? 'Discard the recording (Esc)' : 'Discard the recording', onclick: (e) => trusted(e) && (cover(e), talk.cancel()) }, icon('x'));
  // ---- the state's word and the eye after it: one button, to Kriya's row in AI Workforce
  function seeButton() {
    const word = h('b');
    const el = h('button', { type: 'button', class: 'k-see', title: 'Show what Kriya is doing', onclick: () => desk.openApp('workforce', { tab: 'kriya' }) }, word, icon('eye'));
    return {
      el,
      say(t) {
        text(word, t);
        const label = `${t.replace(/[.…]+$/, '')}. Show what Kriya is doing`;
        if (el.getAttribute('aria-label') !== label) el.setAttribute('aria-label', label);
      },
    };
  }
  // ---- one thin line: the state in words, and what Kriya looks at
  function stateLine() {
    const see = seeButton();
    const sub = h('span', { 'aria-hidden': 'true' });
    const told = h('span', { class: 'k-told', role: 'status' }); // the state as it changes, for a screen reader: without the button's name
    const fix = h('div', { class: 'k-acts k-fix' });
    const again = h('button', { type: 'button', class: 'k-recal', 'data-recalibrate': '', title: 'Measure the room noise again', onclick: (e) => trusted(e) && talk.recalibrate() }, icon('refresh-cw'), h('span', {}, 'Re-calibrate'));
    const drop = dropButton();
    const el = h('div', { class: 'k-talk' }, h('i', { class: 'k-dot', 'aria-hidden': 'true' }), h('div', { class: 'k-word' }, see.el, sub), told, drop, again, crewEl, look, fix);
    return {
      el,
      draw(v) {
        const op = talk.feed.master?.op;
        const title = op ? opLabel(op) : v.title;
        see.say(title);
        // The words being said are in the conversation, as they come.
        const more = op ? '' : L.live && v.state === 'recording' ? endHint(L) : v.sub;
        text(sub, more);
        sub.title = more;
        text(told, [title, more].filter(Boolean).join(' '));
        el.toggleAttribute('data-long', title.length > 9); // longer than “Listening”: the rest of the line gives way
        const t = micTrouble({ ...L, muted: L.muted || L.way !== 'hands' });
        drop.hidden = !DISCARD.button || v.state !== 'recording';
        // Hands-free: the room can be measured again at any time, also while a sentence (or only the noise) is being heard.
        again.hidden = L.way !== 'hands' || L.muted || !['calibrating', 'listening'].includes(L.mic);
        again.toggleAttribute('data-busy', v.state === 'calibrating');
        again.setAttribute('aria-disabled', String(v.state === 'calibrating'));
        el.toggleAttribute('data-cal', v.state === 'calibrating');
        // Something that has to be read has the line to itself; how to talk is only said where there is room.
        el.toggleAttribute('data-note', !!(L.note || t));
        el.toggleAttribute('data-quiet', v.state === 'ready' && !L.note && L.mic !== 'opening');
        fix.hidden = !t;
        redraw(fix, t?.acts ?? [], () => (t?.acts ?? []).map(([id, l]) => button(id, l, '', id === 'sound' ? () => window.kriyaUniverse?.call('sound-settings') : () => (talk.mute(true), talk.mute(false)), fix)));
        drawCrew();
      },
    };
  }
  function drawOrb(o, state, inside = true) {
    if (inside) redraw(o, state, () => orbInside(state));
    const label = orbLabel(L);
    o.setAttribute('aria-label', label);
    o.title = label;
  }
  const idOf = (el) => [...drawn].find(([, d]) => d.el === el)?.[0];
  const elOf = (id) => drawn.get(id)?.el;
  return { idOf, elOf, log, logBox, follow, look, box, orb, seeButton, stateLine, drawLog, drawBelow, belowOf, drawLook, drawOrb, orbInside, showMe, DO, button, dropButton };
}

// ================= on a computer =================

export function mountKriya(el, desk) {
  style();
  const talk = talkFor(desk);
  const { L } = talk;
  const P = parts(desk, talk);
  const mem = (() => {
    try {
      return JSON.parse(localStorage.getItem(KEY)) ?? {};
    } catch {
      return {};
    }
  })();
  const formWas = desk.osPrefs?.get().form ?? mem.form; // the form is kept by Kriya, the place on this screen by the browser
  const st = { form: FORMS.some(([f]) => f === formWas) ? formWas : 'float', big: mem.big ?? 'float', at: { float: mem.float ?? null, mini: mem.mini ?? null }, open: false, full: false };
  /** How it is drawn: st.form, or over everything (full), which goes back to st.form. A phone’s chat fills the screen anyway. */
  const shape = () => (st.full && !desk.phone ? 'full' : st.form);
  const keep = () => {
    try {
      localStorage.setItem(KEY, JSON.stringify({ form: st.form, big: st.big, float: st.at.float, mini: st.at.mini, full: st.full }));
    } catch {}
  };

  const T = P.stateLine();
  const tools = createTools(desk, talk);
  const strip = stripFor(desk);
  const orb = P.orb();
  const C = createComposer(talk, el, { tools: [tools.gear, tools.compact, tools.clear], orb, here: !desk.phone });
  const forms = h('div', { class: 'k-forms', role: 'group', 'aria-label': 'Kriya’s window' }, FORMS.map(([f, label]) => h('button', { type: 'button', 'data-form': f, 'aria-label': label, title: label, onclick: () => (setForm(f), focusForm()) }, drawing(FORM_ICON[f]))));
  const fullBtn = h('button', { type: 'button', class: 'k-ib k-full-btn', onclick: () => setFull(!st.full) });
  const top = h('div', { class: 'k-top' }, mark(), tools.chip, h('span', { class: 'k-sp' }), forms, fullBtn);
  const miniOrb = P.orb();
  miniOrb.append(mark());
  const badge = h('span', { class: 'k-badge', 'aria-hidden': 'true' });
  const grow = h('button', { type: 'button', class: 'k-grow', 'aria-label': 'Open Kriya’s window', title: 'Open the window', onclick: () => (setForm(st.big), focusForm()) }, icon('maximize'));
  const bub = h('div', { class: 'k-bub', hidden: true });
  const bubLook = h('p', { class: 'k-bub-look' });
  const bubSee = P.seeButton();
  const bubSub = h('b', { class: 'k-bub-sub', 'aria-hidden': 'true' });
  const bubWord = h('div', { class: 'k-bub-word' }, bubSee.el, bubSub);
  const bubTold = h('span', { class: 'k-told', role: 'status' });
  const bubDrop = P.dropButton();
  const bubLog = h('div', { class: 'k-bub-log' });
  const bubBelow = h('div');
  bub.append(bubLook, h('div', { class: 'k-bub-state' }, bubWord, bubTold, bubDrop), bubLog, bubBelow, h('button', { type: 'button', class: 'k-ib k-shut', 'aria-label': 'Close', onclick: () => ((st.open = false), draw(), miniOrb.focus({ preventScroll: true })) }, icon('x')));
  const mini = h('div', { class: 'k-mini' }, miniOrb, badge, grow, bub);
  const below = h('div', { class: 'k-slot' }, P.box);
  const upd = talk.updates.pill();
  el.classList.add('kw');
  el.setAttribute('role', 'region');
  el.setAttribute('aria-label', 'Kriya');
  el.replaceChildren(top, T.el, P.logBox, below, upd.el, C.el, mini);

  // ---- where it stands
  const area = () => ({ w: el.parentElement.clientWidth, h: el.parentElement.clientHeight });
  let told = '';
  /** What the person is in, in this element's own pixels: desk.front().selection.rect, if the app says where it is. */
  const cell = () => {
    const r = desk.front()?.selection?.rect;
    if (!r || typeof r !== 'object') return null;
    const o = el.parentElement.getBoundingClientRect();
    return { x: r.x - o.x, y: r.y - o.y, w: r.w ?? r.width ?? 0, h: r.h ?? r.height ?? 0 };
  };
  function place() {
    const a = area();
    if (!a.w) return;
    // Over everything: the desk keeps what it was told last, so the open apps stay as they are underneath.
    if (shape() === 'full') return void (el.style.translate = 'none');
    let at = null;
    if (st.form === 'float' || st.form === 'mini') {
      const size = st.form === 'float' ? { w: FLOAT, h: el.offsetHeight } : { w: MINI, h: MINI };
      const p = placeAt({ form: st.form, at: st.at[st.form], size, area: a, cell: drag ? null : cell(), front: !!desk.front() });
      at = { ...p, w: size.w, h: st.form === 'float' ? el.offsetHeight : MINI };
      el.style.translate = `${p.x}px ${p.y}px`;
      el.classList.toggle('high', p.y < a.h / 2);
      el.classList.toggle('lefty', p.x < 260);
    } else el.style.translate = 'none';
    // Its place, not where it is on the way there.
    const o = el.parentElement.getBoundingClientRect();
    const r = at ? { x: o.x + at.x, y: o.y + at.y, width: at.w, height: at.h } : el.getBoundingClientRect();
    const wide = st.form === 'left' || st.form === 'right';
    const now = { form: st.form, width: wide ? WIDE : 0, rect: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) } };
    if (JSON.stringify(now) === told) return;
    told = JSON.stringify(now);
    desk.setKriya?.(now);
  }
  let drag = null;
  function draggable(handle, form) {
    handle.addEventListener('pointerdown', (e) => {
      if (shape() !== form || e.button || !e.isPrimary || (form === 'float' && e.target.closest('.k-forms, .k-full-btn'))) return;
      const o = el.parentElement.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      const from = { x: e.clientX, y: e.clientY, l: r.x - o.x, t: r.y - o.y };
      // At once: a quick pull is over an app's frame before the first move is seen. On the model's name a press is a press
      // until it moves (its menu opens), so there it waits.
      const onName = form === 'float' && !!e.target.closest('button');
      if (!onName) handle.setPointerCapture?.(e.pointerId);
      const move = (m) => {
        if (!m.buttons) return end(); // let go where this page did not hear it
        const [dx, dy] = [m.clientX - from.x, m.clientY - from.y];
        if (!drag) {
          if (Math.hypot(dx, dy) < 6) return;
          drag = form;
          if (onName) handle.setPointerCapture?.(e.pointerId), handle.addEventListener('click', (c) => c.stopPropagation(), { capture: true, once: true });
          miniOrb.drop();
          el.classList.add('drag');
        }
        const a = area();
        st.at[form] = [(from.l + dx) / a.w, (from.t + dy) / a.h];
        place();
      };
      // An app's frame would take the pointer, and keep it, when the way leads over it.
      const frames = document.querySelectorAll('iframe');
      for (const f of frames) f.style.pointerEvents = 'none';
      const end = () => {
        for (const f of frames) f.style.pointerEvents = '';
        for (const t of ['pointerup', 'pointercancel']) removeEventListener(t, end);
        removeEventListener('pointermove', move);
        if (!drag) return;
        el.classList.remove('drag');
        const a = area();
        const q = el.getBoundingClientRect();
        // Kept where it stood, inside the screen; let go near its own place, it goes back to it.
        st.at[form] = nearHome({ form, x: q.x - o.x, y: q.y - o.y, size: { w: q.width, h: q.height }, area: a }) ? null : [(q.x - o.x) / a.w, (q.y - o.y) / a.h];
        drag = null;
        keep();
        place();
      };
      addEventListener('pointermove', move);
      for (const t of ['pointerup', 'pointercancel']) addEventListener(t, end);
    });
  }
  draggable(top, 'float');
  draggable(miniOrb, 'mini');

  function setForm(f) {
    if (!FORMS.some(([x]) => x === f) || f === st.form) return;
    const a = el.getBoundingClientRect();
    if (st.form !== 'mini') st.big = st.form;
    st.form = f;
    st.open = st.full = false;
    keep();
    desk.osPrefs?.keep('form', f);
    draw();
    P.follow.toBottom();
    grown(a);
  }
  /** From where it was to where it is. */
  function grown(a) {
    const b = el.getBoundingClientRect();
    if (!calm.matches && a.width && b.width) el.animate([{ transform: `translate(${a.left - b.left}px, ${a.top - b.top}px) scale(${a.width / b.width}, ${Math.min(3, a.height / b.height)})`, transformOrigin: '0 0', opacity: 0.5 }, { transform: 'none', transformOrigin: '0 0', opacity: 1 }], { duration: 240, easing: 'cubic-bezier(.2, 0, 0, 1)' });
  }
  /** The first message in view and where it stands: the same place in the conversation when the window is another size. */
  let read = null;
  function reading() {
    if (P.follow.following) return null;
    const edge = P.log.getBoundingClientRect().top;
    const c = [...P.log.children].find((x) => x.getBoundingClientRect().bottom > edge);
    return c && { id: P.idOf(c), by: c.getBoundingClientRect().top - edge, last: P.log.last };
  }
  function readOn(at) {
    const c = at && at.last === P.log.last && P.elOf(at.id);
    if (!c) return P.follow.toBottom();
    P.log.scrollTop += c.getBoundingClientRect().top - P.log.getBoundingClientRect().top - at.by;
  }
  /** The chat over the whole of Kriya's window, and back to the size and place it had. Nothing in it is made anew. */
  function setFull(on) {
    if (on === st.full || (on && st.form === 'mini')) return;
    const a = el.getBoundingClientRect();
    const all = P.log.childElementCount && shape() !== 'float'; // the small window has only the last words
    const at = all ? reading() : read;
    st.full = on;
    keep();
    draw();
    if (on || st.form !== 'float') readOn(at);
    else (read = at), P.follow.toBottom();
    grown(a);
    if (document.activeElement === document.body) P.log.focus({ preventScroll: true });
  }
  const onEsc = (e) => {
    if (e.key !== 'Escape' || escTaken || e.defaultPrevented || e.repeat || e.ctrlKey || e.altKey || e.metaKey || shape() !== 'full') return;
    e.preventDefault(); // and the computer's own full screen stays
    e.stopImmediatePropagation();
    if (isSpeaking()) return stopSpeaking();
    setFull(false);
  };
  addEventListener('keydown', onEsc);
  const focusForm = () => (st.form === 'mini' ? miniOrb : forms.querySelector(`[data-form="${st.form}"]`))?.focus({ preventScroll: true });
  // The icon opens its small box when it is used; it has a line to type in.
  miniOrb.addEventListener('click', () => {
    if (el.classList.contains('drag')) return;
    st.open = true;
    draw();
  });
  const esc = (e) => {
    if (e.key !== 'Escape' || !st.open || st.form !== 'mini') return;
    st.open = false;
    draw();
  };
  el.addEventListener('keydown', esc);

  let asked = '';
  function draw() {
    const v = talk.view();
    const S = talk.S;
    const form = shape();
    L.full = form === 'full';
    el.dataset.form = form;
    el.dataset.voice = v.state;
    // What is covered takes no key and no click, and a screen reader does not read it.
    for (const x of document.querySelectorAll('#area, .dock')) if (x.inert !== L.full) x.inert = L.full;
    redraw(fullBtn, L.full, () => icon(L.full ? 'minimize' : 'maximize'));
    fullBtn.setAttribute('aria-label', L.full ? 'Leave full screen' : 'Chat in full screen');
    fullBtn.title = L.full ? 'Leave full screen (Esc)' : 'Chat in full screen';
    forms.hidden = L.full;
    for (const b of forms.children) b.setAttribute('aria-pressed', String(b.dataset.form === st.form));
    const float = form === 'float';
    const b = P.belowOf();
    // A question, and what is said with only the icon there, open its box by themselves; a result does not.
    if (st.form === 'mini' && ((S?.ask && asked !== S.ask.id) || L.take)) st.open = true;
    asked = S?.ask?.id ?? '';
    el.toggleAttribute('data-asks', b?.kind === 'ask' || b?.kind === 'cut');
    el.toggleAttribute('data-tight', float && !!b);
    T.draw(v);
    P.drawLook();
    P.drawOrb(orb, v.state);
    tools.draw();
    C.draw();
    P.drawLog(float || st.form === 'mini');
    P.drawBelow(b, float || form === 'mini');
    upd.draw();
    // One conversation, one set of buttons: in the icon's box while that is what is open.
    const inBub = st.form === 'mini';
    if (inBub && P.logBox.parentElement !== bubLog) bubLog.append(P.logBox), bubBelow.append(P.box), bubLook.before(tools.chip), bub.append(C.el), mini.append(upd.el);
    else if (!inBub && P.logBox.parentElement !== el) el.insertBefore(P.logBox, below), below.append(P.box), top.children[0].after(tools.chip), below.after(upd.el, C.el);
    if (!desk.phone) strip(talk.feed, hasStrip(form) ? C.el : null);
    P.drawOrb(miniOrb, v.state, false);
    redraw(badge, v.state, () => P.orbInside(v.state));
    bub.hidden = !(inBub && st.open);
    bubDrop.hidden = !DISCARD.button || v.state !== 'recording';
    text(bubLook, `Looking at: ${looking(desk.front())}`);
    const more = v.state === 'recording' ? endHint(L) : v.sub; // the words themselves are in the conversation: told once, not at every word
    bubWord.hidden = v.state === 'ready' && !!b?.title;
    bubSee.say(v.title);
    text(bubSub, more ? `: ${more}` : '');
    text(bubTold, bubWord.hidden ? '' : [v.title, more].filter(Boolean).join(': '));
    place();
  }
  const offs = [talk.on(draw), ...['front', 'room', 'theme', 'apps', 'phone'].map((t) => desk.on(t, draw)), () => removeEventListener('keydown', onEsc)];
  const size = new ResizeObserver(() => place());
  size.observe(el.parentElement);
  size.observe(el);
  draw(); // first in its own form: the desk is told that place
  if (mem.full && st.form !== 'mini') (st.full = true), draw(), P.follow.toBottom();

  return {
    form: () => st.form,
    setForm,
    /** An app is to be seen, whoever opened it: the full-screen chat goes back to its window. */
    makeRoom: () => setFull(false),
    focusInput() {
      if (st.form === 'mini') (st.open = true), draw();
      C.focus();
    },
    /** The desk's: Ctrl+Alt+K handed over by an app's frame (down: true when the key goes down). */
    talkKey: (down) => talk.key({}, down),
    close() {
      offs.forEach((f) => f?.());
      size.disconnect();
      tools.close();
      el.replaceChildren();
      talk.close();
    },
  };
}

// ================= on a phone =================

/** The Kriya tab: the whole conversation. */
export function mountConversation(el, desk) {
  style();
  const talk = talkFor(desk);
  const P = parts(desk, talk, true);
  const T = P.stateLine();
  const tools = createTools(desk, talk);
  const C = createComposer(talk, el, { here: !!desk.phone });
  const strip = stripFor(desk);
  const upd = talk.updates.pill();
  el.classList.add('kw');
  el.dataset.form = 'phone';
  el.setAttribute('role', 'region');
  el.setAttribute('aria-label', 'Kriya');
  el.replaceChildren(h('div', { class: 'k-bar' }, tools.chip, h('span', { class: 'k-sp' }), tools.compact, tools.clear, tools.gear), T.el, P.logBox, h('div', { class: 'k-slot' }, P.box), upd.el, C.el);
  function draw() {
    const v = talk.view();
    el.dataset.voice = v.state;
    T.draw(v);
    P.drawLook(() => (desk.showTab ? desk.showTab('desktop') : desk.front() && desk.openApp(desk.front().id)));
    tools.draw();
    C.draw();
    if (desk.phone) strip(talk.feed, C.el);
    P.drawLog(false);
    P.drawBelow();
    upd.draw();
  }
  const offs = [talk.on(draw), ...['front', 'phone', 'theme'].map((t) => desk.on(t, draw))];
  draw();
  return {
    focusInput: C.focus,
    close() {
      offs.forEach((f) => f?.());
      tools.close();
      el.replaceChildren();
    },
  };
}

/** The round button between the tabs, and the strip above them: what is heard, what Kriya does, its answer, its question. */
export function mountTalk(buttonEl, stripEl, desk) {
  style();
  const talk = talkFor(desk);
  const { L } = talk;
  const P = parts(desk, talk);
  const o = P.orb();
  buttonEl.classList.add('kw-orb');
  buttonEl.replaceChildren(o);
  stripEl.classList.add('kw-strip');
  stripEl.setAttribute('role', 'status');
  let shown = null; // the answer on show: { id, until }
  let gone = '';
  const upd = talk.updates.pill();
  let t = null;
  const offNew = talk.feed.on((what, m) => {
    if (what !== 'new' || m.role !== 'assistant' || m.meta?.progress || /^\s*NO_REQUEST/i.test(m.text)) return;
    const words = m.meta?.say ?? m.text.replace(/[#*_`>]/g, '').replace(/\s+/g, ' ').trim();
    shown = { id: m.id, text: words.length > 160 ? `${words.slice(0, 159).trimEnd()}…` : words };
    clearTimeout(t);
    t = setTimeout(() => ((shown = null), draw()), 3500 + shown.text.length * 40);
    draw();
  });
  const close = (key) => h('button', { type: 'button', class: 'k-ib', 'aria-label': 'Close', onclick: () => ((gone = key), (shown = null), draw()) }, icon('x'));
  function draw() {
    const v = talk.view();
    buttonEl.dataset.voice = stripEl.dataset.voice = v.state;
    P.drawOrb(o, v.state);
    const b = P.belowOf();
    const s = talk.S;
    const key = b ? `${b.kind}|${b.title}|${s?.job?.id ?? ''}|${s?.phase}` : '';
    const acts = () => (b?.acts.length ? h('div', { class: 'k-acts' }, b.acts.map(([id, label, look]) => P.button(id, label, look, P.DO[id], stripEl))) : null);
    let what = null;
    if (v.state === 'recording') what = [['t'], () => [h('i', { class: 'k-dot', 'aria-hidden': 'true' }), h('b', {}, v.title), h('p', { 'aria-hidden': 'true' }), DISCARD.button ? Object.assign(P.dropButton(), { hidden: false }) : null]];
    else if (L.take || L.gotIt) what = [['t', v.title, v.sub], () => [h('b', {}, v.title), h('p', {}, v.sub)]];
    else if (b?.kind === 'ask' || b?.kind === 'cut') what = [['q', b], () => [h('div', { class: 'k-say' }, h('b', {}, b.title), b.sub ? h('p', {}, b.sub) : null, b.warnings.map((w) => h('p', { class: 'warn' }, w)), acts())]];
    else if (b?.kind === 'work' || (talk.busy() && !L.note)) what = [['w', v.title, v.sub, b?.acts], () => [h('div', { class: 'k-say' }, h('b', {}, v.title), h('p', {}, v.sub), b?.kind === 'work' && b.acts.length ? acts() : null), h('button', { type: 'button', class: 'k-btn stop', onclick: (e) => trusted(e) && talk.stop() }, 'Stop')]];
    else if (v.state === 'calibrating') what = [['c'], () => [h('b', {}, v.title), h('p', {}, v.sub)]];
    else if (L.note) what = [['n', L.note], () => [h('p', {}, L.note)]];
    else if ((shown || b?.acts.length) && gone !== key) what = [['a', shown?.id, b], () => [h('div', { class: 'k-say' }, h('p', {}, shown?.text ?? (b.title || 'Done.')), acts()), close(key)]];
    // The updates that wait: a line of their own when nothing else is told, else their number at the end of it. Not beside a
    // question, and not while something is said.
    const waits = talk.updates.count && !['t', 'q'].includes(what?.[0][0]);
    upd.draw(!!what);
    if (waits && !what) what = [['u'], () => [upd.el]];
    else if (waits) what = [[...what[0], 'u'], ((make) => () => [...make(), upd.el])(what[1])];
    stripEl.hidden = !what;
    redraw(stripEl, what?.[0] ?? null, () => what?.[1]() ?? []);
    // The words as they come are for the eyes: a screen reader is told once that it records.
    if (v.state === 'recording') text(stripEl.querySelector('p'), v.sub);
  }
  const offs = [talk.on(draw), offNew, desk.on('front', draw)];
  draw();
  return {
    close() {
      clearTimeout(t);
      offs.forEach((f) => f?.());
      buttonEl.replaceChildren();
      stripEl.replaceChildren();
    },
  };
}
