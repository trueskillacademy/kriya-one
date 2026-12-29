// "Add New App": the three cards, the one-time download for native apps, what it should do, name and icon. The icon is
// on the desktop at once and fills up while Kriya builds. The server (server/osnewapp.ts) keeps every app and its
// state; this page only shows it.
//   openNewApp(desk)      from the desktop's menu
//   watchNewApps(desk)    once, when the desk starts: the icons of the apps made here, and those still being built
//   openIcon(desk, id)    a click on one of those icons (its kind is 'newapp')

import { aiLine } from './ai.js';
import { appIcon, appIconPng, COLOURS, GLYPHS, PICTURES } from './glyphs.js';

const KINDS = {
  desk: { name: 'Kriya desktop app', line: 'Lives here on your desktop. Only you use it.', ex: 'A packing list that checks itself', ask: 'A list for each order: what goes in the box, and a tick when it is packed.', pick: ['check', 'leaf'] },
  web: { name: 'Publishable web app', line: 'Gets its own web address. Anyone with the link can use it.', ex: 'A sign-up page for a workshop', ask: 'People pick a date, leave their name, and get a short answer.', pick: ['pin', 'rose'] },
  native: { name: 'Native OS app', line: 'Installs on your computer, like any other program.', ex: 'A timer that also works offline', ask: 'A large timer for glue and paint. It rings when a part is dry.', pick: ['bell', 'plum'] },
};
const GLYPH_NAMES = { box: 'Box', check: 'Tick', leaf: 'Leaf', star: 'Star', pin: 'Pin', bell: 'Bell' };
const COLOUR_NAMES = { sea: 'Blue', leaf: 'Green', sun: 'Yellow', rose: 'Pink', plum: 'Purple', slate: 'Grey' };
const MOVING = ['waiting', 'building', 'checking'];
const API = '/api/os/newapp/';
const NO_AI = 'No AI is ready to build it. Set one up in Settings, under AI engines.';
const HOST = 'the computer Kriya runs on';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const size = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);
const iconId = (id) => `newapp:${id}`;
const says = (e) => String(e?.error || e?.message || 'That did not work. Try again.');

/** One per desk: what the server said last, and the open dialog. */
const states = new WeakMap();
function stateOf(desk) {
  let s = states.get(desk);
  if (!s) states.set(desk, (s = { data: null, seen: new Map(), timer: 0, close: null, live: null, leave: null, last: null, drafts: {} }));
  return s;
}
const get = (desk) => desk.api(`${API}list`);
const post = (desk, call, body = {}) => desk.api(API + call, { method: 'POST', body });
const base = (s) => s.data.parts.find((p) => p.id === 'base');

function css() {
  if (document.querySelector('link[data-newapp]')) return;
  const l = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: new URL('./newapp.css', import.meta.url).href });
  l.dataset.newapp = '';
  document.head.append(l);
}
/** One dialog at a time: the next step takes the place of the one before. */
function show(desk, title, html) {
  const s = stateOf(desk);
  css();
  leave(s);
  s.close?.();
  s.live = null;
  const el = document.createElement('div');
  el.className = `na${desk.phone ? ' na-phone' : ''}`;
  el.innerHTML = html;
  s.close = desk.dialog(el, { title });
  // Closed in any way: ×, Esc, a click beside it, the next step.
  el.closest('dialog')?.addEventListener('close', () => s.el === el && leave(s));
  s.el = el;
  return el;
}
/** What the dialog that goes away must still do: the microphone goes off. */
function leave(s) {
  const f = s.leave;
  s.leave = null;
  f?.();
}
function shut(desk) {
  const s = stateOf(desk);
  leave(s);
  s.close?.();
  s.close = s.live = null;
}
/** A button's work: once at a time; what goes wrong stands beside it. */
async function work(el, button, f) {
  const err = el.querySelector('.na-err');
  if (err) err.textContent = '';
  if (button) button.disabled = true;
  try {
    await f();
  } catch (e) {
    if (err) err.textContent = says(e);
    return e;
  } finally {
    if (button) button.disabled = false;
  }
}

// ---------------------------------------------------------------- the desktop's icons

