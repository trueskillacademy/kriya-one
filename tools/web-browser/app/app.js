// Web Browser canvas app: the live screencast of the assistant's Chromium (SSE frames from the backend), the URL,
// the last action with a marker where it clicked, "Take control" (clicks, wheel and keys go to Chromium), and the
// grounding dropdown: which vision model (or the page's text only) finds elements for this session, switched at once
// for the assistant's next action (POST api/grounding; the backend keeps it in the tool's state).
import * as Sound from './audio.js';
import { tapToHear } from './taptohear.js';
import { passes, scrollMode } from './watchscroll.js';

const $ = (id) => document.getElementById(id);
const img = $('img'), screen = $('screen'), stage = $('stage');
const V = { w: 1280, h: 800, ctl: false, lastMove: 0, esc: 0, session: null, pin: null, view: Math.random().toString(36).slice(2, 12).padEnd(10, '0') };
const api = (p) => `api/${p}?session=${encodeURIComponent(V.session)}${V.pin ? `&tab=${encodeURIComponent(V.pin)}` : ''}`;

// ---------------------------------------------------------------- stream
function fit() {
  const r = stage.getBoundingClientRect();
  const k = Math.min((r.width - 24) / V.w, (r.height - 24) / V.h);
  if (!(k > 0)) return;
  img.style.width = `${Math.floor(V.w * k)}px`;
  img.style.height = `${Math.floor(V.h * k)}px`;
}
new ResizeObserver(fit).observe(stage);

const over = (msg) => { $('over').textContent = msg ?? ''; $('over').classList.toggle('show', !!msg); };
function setUrl(url, title) {
  if (document.activeElement !== $('url')) $('url').value = url === 'about:blank' ? '' : url ?? '';
  $('url').title = title ?? '';
  $('lock').classList.toggle('http', !/^https:/.test(url ?? ''));
  if (title) document.title = `${title} · ${V.pin ? 'Pop-up' : 'Browser'} · ${V.session}`;
}

function connect() {
  const es = new EventSource(`${api('stream')}&view=${V.view}`);
  es.onopen = () => $('live').classList.add('on');
  es.addEventListener('frame', (e) => {
    const f = JSON.parse(e.data);
    if (f.w !== V.w || f.h !== V.h) { V.w = f.w; V.h = f.h; fit(); }
    img.src = `data:image/jpeg;base64,${f.d}`;
    over(null);
    const l = $('live'); l.classList.remove('blip'); void l.offsetWidth; l.classList.add('blip');
  });
  es.addEventListener('page', (e) => { const p = JSON.parse(e.data); setUrl(p.url, p.title); });
  es.addEventListener('state', (e) => {
    const s = JSON.parse(e.data);
    if (s.browser === false) over(`Browser not running${s.error ? ` (${s.error})` : ''}: restarting…`);
    if (s.closed === true) over(s.popupClosed ? 'This pop-up closed. Its page is back in the session’s own view.' : `Session "${V.session}" is closed (or not opened yet)`);
    if (s.popupTabs !== undefined && !V.ptBusy) $('popuptabs').checked = !!s.popupTabs;
    if (s.closed === false) over(null);
    if (s.grounding) showGrounding(s.grounding);
    if (s.control !== undefined && s.control !== V.ctl) setCtl(s.control, false);
    if (s.private !== undefined) $('priv').hidden = !s.private;
    if (s.audio !== undefined) audioSetting(s.audio);
    if (s.sound !== undefined) tap.apply(s.sound);
  });
  es.addEventListener('mark', (e) => showMark(JSON.parse(e.data)));
  es.addEventListener('downloads', (e) => showDownloads(JSON.parse(e.data)));
  es.addEventListener('tabs', (e) => showTabs(JSON.parse(e.data).tabs));
  es.onerror = () => { $('live').classList.remove('on'); over('Reconnecting…'); };
}

