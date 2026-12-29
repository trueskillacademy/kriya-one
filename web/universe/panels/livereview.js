// The window of a Live review: the running copy at the left, what was asked for at the right, the text box under it (on a
// phone the copy above, the list and the box below). The server does the work (server/livereview.ts, /api/os/live/…);
// the copy itself stands in ../live/stage.html. What came from the app or the worker is only ever text here.
import { panelFetch } from '/ui/panelauth.js';
import { talkNow } from '../kriya/talknow.js';
import { css } from '../live/index.js';
import { aiLine } from '../newapp/ai.js';
import { pointWindow } from '../pointlayer.js';
import { watch } from './live.js';
import { button, ic, make } from './ui.js';

const STATES = { waiting: 'Waiting', working: 'Working on it', asking: 'Needs an answer', done: 'Done', failed: 'Not done', undone: 'Taken back' };
const SIGNS = { waiting: 'clock', working: 'loader', asking: 'help', done: 'check', failed: 'x', undone: 'rotate-ccw' };
const HELD = 'This copy can’t send, publish, pay or use your accounts. The real app still can.';

const token = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24)))).replace(/\+/g, '-').replace(/\//g, '_');
/** A page of the copy under a token of its own, on this address and in an opaque origin. */
async function under(url) {
  const t = token();
  const r = await panelFetch('/api/canvas-origin/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url, token: t }) });
  if (!r.ok) throw new Error('The copy did not open. Close the window and open it again.');
  return `/_c/${t}${url}`;
}

export async function mount(el, desk, opts = {}) {
  css();
  const key = opts.tab;
  const id = `review:${key}`;
  const root = make('div', { className: 'osp lr' });
  el.replaceChildren(root);
  let V = null; // the review as the server has it
  let stage = null;
  let shown = 0; // the version in the frame
  let live = null;
  let over = false;
  let say0 = null; // the dictation ends with the window
  let say = null; // { box, text, note … } once the review is on screen
  const call = (what, body = {}) => desk.api(`/api/os/live/r/${V.id}/${what}`, { method: 'POST', body });
  const says = (e) => e?.error ?? e?.message ?? 'Kriya didn’t answer. Try again.';
  /** A button's call; what goes wrong stands above the text box. */
  const act = async (what, body) => {
    try {
      take(await call(what, body));
      return true;
    } catch (e) {
      say?.err(says(e));
      return false;
    }
  };

  // ---------------------------------------------------------------- the start

  function begin(o) {
    const which = make('div');
    const err = make('p', { className: 'lr-err', attrs: { role: 'alert' } });
    const go = button('Open the copy', async () => {
      err.textContent = '';
      if (ai.none()) return void (err.textContent = 'No AI is ready for this. Set one up in Kriya’s settings, under AI engines.');
      go.disabled = true;
      go.textContent = 'The copy is made…';
      try {
        const v = await desk.api('/api/os/live/start', { method: 'POST', body: { app: key, ...ai.choice() } });
        if (!over) await open(v);
      } catch (e) {
        err.textContent = says(e);
        go.disabled = false;
        go.textContent = 'Open the copy';
      }
    }, { cls: 'btn go' });
    const box = make('div', { className: 'lr-start na' },
      make('h2', { textContent: `Live review of ${o.name}` }),
      make('p', { textContent: 'A copy of the app opens with a copy of its data. Say what should be different and watch it change. The real app keeps working and stays as it is until you press Freeze.' }),
      which, err, make('div', { className: 'lr-row' }, go));
    root.replaceChildren(box);
    const ai = aiLine(desk, which, null, '/api/os/live/engines');
    go.focus({ preventScroll: true });
  }

  // ---------------------------------------------------------------- the copy

  async function open(v) {
    V = v;
    shown = 0;
    draw();
    const frame = make('iframe', { className: 'lr-stage', title: `Review copy of ${V.name}`, src: '/ui/universe/live/stage.html' });
    U.view.append(frame);
    await new Promise((ok, no) => {
      const end = Date.now() + 10_000;
      const look = () => (frame.contentWindow?.stage ? ok() : Date.now() > end ? no(new Error('The copy did not open. Close the window and open it again.')) : setTimeout(look, 30));
      look();
    });
    stage = frame.contentWindow.stage;
    stage.held = (what, now) => now && V.state === 'open' && !V.held.includes(what) && void act('held', { what });
    stage.again = () => void refresh(true);
    take(V);
    void act('open');
    say.box.focus({ preventScroll: true });
  }
  let loading = null;
  /** The newest version into the frame, one at a time. */
  async function refresh(again = false) {
    if (loading) return void (loading = loading.then(() => refresh(again)));
    if (!stage || over || (!again && shown === V.version)) return;
    const n = V.version;
    const first = !shown;
    loading = (async () => {
      try {
        const marks = await stage.now(await under(V.url), `Review copy of ${V.name}`);
        shown = n;
        U.view.dataset.version = n;
        U.wait.hidden = true;
        if (!first && !again && marks) tell(`The copy shows it now. ${marks === 1 ? 'One place looks' : `${marks} places look`} different.`);
      } catch (e) {
        U.wait.hidden = false;
        U.wait.textContent = says(e);
      }
    })();
    await loading;
    loading = null;
    if (!over && shown !== V.version && shown) void refresh();
  }
  const tell = (t) => (U.live.textContent = t);

  // ---- a narrow window: the copy above, the rest below
  const size = new ResizeObserver(() => el.offsetWidth && root.classList.toggle('slim', el.offsetWidth < 760));
  size.observe(el);

  // ---- compare: hold it, or press it shortly to keep it
  let was = false;
  let downAt = 0;
  async function compare(on) {
    if (was === on || !stage) return;
    if (on) points?.end(); // the pins belong to the copy
    was = on;
    U.cmp.setAttribute('aria-pressed', String(on));
    U.badge.textContent = on ? 'As it was before' : 'Review copy';
    U.view.classList.toggle('before', on);
    try {
      await stage.before(on, on && !stage.hasBefore ? await under(V.before) : '', `${V.name} as it was before`);
      if (!was) await stage.before(false); // let go while it was loading
    } catch (e) {
      was = false;
      say.err(says(e));
    }
    tell(on ? 'You see the app as it was before the changes.' : 'You see the copy with the changes.');
  }

  // ---- a spot: the same pins and comment boxes as everywhere (../pointlayer.js); each comment goes to the AI as soon as it is written
  let points = null;
  function spot() {
    if (points) return void points.back();
    void compare(false);
    void act('wake');
    const w = { el: el.closest('.win'), body: el, panel: { point: () => ({ el: U.view.querySelector('.lr-stage') }) } };
    points = pointWindow(desk, {
      w, id, name: `the copy of ${V.name}`, only: true,
      visible: () => desk.front()?.id === id,
      onComment({ note, x, y, el: at, where }) {
        void call('say', { text: note, pin: { x, y, el: at, where } }).then(take, (e) => (say.err(says(e)), (say.box.value ||= note)));
        return true;
      },
      onEnd() {
        points = null;
        U.spot.setAttribute('aria-pressed', 'false');
      },
    });
    U.spot.setAttribute('aria-pressed', 'true');
  }
  const esc = (e) => {
    if (e.key !== 'Escape' || !points || e.defaultPrevented || desk.front()?.id !== id || document.querySelector('dialog[open], .os-menu')) return;
    const a = document.activeElement;
    if (a && a !== document.body && !points.el.contains(a)) return;
    e.preventDefault();
    points.back();
  };
  addEventListener('keydown', esc);

  // ---------------------------------------------------------------- drawing

  let U = {};
  function draw() {
    const cmp = button('Compare', null, { cls: 'btn sm lr-cmp', attrs: { 'aria-pressed': 'false', title: 'Hold to see the app as it was before; press shortly to keep it there' } });
    cmp.onpointerdown = (e) => {
      if (e.button) return;
      cmp.setPointerCapture(e.pointerId);
      downAt = was ? 0 : performance.now();
      void compare(!was);
    };
    cmp.onpointerup = cmp.onpointercancel = () => downAt && performance.now() - downAt > 350 && void compare(false);
    cmp.onkeydown = (e) => [' ', 'Enter'].includes(e.key) && (e.preventDefault(), e.repeat || void compare(!was));
    cmp.onkeyup = (e) => e.key === ' ' && e.preventDefault();
    cmp.oncontextmenu = (e) => e.preventDefault(); // a long press is the point here
    // A screen reader's press is a click without a pointer.
    cmp.onclick = (e) => e.detail === 0 && e.pointerType !== 'mouse' && e.isTrusted && !e.clientX && void compare(!was);
    const mk = (label, i, run, o = {}) => button(label, run, { cls: `btn sm ${o.cls ?? ''}`, icon: i, attrs: o.attrs });
    U = {
      badge: make('b', { className: 'lr-badge', textContent: 'Review copy' }),
      held: make('button', { type: 'button', className: 'lr-held', hidden: true, onclick: whyHeld }),
      cmp,
      spot: mk('Tap a spot', '', () => void spot(), { attrs: { 'aria-pressed': 'false' } }),
      freeze: mk('Freeze', '', () => void freeze(), { cls: 'go' }),
      more: button('', (e) => {
        const r = e.currentTarget.getBoundingClientRect();
        desk.menu(r.left, r.bottom + 6, [{ label: 'Choose another AI', icon: 'sparkles', off: busy(), run: other }, { label: 'Discard this copy', icon: 'trash-2', run: discard }]);
      }, { cls: 'ib', icon: 'ellipsis', attrs: { 'aria-label': 'More', 'aria-haspopup': 'menu' } }),
      view: make('div', { className: 'lr-view' }),
      wait: make('p', { className: 'lr-wait', textContent: 'The copy opens…' }),
      live: make('p', { className: 'lr-sr', attrs: { role: 'status' } }),
      list: make('ol', { className: 'lr-list', attrs: { 'aria-label': 'Changes' } }),
      said: make('p', { className: 'lr-said', hidden: true }),
      state: make('p', { className: 'lr-ai' }),
      fold: make('button', { type: 'button', className: 'lr-fold', attrs: { 'aria-expanded': 'false' }, onclick: () => fold() }),
    };
    U.view.append(U.wait);
    const box = make('textarea', { rows: 2, placeholder: 'Say or type what should be different', attrs: { 'aria-label': 'What should be different?', enterkeyhint: 'send' } });
    const err = make('p', { className: 'lr-err', attrs: { role: 'alert' } });
    const voice = make('input', { type: 'checkbox', checked: true });
    async function send(text = box.value) {
      if (text === box.value && mic?.on) {
        if (!(await mic.finish())) return; // the line under the box says what was not written down
        text = box.value;
      }
      if (!text.trim()) return box.focus();
      err.textContent = '';
      if (text === box.value) box.value = '';
      if (await act('say', { text })) return true;
      if (!box.value) box.value = text;
      return false;
    }
    let woke = 0;
    box.oninput = () => Date.now() - woke > 60_000 && ((woke = Date.now()), void act('wake'));
    box.onkeydown = (e) => e.key === 'Enter' && !e.shiftKey && !e.isComposing && (e.preventDefault(), void send());
    const go = button('Send', () => void send(), { cls: 'btn go sm' });
    // Long dictation, as in Add New App: it goes on until Stop, and the words come into the box.
    const speak = make('button', { type: 'button', className: 'na-btn na-speak' });
    const heard = make('div', { className: 'na-said', id: `lr-said-${V.id}` });
    box.setAttribute('aria-describedby', heard.id);
    let mic = null;
    void import('../newapp/speak.js').then((m) => (over ? null : (mic = m.speakInto(box, { button: speak, line: heard, name: 'Live review' }))), () => (speak.hidden = true));
    box.addEventListener('spoken', () => box.oninput());
    say0 = () => mic?.close();
    say = { box, err: (t) => (err.textContent = t), voice, send };
    root.replaceChildren(
      make('section', { className: 'lr-main', attrs: { 'aria-label': 'The copy' } }, make('div', { className: 'lr-bar' }, U.badge, U.held, make('span', { className: 'sp' }), U.spot, U.cmp, U.freeze, U.more), U.view),
      make('section', { className: 'lr-side', attrs: { 'aria-label': 'What you asked for' } }, U.fold, U.said, U.list,
        make('div', { className: 'lr-say na' }, U.state, err, box, heard, make('div', { className: 'lr-row' }, make('label', { className: 'lr-voice' }, voice, make('span', { textContent: 'What I say goes here' })), make('span', { className: 'sp' }), speak, go))),
      U.live);
  }
  let folded = true;
  function fold(on = !folded) {
    folded = on;
    root.classList.toggle('open', !on);
    U.fold.setAttribute('aria-expanded', String(!on));
  }
  const busy = () => V.freezing || V.changes.some((c) => c.state === 'waiting' || c.state === 'working');
  const drawn = new Map(); // change → what its row was drawn from
  function take(v) {
    if (over || !v || (V && v.id !== V.id)) return;
    const before = V;
    V = v;
    if (!U.list) return;
    if (V.state !== 'open') return;
    for (const c of V.changes) {
      const o = before?.changes.find((x) => x.id === c.id);
      if (o && o.state !== c.state && ['done', 'failed', 'asking', 'undone'].includes(c.state)) tell(`${STATES[c.state]}: ${c.state === 'asking' ? c.question : c.note || c.text}`);
    }
    const rows = V.changes.map(row);
    const same = rows.length === U.list.children.length && rows.every((r, i) => U.list.children[i] === r);
    if (!same) {
      const end = U.list.scrollHeight - U.list.scrollTop - U.list.clientHeight < 60 || rows.length > (before?.changes.length ?? 0);
      const at = document.activeElement?.closest?.('.lr-c')?.dataset.id;
      U.list.replaceChildren(...rows);
      if (at && !U.list.contains(document.activeElement)) (U.list.querySelector(`[data-id="${at}"] :is(input, button)`) ?? say.box).focus({ preventScroll: true });
      if (end) U.list.scrollTop = U.list.scrollHeight;
    }
    if (!rows.length) U.list.replaceChildren(make('li', { className: 'lr-none', textContent: 'Nothing yet. For example: “Make the title bigger”, or tap a spot and say what should change there. You need not wait for one change before the next.' }));
    U.held.hidden = !V.held.length;
    U.held.textContent = `Held back: ${V.held.slice(0, 2).join(', ')}${V.held.length > 2 ? ` and ${V.held.length - 2} more` : ''}`;
    U.said.hidden = !V.said;
    U.said.textContent = V.said;
    U.state.textContent = V.freezing ? 'Freeze is being prepared…' : { asleep: 'The AI sleeps and wakes when you say something.', starting: 'The AI is getting ready…', ready: 'The AI is ready.', busy: 'The AI is working.' }[V.worker];
    const n = V.changes.filter((c) => c.state === 'done').length;
    const last = V.changes.at(-1);
    U.fold.textContent = last ? `${STATES[last.state]}: ${last.text.slice(0, 60)}${V.changes.length > 1 ? ` · all ${V.changes.length}` : ''}` : 'No changes yet';
    U.freeze.disabled = busy() || !n || V.changes.some((c) => c.state === 'asking');
    if (V.changes.some((c) => (c.state === 'asking' || c.undo === 'ask') && !before?.changes.some((x) => x.id === c.id && x.state === c.state && x.undo === c.undo))) fold(false);
    void refresh();
  }
  function row(c) {
    const k = JSON.stringify([c, V.freezing]);
    const o = drawn.get(c.id);
    if (o?.k === k && o.el) return o.el;
    const li = make('li', { className: 'lr-c', attrs: { 'data-id': c.id, 'data-state': c.state } });
    li.append(make('span', { className: 'lr-sign', attrs: { 'aria-hidden': 'true' } }, sign(SIGNS[c.state])));
    const b = make('div', { className: 'lr-t' }, make('p', { className: 'lr-text', textContent: c.text }), make('p', { className: 'lr-note' }, make('b', { textContent: STATES[c.state] }), c.note && c.state !== 'undone' ? ` · ${c.note}` : ''));
    const small = (label, run, about) => button(label, run, { cls: 'btn sm', attrs: { 'aria-label': `${label}: ${about ?? c.text.slice(0, 60)}` } });
    if (c.state === 'asking') {
      const f = make('input', { type: 'text', autocomplete: 'off', attrs: { 'aria-label': `Your answer to: ${c.question}` } });
      const give = () => f.value.trim() && void act('answer', { id: c.id, text: f.value });
      f.onkeydown = (e) => e.key === 'Enter' && !e.isComposing && give();
      b.append(make('p', { className: 'lr-q', textContent: c.question }), make('div', { className: 'lr-row' }, f, small('Answer', give), small('Leave it', () => void act('drop', { id: c.id }))));
    } else if (c.undo === 'ask') {
      const others = V.changes.filter((x) => c.with.includes(x.id)).map((x) => `“${x.text.slice(0, 50)}”`);
      b.append(make('p', { className: 'lr-q', textContent: `${others.join(', ')} ${others.length === 1 ? 'builds' : 'build'} on this. Take ${others.length === 1 ? 'both' : 'them all'} back?` }), make('div', { className: 'lr-row' }, small('Take back', () => void act('undo', { id: c.id, yes: true })), small('Keep', () => void act('keep', { id: c.id }))));
    } else {
      const acts = [];
      if (c.undo === 'waiting') b.append(make('p', { className: 'lr-note', textContent: 'Taking it back…' }));
      else if (c.state === 'done' && c.changed) acts.push(small('Undo', () => void act('undo', { id: c.id })));
      else if (c.state === 'waiting') acts.push(small('Take out', () => void act('drop', { id: c.id })));
      else if (c.state === 'working') acts.push(small('Stop', () => void act('drop', { id: c.id })));
      else if (c.state === 'failed') acts.push(small('Try again', async () => (await act('say', { text: c.text, pin: c.pin })) && act('drop', { id: c.id })), small('Remove', () => void act('drop', { id: c.id })));
      if (acts.length) b.append(make('div', { className: 'lr-row' }, acts));
    }
    li.append(b);
    drawn.set(c.id, { k, el: li });
    return li;
  }
  const PATHS = { clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', loader: '<path d="M21 12a9 9 0 1 1-6.2-8.6"/>', help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.2a2.6 2.6 0 0 1 5 .9c0 1.7-2.5 2.2-2.5 3.7M12 17h.01"/>', check: '<path d="m5 13 4 4L19 7"/>', x: '<path d="M18 6 6 18M6 6l12 12"/>', 'rotate-ccw': '<path d="M3 12a9 9 0 1 0 9-9 9.7 9.7 0 0 0-6.7 2.7L3 8"/><path d="M3 3v5h5"/>' };
  function sign(name) {
    const s = ic('x');
    s.innerHTML = PATHS[name]; // our own shapes, never data
    return s;
  }

  // ---------------------------------------------------------------- questions

  function dialog(heading, parts, buttons) {
    const err = make('p', { className: 'lr-err', attrs: { role: 'alert' } });
    const acts = make('div', { className: 'lr-row' });
    const box = make('div', { className: 'lr-ask' }, parts, err, acts);
    const close = desk.dialog(box, { title: heading });
    for (const [label, run, cls] of buttons) {
      const b = make('button', { type: 'button', className: `btn ${cls ?? ''}`, textContent: label });
      b.onclick = async () => {
        if (!run) return close();
        err.textContent = '';
        for (const x of acts.children) x.disabled = true;
        const was = b.textContent;
        b.textContent = `${label}…`;
        try {
          await run();
          close();
        } catch (e) {
          err.textContent = says(e);
          b.textContent = was;
          for (const x of acts.children) x.disabled = false;
        }
      };
      acts.append(b);
    }
    acts.firstChild?.focus();
    return close;
  }
  const text = (t) => make('p', { textContent: t });
  function whyHeld() {
    dialog('Held back', [text(HELD), make('ul', {}, V.held.map((h) => make('li', { textContent: h })))], [['Close']]);
  }
  function discard() {
    dialog('Discard this copy?', [text('The copy and its changes are deleted. The real app is not touched.')], [['Discard', async () => (await call('discard'), done()), 'danger'], ['Keep it']]);
  }
  function other() {
    const which = make('div');
    const ai = aiLine(desk, which, null, `/api/os/live/engines?review=${V.id}`);
    dialog('Choose another AI', [make('div', { className: 'na' }, which)], [['Use this one', async () => take(await call('engine', ai.choice())), 'go'], ['Cancel']]);
  }
  async function freeze() {
    say.err('');
    U.freeze.disabled = true;
    tell('Freeze is being prepared: the new design is tried with a fresh copy of the real data.');
    let p;
    try {
      p = await call('freeze');
    } catch (e) {
      take(await desk.api(`/api/os/live/r/${V.id}`).catch(() => V));
      return say.err(says(e));
    }
    if (over) return;
    if (!p.ok) return void dialog('It can’t be frozen yet', [text('The new design was tried with a fresh copy of the real data and did not start. The real app was not touched.'), text(p.why ?? ''), text('Say what should be different, or undo the last change.')], [['Close']]);
    const m = p.meanwhile;
    const parts = [
      text(`The new design replaces the one in ${V.name}. The old version is backed up; you can go back to it.`),
      make('ul', { className: 'lr-changes' }, p.changes.map((c) => make('li', { textContent: c.text }))),
      text('What you entered in this copy was only a test and is thrown away. The entries in the real app stay.'),
      ...(p.page.length ? [make('p', { className: 'lr-warn', textContent: `The page reported a problem when it was tried: ${p.page.join(' ')}` })] : []),
      ...(p.data ? [make('p', { className: 'lr-warn', textContent: `The real data has to change its form: ${p.data} This worked on a fresh copy of it. The data is backed up first.` })] : []),
      ...(m ? [make('p', { className: 'lr-warn', textContent: `The real app was changed since this copy was made: ${m.files.join(', ')}${m.more ? ` and ${m.more} more` : ''}. ${m.fits ? 'Those changes can be brought into the new design.' : 'Those changes don’t fit together with the new design.'}` })] : []),
    ];
    const yes = (replace) => async () => {
      const name = V.name;
      await call('confirm', { token: p.token, replace });
      done();
      desk.toast(`${name} has the new design.`, { action: { label: 'Open', run: () => void desk.openApp(...(key.startsWith('tool-') ? ['tool', { tab: key.slice(5) }] : ['whiteboard', { tab: key.slice(7) }])) } });
    };
    dialog('Freeze this design?', parts, m ? [...(m.fits ? [['Bring them in', async () => (take(await call('bring')), void setTimeout(freeze)), 'go']] : []), ['Replace them', yes(true), 'danger'], ['Not yet']] : [['Freeze', yes(false), 'go'], ['Not yet']]);
  }
  /** The review is over: its window goes. */
  function done() {
    if (over) return; // told by the server already
    points?.end();
    over = true;
    void desk.liveReview.closed(key);
  }

  // ---------------------------------------------------------------- what is said to Kriya while this window is in front

  const toHere = (said) => {
    if (over || !V || V.state !== 'open' || desk.front()?.id !== id || talkNow()?.L.full || !say?.voice.checked) return false;
    if (!points?.say(said)) void say.send(said); // with a comment box open it is that comment
    return true;
  };
  desk.sayTo = toHere;

  function news(what, e) {
    if (what === 'livereview' && e.id === V?.id && !over) void desk.api(`/api/os/live/r/${V.id}`).then(take, (x) => x.status === 404 && done());
    else if (what === 'again' && V) void desk.api(`/api/os/live/r/${V.id}`).then((v) => (take(v), act('open')), (x) => x.status === 404 && done());
    else if (what === 'app.data' && V && e.tool === V.url.split('/')[2]) stage?.again?.();
  }
  const ready = (async () => {
    live = await watch(news).catch(() => null);
    const o = await desk.api(`/api/os/live/offer?app=${encodeURIComponent(key)}`);
    if (o.review) await open(await desk.api(`/api/os/live/r/${o.review.id}`));
    else if (o.ok) begin(o);
    else root.replaceChildren(make('div', { className: 'lr-start' }, make('h2', { textContent: 'No Live review here' }), text(o.why)));
  })().catch((e) => root.replaceChildren(make('div', { className: 'lr-start' }, text(says(e)))));

  return {
    ready,
    shown(on) {
      root.hidden = !on;
      if (on) desk.sayTo = toHere;
    },
    go() {},
    /** The title bar's Review button in this window: tapping, once there is a copy. */
    tap: () => (stage && !over ? (spot(), true) : true),
    title: () => '',
    focus: () => (say ? say.box.focus({ preventScroll: true }) : root.querySelector('kriya-start')?.focus()),
    close() {
      if (V && !over) void call('rest').catch(() => {}); // kept, to continue later
      removeEventListener('keydown', esc);
      points?.end();
      over = true;
      say0?.();
      if (desk.sayTo === toHere) desk.sayTo = null;
      stage?.close();
      live?.stop();
      size.disconnect();
    },
  };
}