function draw(desk) {
  const s = stateOf(desk);
  const there = new Set();
  for (const a of s.data.apps) {
    there.add(a.id);
    const was = s.seen.get(a.id);
    const icon = { id: iconId(a.id), name: a.name, icon: `new:${a.glyph}:${a.colour}`, kind: 'newapp', building: a.state === 'ready' ? undefined : a.fill, state: a.state, note: a.step ?? (a.state === 'failed' ? 'Did not work' : a.state === 'stopped' ? 'Stopped' : ''), tool: a.tool };
    if (!was) desk.addIcon(icon);
    else if (was.state !== a.state || was.fill !== a.fill || was.step !== a.step) desk.updateIcon(icon.id, icon);
    if (was && was.state !== a.state) turned(desk, a);
    s.seen.set(a.id, a);
  }
  for (const id of [...s.seen.keys()]) if (!there.has(id)) s.seen.delete(id), desk.removeIcon(iconId(id));
  s.live?.();
}
/** It is ready, or it did not work. Nobody is pulled out of the app they are in: it opens by itself only on the free desktop. */
function turned(desk, a) {
  if (a.state === 'ready') {
    if (!desk.front() && !dialogOpen(desk)) void open(desk, a);
    else desk.toast(`${a.name} is ready.`, { action: { label: 'Open', run: () => open(desk, a) } });
  } else if (a.state === 'failed') desk.toast(`${a.name} is not ready.`, { action: { label: 'See why', run: () => openIcon(desk, iconId(a.id)) } });
  else if (a.state === 'question' || a.state === 'asking') desk.toast(`${a.name}: Kriya has a question.`, { action: { label: 'Answer', run: () => openIcon(desk, iconId(a.id)) } });
}
const dialogOpen = (desk) => !!stateOf(desk).close && !!document.querySelector('.na');

async function refresh(desk) {
  const s = stateOf(desk);
  clearTimeout(s.timer);
  try {
    s.data = await get(desk);
    draw(desk);
  } catch (e) {
    if (!s.data) throw e;
  }
  const busy = s.data.apps.some((a) => MOVING.includes(a.state) || a.state === 'asking') || base(s).state === 'loading';
  clearTimeout(s.timer);
  if (busy) s.timer = setTimeout(() => void refresh(desk).catch(() => {}), 1000);
}
export const watchNewApps = (desk) => refresh(desk).catch(() => {});

async function open(desk, a) {
  if (a.kind !== 'native') return desk.openApp(a.open.app, { tab: a.open.tab });
  try {
    await post(desk, 'open', { id: a.id });
    desk.toast(desk.phone ? `${a.name} opens on ${HOST}.` : `${a.name} opens.`);
  } catch (e) {
    desk.toast(says(e));
  }
}

// ---------------------------------------------------------------- the three cards

export async function openNewApp(desk) {
  const s = stateOf(desk);
  try {
    await refresh(desk);
  } catch (e) {
    return void desk.toast(says(e));
  }
  const p = base(s);
  // The third kind is offered once its parts are published for this system (server/osshellparts.ts), without a change here.
  const note = p.state === 'none' || p.state === 'failed' ? 'Needs a one-time download' : p.state === 'loading' ? 'The download is running' : '';
  const el = show(desk, 'What kind of app?', `<p class="na-sub">Pick one. Kriya builds it, you say what it should do.</p><div class="na-kinds">${Object.entries(KINDS).filter(([k]) => k !== 'native' || p.state !== 'unavailable').map(([k, d]) => `<button type="button" data-kind="${k}"><div class="pic">${PICTURES[k]}</div><div class="tx"><h3>${d.name}</h3><p>${desk.phone && k === 'native' ? `Made for ${HOST}, not for this phone.` : d.line}</p><p class="ex"><b>For example:</b> ${d.ex}</p>${k === 'native' && note ? `<p class="dn">${note}</p>` : ''}</div></button>`).join('')}</div>`);
  el.querySelectorAll('[data-kind]').forEach((b) => (b.onclick = () => (b.dataset.kind === 'native' && !['have', 'loading'].includes(base(s).state) ? ready(desk) : form(desk, b.dataset.kind))));
}