// ---------------------------------------------------------------- grounding dropdown
// g = {choice, name, vision, reachable, options: [{id, name, title}]}. Green: a vision model answers; amber: DOM only,
// or the chosen model is unreachable (actions then fall back to the page's text, and the tooltip says so).
// BR2: the session's pages. The view follows a new pop-up by itself (server.mjs); a click here shows another page
// (the assistant's next step acts on it too), × closes a pop-up (the view goes back to the page that opened it).
const knownTabs = new Set();
function showTabs(tabs = []) {
  const nav = $('tabs');
  if (!nav) return; // a pinned pop-up view (BR3) has no strip
  nav.hidden = tabs.length < 2;
  nav.replaceChildren(...tabs.map((t) => {
    const li = document.createElement('div');
    li.className = `tab${t.popup ? ' popup' : ''}${knownTabs.size && !knownTabs.has(t.id) ? ' fresh' : ''}`;
    const go = document.createElement('button');
    go.type = 'button';
    go.className = 'go';
    go.title = t.url || t.title;
    if (t.active) go.setAttribute('aria-current', 'page');
    const kind = document.createElement('span');
    kind.className = 'kind';
    kind.textContent = t.popup ? 'pop-up' : 'page';
    const label = document.createElement('span');
    label.className = 't';
    label.textContent = t.title || t.url || 'New tab';
    go.append(kind, label);
    go.addEventListener('click', () => tabCmd({ id: t.id }));
    li.append(go);
    if (t.popup) {
      const x = document.createElement('button');
      x.type = 'button';
      x.className = 'x';
      x.textContent = '×';
      x.setAttribute('aria-label', `Close pop-up ${t.title || t.url}`);
      x.addEventListener('click', () => tabCmd({ id: t.id, close: true }));
      li.append(x);
    }
    return li;
  }));
  for (const t of tabs) knownTabs.add(t.id);
  nav.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest', container: 'nearest' });
}
const tabCmd = (b) => fetch(api('tab'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).catch(() => {});

function showGrounding(g) {
  const sel = $('ground');
  if (document.activeElement === sel && sel.dataset.busy) return; // the user is choosing: don't pull the list away
  sel.replaceChildren(...g.options.map((o) => Object.assign(document.createElement('option'), { value: o.id, textContent: o.name, title: o.title ?? '', selected: o.id === g.choice })));
  sel.value = g.choice;
  const ok = g.vision && g.reachable;
  $('groundwrap').className = `gsel ${ok ? 'la' : 'dom'}`;
  $('groundwrap').dataset.choice = g.choice;
  $('groundwrap').title = !g.vision ? 'DOM only: elements are found by their text in the page'
    : g.reachable ? `Elements are found by ${g.name} on a screenshot (${g.options.find((o) => o.id === g.choice)?.title ?? ''})`
    : `${g.name} is unreachable: elements are found by their text in the page until it answers`;
}
$('ground').addEventListener('focus', (e) => (e.target.dataset.busy = '1'));
$('ground').addEventListener('blur', (e) => delete e.target.dataset.busy);
$('ground').addEventListener('change', async (e) => {
  const sel = e.target;
  delete sel.dataset.busy;
  try {
    const r = await fetch(api('grounding'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ choice: sel.value }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    showGrounding(j);
    $('action').textContent = `Grounding: ${j.name}${j.vision && !j.reachable ? ' (unreachable: DOM fallback)' : ''}`;
  } catch (err) {
    $('action').textContent = `Grounding not changed: ${err.message}`;
  }
  sel.blur();
});

// ---------------------------------------------------------------- audio (Launchpad settings → browser & gpu)
// Off until the speaker is pressed; app/audio.js streams, decodes and plays it (jitter buffer, fades on stalls).
// No sound comes (U9): the speaker STAYS on and says why next to it ("Sound is off in Settings", "No audio from this
// page"; the detail on hover and in the status line) while app/audio.js tries the stream again; the label goes once
// sound comes. Only a browser that can't play it at all mutes (with the reason). Never a silent flip back to mute.
function soundProblem(p) {
  const m = $('audiomsg');
  if (!p) {
    m.hidden = true;
    $('spk').title = 'Play the page\'s sound here';
    tap?.sync();
    return;
  }
  if (p.fatal) audioOff();
  m.hidden = false;
  m.textContent = p.short;
  m.title = `${p.short}: ${p.text}`;
  $('spk').title = p.fatal ? `${p.short}: ${p.text}` : `${p.short}: ${p.text}. Trying again; click to mute`;
  $('action').textContent = `${p.short} (${p.text})${p.fatal ? '' : ' · trying again…'}`;
  tap?.sync();
}
// The setting ("Stream audio to the live view", or the assistant's browser_audio) went off: a speaker that is on stays
// on and says "Sound is off in Settings" (its stream is refused until it comes back on); one that is off hides.
// Back on: tried again at once.
function audioSetting(on) {
  V.audioSetting = on;
  $('audio').hidden = !on && !Sound.playing();
  if (!Sound.playing()) return;
  if (!on) Sound.kick({ kind: 'off', short: Sound.OFF, text: 'the sound is turned off for this live view' });
  else if (Sound.problem()) Sound.kick();
}
function audioOff() {
  Sound.stop();
  $('audiomsg').hidden = true;
  if (V.audioSetting === false) $('audio').hidden = true; // off in the settings, and now muted: no speaker
  $('spk').textContent = '🔇'; $('spk').setAttribute('aria-pressed', 'false'); $('audio').classList.remove('on');
  tap?.sync();
}
function audioOn() {
  $('audiomsg').hidden = true;
  $('spk').title = 'Play the page\'s sound here';
  if (!Sound.start(api('audio'), Number($('vol').value) / 100, soundProblem)) return false;
  $('spk').textContent = '🔊'; $('spk').setAttribute('aria-pressed', 'true'); $('audio').classList.add('on');
}
// The assistant's browser_audio: plays, or asks for a tap ("Tap to hear"), and tells the backend which (app/taptohear.js).
const tap = tapToHear({ stage, start: audioOn, stop: audioOff, playing: Sound.playing, running: Sound.running, problem: Sound.problem,
  volume: (v) => { $('vol').value = v; Sound.setVolume(v / 100); },
  report: (b) => fetch(api('sound'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ view: V.view, ...b }) }).catch(() => {}) });