/** The first native app only: how large, and may Kriya. */
function ready(desk) {
  const s = stateOf(desk);
  const p = base(s);
  const sys = s.data.system;
  const cannot = p.state === 'unavailable';
  const el = show(desk, cannot ? `${sys} apps` : `Get ready to make ${sys} apps`, `${cannot ? '' : `<p class="na-sub">${desk.phone ? `The app is made for ${HOST}, and the download goes there. Not onto this phone.` : 'You do this once. After that, you start right away.'}</p>`}<div class="na-ready"><div class="pic">${PICTURES.native}</div><div>${
    cannot
      ? `<p>Making ${sys} apps is not available yet. It comes with a later version of Kriya.</p><p>A Kriya desktop app or a web app can be made today.</p><div class="na-row"><button type="button" class="na-btn go" data-later>Pick another kind</button></div>`
      : `<p>Kriya needs a few more parts for this. They did not come with Kriya, so people who never make such an app never have to download them.</p><p class="size">${size(p.size)}</p><p>You can describe your app while they arrive.</p><div class="na-row"><button type="button" class="na-btn go" data-get>Download</button><button type="button" class="na-btn" data-later>Not now</button><p class="na-err" role="alert">${esc(p.note)}</p></div>`
  }</div></div>`);
  el.querySelector('[data-later]').onclick = () => openNewApp(desk);
  const g = el.querySelector('[data-get]');
  if (g) g.onclick = () => work(el, g, async () => {
    await post(desk, 'parts/get', { id: 'base' });
    await refresh(desk);
    form(desk, 'native');
  });
}
const loadHtml = (p) => (p.state === 'have' ? '<span class="ok">Downloaded</span>' : p.state === 'loading' ? `<span>Downloading, ${Math.round((100 * p.done) / p.size)}% of ${size(p.size)}</span><span class="bar"><i style="width:${(100 * p.done) / p.size}%"></i></span>` : `<span>${esc(p.note ?? 'Not downloaded')}</span>`);

// ---------------------------------------------------------------- what it should do, name, icon