$('spk').onclick = () => { tap.hide(); if (Sound.playing()) audioOff(); else { audioOn(); setTimeout(tap.sync, 500); } };
$('vol').oninput = () => Sound.setVolume(Number($('vol').value) / 100);
window.addEventListener('pagehide', audioOff);

// ---------------------------------------------------------------- downloads chip
const kb = (n) => (n == null ? '' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
function showDownloads(d) {
  const chip = $('dl');
  chip.hidden = !d.count && !d.going.length;
  if (chip.hidden) return;
  const g = d.going[0];
  chip.textContent = g ? `⬇ ${g.name} ${kb(g.received)}…` : `⬇ ${d.count} · ${d.last.name} (${kb(d.last.size)})`;
  chip.title = d.last ? `Saved: ${d.last.path}${d.count > 1 ? ` (${d.count} downloads in this session)` : ''}` : 'Downloading…';
  chip.classList.toggle('going', !!g);
}

// ---------------------------------------------------------------- markers
const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
function showMark(m) {
  // The guard (lib/untrusted.mjs): a read of this page looked like a prompt injection. Cleared on the next page.
  if (m.kind === 'warn') return void (($('injtext').textContent = m.text), ($('inj').hidden = false));
  if (m.kind === 'status') $('inj').hidden = true;
  if (m.text) $('action').innerHTML = m.kind === 'status' ? esc(m.text) : `<b>${m.kind === 'find' ? 'Looking at' : m.kind === 'click' ? 'Clicking' : 'Doing'}</b> ${esc(m.text)}${m.via ? ` <span title="grounding">· ${esc(m.via)}</span>` : ''}`;
  if (m.replay || m.x == null) return;
  const els = [];
  const pct = (v) => `${(v * 100).toFixed(2)}%`;
  if (m.box) {
    const b = document.createElement('div');
    b.className = `mk box${m.kind === 'find' ? ' find' : ''}`;
    Object.assign(b.style, { left: pct(m.box[0]), top: pct(m.box[1]), width: pct(m.box[2] - m.box[0]), height: pct(m.box[3] - m.box[1]) });
    els.push(b);
  }
  const d = document.createElement('div');
  d.className = 'mk dot';
  Object.assign(d.style, { left: pct(m.x), top: pct(m.y) });
  els.push(d);
  if (m.text) {
    const l = document.createElement('div');
    l.className = 'mk label';
    l.textContent = m.text;
    Object.assign(l.style, { left: pct(Math.min(m.box?.[0] ?? m.x, 0.7)), top: pct(m.box?.[1] ?? m.y) });
    els.push(l);
  }
  $('marks').append(...els);
  setTimeout(() => els.forEach((e) => e.classList.add('fade')), 2600);
  setTimeout(() => els.forEach((e) => e.remove()), 3400);
}

// ---------------------------------------------------------------- take control
// One batch in flight at a time; a move replaces the move queued before it (only where the pointer is now matters), and
// a batch that gets no answer in 10 s is given up (the backend reconnects a stale tab: 0.4.10 W1), so input never
// stays stuck behind it.
let queue = [], flushing = false;
const isMove = (e) => e?.t === 'mouse' && e.type === 'mouseMoved';
async function send(ev) {
  if (isMove(ev) && isMove(queue.at(-1))) queue[queue.length - 1] = ev;
  else queue.push(ev);
  if (flushing) return;
  flushing = true;
  while (queue.length) {
    const events = queue; queue = [];
    await fetch(api('input'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ events }), signal: AbortSignal.timeout(10_000) }).catch(() => {});
  }
  flushing = false;
}
// The buttons pressed in the page from here and not yet released: let go when control ends, or the press is cancelled.
const held = new Map();
function letGo() {
  for (const [button, p] of held) send({ t: 'mouse', type: 'mouseReleased', ...p, button, clicks: 1, mods: 0 });
  held.clear();
}
function setCtl(on, tell = true) {
  if (!on) letGo();
  V.ctl = on;
  $('ctl').classList.toggle('on', on);
  $('ctl').textContent = on ? 'Hand back' : 'Take control';
  // During a hand-off the bar's own button takes and gives back control (the header's is hidden then: one of each).
  $('htake').textContent = on ? 'Stop control' : 'Take control';
  $('htake').setAttribute('aria-pressed', String(on));
  stage.classList.toggle('ctl', on);
  $('ctlnote').hidden = !on;
  if (on) stage.focus();
  if (tell) fetch(api('control'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ on }) }).catch(() => {});
  if (tell && window.UPA?.setState) UPA.setState({ user_control: on }).catch(() => {});
}
$('ctl').onclick = () => setCtl(!V.ctl);
const mods = (e) => (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
const pos = (e) => { const r = img.getBoundingClientRect(); return { x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)) }; };
const BTN = ['left', 'middle', 'right'];
// Only with control (item 104: watching, the clicker's scroll is the one input that passes; watchscroll.js).
// The pointer is captured while pressed, so a release outside the image (a drag onto the bar) still reaches the page.
img.addEventListener('pointerdown', (e) => {
  if (!passes('mouse', V)) return;
  e.preventDefault(); stage.focus();
  try { img.setPointerCapture(e.pointerId); } catch {}
  held.set(BTN[e.button] || 'left', pos(e));
  send({ t: 'mouse', type: 'mousePressed', ...pos(e), button: BTN[e.button] || 'left', clicks: e.detail || 1, mods: mods(e) });
});
img.addEventListener('pointerup', (e) => {
  const button = BTN[e.button] || 'left';
  if (!held.delete(button) && !passes('mouse', V)) return;
  send({ t: 'mouse', type: 'mouseReleased', ...pos(e), button, clicks: e.detail || 1, mods: mods(e) });
});
img.addEventListener('pointercancel', letGo);
img.addEventListener('pointermove', (e) => {
  if (!passes('mouse', V) || performance.now() - V.lastMove < 50) return;
  V.lastMove = performance.now();
  send({ t: 'mouse', type: 'mouseMoved', ...pos(e), button: e.buttons & 1 ? 'left' : 'none', mods: mods(e) });
});
stage.addEventListener('wheel', (e) => { if (!passes('wheel', V)) return; e.preventDefault(); send({ t: 'mouse', type: 'mouseWheel', ...pos(e), dx: e.deltaX, dy: e.deltaY }); }, { passive: false });
stage.addEventListener('contextmenu', (e) => { if (V.ctl) e.preventDefault(); });
stage.addEventListener('keydown', (e) => {
  if (!passes('key', V) || e.isComposing) return;
  if (e.key === 'Escape') { if (Date.now() - V.esc < 600) { setCtl(false); return; } V.esc = Date.now(); }
  // BR-XTERM: let Ctrl+V / Cmd+V / Ctrl+Shift+V trigger the browser's native paste event so we forward
  // the user's real clipboard text via CDP Input.insertText instead of sending Ctrl+V to an empty remote clipboard.
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'v') return;
  e.preventDefault();
  if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) send({ t: 'text', text: e.key, code: e.code || '' });
  else send({ t: 'key', key: e.key, mods: mods(e) });
});
window.addEventListener('paste', (e) => {
  if (!passes('paste', V)) return;
  const ae = document.activeElement;
  if (ae && ae !== stage && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable)) return;
  const text = e.clipboardData?.getData('text/plain') || e.clipboardData?.getData('text') || '';
  if (!text) return;
  e.preventDefault();
  send({ t: 'paste', text });
});

// ---------------------------------------------------------------- the clicker's scroll (item 102)
// The panel's clicker scroll (a double press of ▼ / ▲ in review mode, by default) arrives here as
// {upa:'browser-scroll', id, dir, frac} (web/browserscroll.js): a wheel at the pointer (the air mouse) on the remote
// page, else at its topmost scroll container (server.mjs api/scroll), so an open cart drawer scrolls, not the page
// behind it. Item 104: also while the user only watches, when the panel's setting says so (`watch`): the only input
// that passes without control (watchscroll.js); otherwise, as b26, only with control. The answer
// {upa:'browser-scroll:result', id, moved, end, line, watch | reason: 'control' | 'busy'} lets the panel nudge or hint.
const P = { x: null, y: null };
stage.addEventListener('pointermove', (e) => {
  const r = img.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
  if (r.width && x >= 0 && x <= 1 && y >= 0 && y <= 1) Object.assign(P, { x, y });
  else P.x = P.y = null;
}, { passive: true });
stage.addEventListener('pointerleave', () => { P.x = P.y = null; });
// Review mode's controls cover the view's top right: the header keeps that room free (app.css --panel-reserve).
addEventListener('message', (e) => {
  const m = e.data;
  if (m?.upa !== 'browser-view' || e.source !== window.parent) return;
  const px = typeof m.reserve === 'number' && Number.isFinite(m.reserve) ? Math.min(480, Math.max(0, Math.round(m.reserve))) : 0;
  document.documentElement.style.setProperty('--panel-reserve', `${px}px`);
  document.body.classList.toggle('reserved', px > 0);
});
if (window.parent !== window) window.parent.postMessage({ upa: 'browser-view:hello' }, '*');
addEventListener('message', async (e) => {
  const m = e.data;
  if (m?.upa !== 'browser-scroll' || e.source !== window.parent || window.parent === window) return;
  const reply = (v) => e.source.postMessage({ upa: 'browser-scroll:result', id: m.id, ...v }, '*');
  const mode = scrollMode({ ctl: V.ctl, watch: m.watch === true });
  if (!mode) {
    $('action').textContent = 'Take control to scroll this page with the clicker';
    return reply({ moved: 0, reason: 'control' });
  }
  const at = P.x != null ? { x: P.x, y: P.y } : {};
  try {
    const r = await fetch(api('scroll'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dir: m.dir < 0 ? -1 : 1, frac: m.frac, watch: mode === 'watch', ...at }) });
    const j = await r.json().catch(() => ({}));
    reply(r.ok ? j : { moved: 0, reason: j.reason ?? 'error', error: j.error });
  } catch (err) {
    reply({ moved: 0, reason: 'error', error: err.message });
  }
});