function form(desk, kind) {
  const s = stateOf(desk);
  const had = s.drafts[kind] ?? {}; // written or spoken before, and the form was closed: it is still there
  const K = KINDS[kind];
  const pick = { glyph: had.glyph ?? K.pick[0], colour: had.colour ?? K.pick[1] };
  const loading = kind === 'native' && base(s).state === 'loading';
  const el = show(desk, 'Tell Kriya about it', `<p class="na-sub">${K.name}${kind === 'native' && desk.phone ? `, made for ${HOST}` : ''}</p><form class="na-form" novalidate>${loading ? '<div class="na-ld" role="status"></div>' : ''}<div><div class="na-ask"><label for="na-want">What should it do?</label><button type="button" class="na-btn na-speak"></button></div><textarea id="na-want" rows="3" aria-describedby="na-said" placeholder="${esc(K.ask)}"></textarea><div class="na-said" id="na-said"></div><p class="na-long" role="status" hidden></p><label for="na-name">Name</label><input id="na-name" type="text" maxlength="40" autocomplete="off" value="${esc(had.name)}"><span class="lb">Icon</span><div class="na-pick" role="group" aria-label="Icon">${Object.keys(GLYPHS).map((g) => `<button type="button" data-glyph="${g}" aria-label="${GLYPH_NAMES[g]}"><img alt=""></button>`).join('')}</div><div class="na-pick" role="group" aria-label="Colour">${Object.entries(COLOURS).map(([c, [a, b]]) => `<button type="button" class="col" data-colour="${c}" aria-label="${COLOUR_NAMES[c]}"><i style="background:linear-gradient(145deg,${a},${b})"></i></button>`).join('')}</div></div><div class="na-look"><img alt=""><span></span><small>${K.name}</small></div><div data-ai></div><div class="na-row"><button type="button" class="na-btn" data-back>Back</button><p class="na-err" role="alert"></p><button type="submit" class="na-btn go">Build it</button></div></form>`);
  const [want, name] = ['#na-want', '#na-name'].map((q) => el.querySelector(q));
  want.value = had.want ?? '';
  want.setSelectionRange(want.value.length, want.value.length); // spoken words are added at the end, or where the person puts the cursor
  // Long is fine; too long is said, and nothing is ever cut off.
  const max = s.data.wantMax;
  const long = el.querySelector('.na-long');
  const count = () => {
    const n = want.value.trim().length;
    long.hidden = n < max * 0.9;
    long.toggleAttribute('data-bad', n > max);
    const t = long.hidden ? '' : n > max ? `This is too long: ${n.toLocaleString('en')} of ${max.toLocaleString('en')} characters. Make it shorter before you build. Nothing was cut off.` : `${n.toLocaleString('en')} of ${max.toLocaleString('en')} characters`;
    if (long.textContent !== t) long.textContent = t;
  };
  count();
  const [button, line] = ['.na-speak', '.na-said'].map((q) => el.querySelector(q));
  let mic = null;
  button.hidden = true;
  const listens = import('./speak.js').then((m) => {
    if (!el.isConnected) return;
    mic = m.speakInto(want, { button, line });
    button.hidden = false;
  });
  listens.catch(() => {}); // it can’t be loaded: typing works
  const draft = () => (s.drafts[kind] = { ...pick, want: want.value, name: name.value });
  let sent = false;
  void s.last?.then(() => {
    const w = s.drafts[kind]?.want ?? ''; // the form was opened again before they were there
    if (el.isConnected && w.length > want.value.length && w.startsWith(want.value)) (want.value = w), want.dispatchEvent(new Event('input', { bubbles: true }));
  });
  s.leave = () => {
    const over = mic?.close();
    if (sent) return;
    draft();
    s.last = over?.then(() => void (s.drafts[kind] && draft())); // the last words come a moment later
  };
  // Esc while it listens stops that, and does not close the form.
  el.addEventListener('keydown', (e) => e.key === 'Escape' && !e.defaultPrevented && mic?.on && (e.preventDefault(), e.stopPropagation(), void mic.stop()));
  el.addEventListener('spoken', () => (count(), want.removeAttribute('aria-invalid'), (el.querySelector('.na-err').textContent = '')));
  const look = () => {
    el.querySelectorAll('[data-glyph]').forEach((b) => (b.setAttribute('aria-pressed', b.dataset.glyph === pick.glyph), (b.firstChild.src = appIcon(b.dataset.glyph, pick.colour))));
    el.querySelectorAll('[data-colour]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.colour === pick.colour));
    el.querySelector('.na-look img').src = appIcon(pick.glyph, pick.colour);
    el.querySelector('.na-look span').textContent = name.value.trim() || 'New app';
  };
  look();
  const ai = aiLine(desk, el.querySelector('[data-ai]'));
  el.oninput = (e) => {
    look();
    count();
    e.target.removeAttribute('aria-invalid');
    el.querySelector('.na-err').textContent = '';
  };
  el.querySelectorAll('.na-pick button').forEach((b) => (b.onclick = () => (Object.assign(pick, b.dataset), look())));
  el.querySelector('[data-back]').onclick = () => openNewApp(desk);
  if (loading) (s.live = () => (el.querySelector('.na-ld').innerHTML = loadHtml(base(s))))();
  let warned = false;
  el.querySelector('form').onsubmit = async (e) => {
    e.preventDefault();
    const go = el.querySelector('[type=submit]');
    if (go.disabled) return;
    if (mic) {
      go.disabled = true;
      const all = await mic.finish();
      go.disabled = false;
      if (!el.isConnected) return;
      if (!all && !warned) return (warned = true), void (el.querySelector('.na-err').textContent = 'Some of what you said is not in the box. Try again above, or press Build it once more to go on without it.');
    }
    for (const [f, text] of [[want, 'Say in a few words what it should do.'], [name, 'Give it a name.']]) {
      const empty = !f.value.trim();
      f.setAttribute('aria-invalid', empty);
      if (empty) return f.focus(), void (el.querySelector('.na-err').textContent = text);
    }
    if (want.value.trim().length > max) return want.setAttribute('aria-invalid', true), want.focus(), count();
    if (ai.none()) return void (el.querySelector('.na-err').textContent = NO_AI);
    void work(el, go, async () => {
      const png = await appIconPng(pick.glyph, pick.colour);
      await post(desk, 'create', { kind, want: want.value, name: name.value, icon: { ...pick, png }, ai: ai.choice() });
      sent = true;
      delete s.drafts[kind];
      shut(desk);
      await refresh(desk);
      if (desk.front()) desk.showDesktop(true);
    }).then((x) => {
      if (x?.code === 'name') name.setAttribute('aria-invalid', true), name.focus();
      if (x?.code === 'want') want.setAttribute('aria-invalid', true), want.focus();
      if (x?.code === 'no_parts') void refresh(desk).then(() => ready(desk));
    });
  };
  want.focus();
}

// ---------------------------------------------------------------- one app: a click on its icon

export async function openIcon(desk, id) {
  const s = stateOf(desk);
  await refresh(desk).catch(() => {});
  const a = s.data?.apps.find((x) => iconId(x.id) === id);
  if (!a) return;
  if (a.state === 'ready') return open(desk, a);
  if (a.state === 'asking') return void desk.openApp('whiteboard', { tab: a.open.tab });
  if (a.state === 'question') return question(desk, a);
  if (a.state === 'failed' || a.state === 'stopped') return failed(desk, a);
  const el = one(desk, a, a.name, `<p data-step></p>${a.ai ? `<p class="na-by">Built by ${esc(a.ai.words)}</p>` : '<p hidden></p>'}<div class="na-ld"><span class="bar"><i></i></span></div>`, `<button type="button" class="na-btn" data-do="stop">Stop</button><p class="na-err" role="alert"></p><span class="sp"></span>${a.workerId ? '<button type="button" class="na-btn go" data-work>See the work</button>' : ''}`);
  const w = el.querySelector('[data-work]');
  if (w) w.onclick = () => (shut(desk), desk.openApp('workforce', { tab: a.workerId }));
  (s.live = () => {
    const x = s.data.apps.find((y) => y.id === a.id);
    if (!x || !MOVING.includes(x.state)) return shut(desk);
    el.querySelector('[data-step]').textContent = x.step;
    el.querySelector('.bar i').style.width = `${Math.round(x.fill * 100)}%`;
  })();
}
/** The picture, a text and buttons; `data-do` is a call of the server about this app. */
function one(desk, a, title, html, buttons, more = () => ({})) {
  const el = show(desk, title, `<div class="na-one"><img src="${appIcon(a.glyph, a.colour)}" alt="">${html}<div class="na-row">${buttons}</div></div>`);
  el.querySelectorAll('[data-do]').forEach((b) => (b.onclick = () => work(el, b, async () => {
    await post(desk, b.dataset.do, { id: a.id, how: b.dataset.how, ...more(b.dataset.do) });
    shut(desk);
    await refresh(desk);
  }).then((e) => e?.code === 'no_parts' && ready(desk))));
  return el;
}
function failed(desk, a) {
  let ai = null;
  const el = one(desk, a, a.state === 'stopped' ? `${a.name} is stopped` : `${a.name} is not ready`, `<p>${esc(a.why)}</p><p>What was made so far is kept.</p><div data-ai></div>`, '<button type="button" class="na-btn" data-do="remove">Remove</button><p class="na-err" role="alert"></p><button type="button" class="na-btn go" data-do="retry">Try again</button>', (call) => (call === 'retry' ? { ai: ai?.choice() } : {}));
  ai = aiLine(desk, el.querySelector('[data-ai]'), a.ai);
}

/** It needs more than the ready-made program can do. The large tools are offered only once Kriya can really get them. */
function question(desk, a) {
  const s = stateOf(desk);
  const t = s.data.parts.find((p) => p.id === 'tools');
  const can = t.state !== 'unavailable';
  one(desk, a, `${a.name} needs more`, `<p>What it needs: ${esc(a.more)}. For that Kriya needs the ${esc(t.name.replace(/^E/, 'e'))}${can && t.size ? `, ${size(t.size)}` : ''}.</p><p>${can ? 'May Kriya download them?' : 'Kriya can’t get them yet. It can make the app without that part today.'}</p><div></div>`,
    `<button type="button" class="na-btn" data-do="remove">Don’t build it</button><p class="na-err" role="alert"></p>${can ? '<button type="button" class="na-btn" data-do="answer" data-how="without">Without that part</button><button type="button" class="na-btn go" data-do="answer" data-how="tools">Download</button>' : '<button type="button" class="na-btn go" data-do="answer" data-how="without">Make it without</button>'}`);
}