// ---------------------------------------------------------------- toolbar
$('back').onclick = () => send({ t: 'back' });
$('fwd').onclick = () => send({ t: 'forward' });
$('reload').onclick = () => send({ t: 'reload' });
$('urlform').onsubmit = (e) => { e.preventDefault(); const v = $('url').value.trim(); if (v) send({ t: 'nav', url: v }); $('url').blur(); };

// ---------------------------------------------------------------- hand-off (browser_handoff, docs/BROWSER-HANDOFF.md)
// The item's state carries {handoff: {id, reason, status, reminders}} while the assistant waits for the user. This bar
// is the one place it shows while the panel is in view (0.4.10 W3): what to do, Take control (it toggles), Dictate
// secret (the panel's secure dictation, asked with {upa: 'browser-handoff-dictate'}) and Done, hand back. A reminder
// updates the bar's title. The panel opened from the notification's link asks this view to take control
// ({upa: 'browser-handoff-take'}); "Done, hand back" tells the agent server (same origin as the panel: its login
// cookie), which puts the inbox item for the assistant.
const H = { id: null, taking: false };
const embedded = window.parent !== window;
function showHandoff(h) {
  const waiting = h?.status === 'waiting';
  const was = H.id;
  H.id = waiting ? h.id : null;
  $('handoff').hidden = !waiting;
  $('ctl').hidden = waiting;
  if (waiting) {
    const n = Number(h.reminders) || 0;
    const title = n ? `Reminder: the assistant is still waiting for you${n > 1 ? ` (${n}×)` : ''}` : 'The assistant needs you';
    if ($('htitle').textContent !== title) $('htitle').textContent = title;
    if ($('hreason').textContent !== (h.reason || '')) $('hreason').textContent = h.reason || '';
    $('hdict').hidden = !embedded;
  } else if (was) {
    // Ended (here, on another device, timed out or withdrawn): control goes back, and the backend lets go of any
    // button and starts the view's connection afresh (0.4.10 W1: the view froze on the old page after a hand-off).
    if (V.ctl) setCtl(false);
    fetch(api('handback'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => {});
  }
}
async function handBack() {
  if (!H.id) return;
  $('hdone').disabled = true;
  try {
    const r = await fetch(`/api/browser-handoffs/${H.id}/done`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
    showHandoff(null);
    $('action').textContent = 'Handed back to the assistant';
  } catch (e) {
    $('action').textContent = `Could not hand back: ${e.message}`;
  } finally {
    $('hdone').disabled = false;
  }
}
$('hdone').onclick = handBack;
$('htake').onclick = () => setCtl(!V.ctl);
$('hdict').onclick = () => window.parent.postMessage({ upa: 'browser-handoff-dictate', id: H.id, session: V.session }, '*');
addEventListener('message', (e) => {
  const m = e.data;
  if (m?.upa !== 'browser-handoff-take') return;
  if (!V.ctl) setCtl(true);
  e.source?.postMessage({ upa: 'browser-handoff-taken', id: m.id }, '*');
});

// ---------------------------------------------------------------- settings (BR3)
// ⚙: "Each pop-up in its own canvas tab" (POST api/popuptabs; the MCP servers open those tabs, lib/popuptabs.mjs).
function optsOpen(open) {
  $('optsmenu').hidden = !open;
  $('opts').setAttribute('aria-expanded', String(open));
  if (open) $('popuptabs').focus();
}
$('opts').addEventListener('click', () => optsOpen($('optsmenu').hidden));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('optsmenu').hidden) { optsOpen(false); $('opts').focus(); } });
document.addEventListener('pointerdown', (e) => { if (!$('optsmenu').hidden && !e.target.closest('#optsmenu, #opts')) optsOpen(false); });
$('popuptabs').addEventListener('change', async (e) => {
  const on = e.target.checked;
  V.ptBusy = true; // a state update sent before this change must not flip the switch back
  const r = await fetch(api('popuptabs'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ on }) }).then((x) => x.json()).catch(() => null);
  V.ptBusy = false;
  e.target.checked = r ? !!r.on : !on;
});

// The session: ?session= in the URL, else the canvas item's state ({session}), else "main". BR3: ?tab= / the state's
// {tab}: this view is one pop-up of the session (its own canvas tab), pinned to that browser tab.
function start(session, tab) {
  if (V.session) return;
  V.session = String(session || 'main').toLowerCase();
  V.pin = /^[A-Fa-f0-9]{8,64}$/.test(tab ?? '') ? tab : null;
  $('sess').textContent = V.session;
  $('sess').title = `Browser session "${V.session}"`;
  document.title = `Browser · ${V.session}`;
  if (V.pin) {
    document.body.classList.add('pinned');
    $('pinbar').hidden = false;
    $('pinsess').textContent = V.session;
    $('tabs').remove(); // the strip is the session's own view's
    document.title = `Pop-up · ${V.session}`;
  }
  connect();
}
over('Connecting to the browser…');
const q = new URLSearchParams(location.search);
if (q.get('session')) start(q.get('session'), q.get('tab'));
if (window.UPA?.onState && q.get('item')) {
  UPA.onState((state) => (start(state?.session, state?.tab), showHandoff(state?.handoff)));
  setTimeout(() => start('main'), 2500); // no state: the master's session
} else start('main');
