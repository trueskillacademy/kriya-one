// <kriya-start> · the one start screen: which AI, which model, how much effort, Start. Once chosen, the next opening counts
// down and connects by itself, until the user touches anything. Companion, the Meeting Coach and every SDK app use it.
// One file, nothing to import, its own styles (it takes Kriya's colours where the page has them).
//
//   <kriya-start app-name="Live Captions" seconds="3"></kriya-start>
//   el.source = {
//     engines(): Promise<{ engines: [{ id, label, ready, why?, models: [{ id, label }], efforts: [] }], last: { engine, model, effort, auto } | null }>, // an empty list: asked again by itself for a while
//     save(choice, { starting }): Promise<void>, // kept for the next opening; choice = { engine, model, effort, auto }; starting: start(choice) follows
//     start(choice): Promise<void>,     // connected when it resolves; an Error's message is shown
//   }
// Attributes: app-name, seconds (3), start-label ("Start"), soon-line ("Starting in": what happens by itself; the number
// follows), wait (no countdown: the source may set it while engines() runs), choose (only the choice, inside a form that has a
// button of its own: no countdown, no Start, no "by itself"; the form reads `choice`). Events: kriya-started { choice }, kriya-cancelled (the countdown
// was ended), kriya-changed { choice } (something else was picked). Methods: open({ wait }) shows it again (wait: without a
// countdown), hold() ends the countdown, pick(engine) chooses an engine. Property: choice.
// last.auto: true counts down; false waits; missing: chosen already, never started from here, so it waits.

export const COUNT_S = 3;
// Kriya that has only just started names no engine yet: asked again this often, for this long, before "none" is said.
const ASK_MS = 1000;
const ASK_FOR_MS = 20_000;

/** The wanted effort if there is one like it, else medium, else the first; '' where there are none. */
export function effortFor(model, want) {
  const list = model?.efforts ?? [];
  return list.includes(want) ? want : list.includes('medium') ? 'medium' : list[0] ?? '';
}

/** The countdown: tick(left) once a second, go() at 0. stop() before that and it never starts by itself. */
export function countdown({ seconds = COUNT_S, tick, go, every = (f) => setInterval(f, 1000), clear = clearInterval }) {
  let left = seconds;
  let on = true;
  const stop = () => {
    if (on) clear(t);
    on = false;
  };
  const t = every(() => {
    if (!on) return;
    left -= 1;
    if (left > 0) return tick(left);
    stop();
    go();
  });
  tick(left);
  return { stop, running: () => on };
}

/**
 * What it begins with: { mode, engine, model, effort, auto, why }.
 *   soon   the last choice is there: counts down        first  never started: waits
 *   hold   chosen, and it waits                         gone   the last choice can't be used: another is chosen, and it waits
 *   none   no engine is ready
 */
export function beginWith(d) {
  const engines = d?.engines ?? [];
  const last = d?.last ?? null;
  const auto = last?.auto !== false;
  const ready = engines.filter((e) => e.ready === true);
  if (!ready.length) return { mode: 'none', engine: '', model: '', effort: '', auto, why: '' };
  const mine = last && engines.find((e) => e.id === last.engine);
  const e = mine?.ready === true ? mine : ready[0];
  const model = last && e === mine ? e.models?.find((m) => m.id === last.model) : null;
  const pick = { engine: e.id, model: (model ?? e.models?.[0])?.id ?? '', effort: effortFor(e, last ? last.effort : 'medium'), auto };
  if (!last) return { mode: 'first', ...pick, why: '' };
  if (e === mine && (model || !e.models?.length)) return { mode: last.auto === true ? 'soon' : 'hold', ...pick, why: '' };
  const why = !mine ? `${last.label || last.engine} is not here any more.` : mine !== e ? `${mine.label}: ${mine.why || 'not ready'}` : 'The model you used last is not offered any more.';
  return { mode: 'gone', ...pick, why: last.why || why };
}

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
// Read with the getter of now: a page's script can't make its own click look like the user's later on.
const trustedGet = globalThis.Event && (Object.getOwnPropertyDescriptor(new Event('x'), 'isTrusted') ?? Object.getOwnPropertyDescriptor(Event.prototype, 'isTrusted'))?.get;
const byUser = (e) => !!trustedGet && Reflect.apply(trustedGet, e, []);

/** make('button', { id, text, on: { click } , …attributes }, …children) */
function make(tag, o = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(o)) {
    if (k === 'text') el.textContent = v;
    else if (k === 'on') for (const [n, f] of Object.entries(v)) el.addEventListener(n, f);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  el.append(...children);
  return el;
}
const put = (el, t) => el.textContent !== t && (el.textContent = t);

const CSS = `
:host { display: block; min-width: 0; color: var(--text); font: 14px/1.5 var(--ts-font-sans, system-ui, sans-serif);
  --text: var(--ts-text, #0B1433); --surface: var(--ts-surface, #FFFFFF); --raised: var(--ts-surface-raised, #FFFFFF); --sunken: var(--ts-surface-sunken, #EEF1F8);
  --line: var(--ts-border, #D5DBEA); --strong: var(--ts-border-strong, #868DA3); --go: var(--ts-primary, #112672); --go-hover: var(--ts-primary-hover, #152F8E); --on-go: var(--ts-text-on-brand, #FFFFFF); --ring: var(--ts-focus, #4868DA); }
/* A page without Kriya's colours: light or dark as the page itself is (its color-scheme). */
@supports (color: light-dark(#000, #fff)) {
  :host { --text: var(--ts-text, light-dark(#0B1433, #EDEFF4)); --surface: var(--ts-surface, light-dark(#FFFFFF, #111318)); --raised: var(--ts-surface-raised, light-dark(#FFFFFF, #191C23)); --sunken: var(--ts-surface-sunken, light-dark(#EEF1F8, #040506));
    --line: var(--ts-border, light-dark(#D5DBEA, #2A2E38)); --strong: var(--ts-border-strong, light-dark(#868DA3, #6B7282)); --go: var(--ts-primary, light-dark(#112672, #4868DA)); --go-hover: var(--ts-primary-hover, light-dark(#152F8E, #3B5BCC)); --ring: var(--ts-focus, light-dark(#4868DA, #F5A524)); }
}
:host([hidden]), [hidden] { display: none !important; }
* { box-sizing: border-box; }
p, ul { margin: 0; padding: 0; list-style: none; }
button { font: inherit; color: inherit; cursor: pointer; }
:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }
.box { display: grid; gap: 10px; padding: 10px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); }
:host([bare]) .box { padding: 0; border: 0; }
.picks { display: grid; grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr); gap: 10px; }
.wide, .list { grid-column: 1 / -1; }
.pick { display: grid; gap: 4px; font-size: 13px; }
.pick button { display: flex; align-items: center; justify-content: space-between; gap: 6px; width: 100%; min-height: var(--kriya-pick, 36px); padding: 0 8px; border: 1px solid var(--strong); border-radius: 6px; background: var(--surface); font-size: 14px; text-align: left; }
.pick button span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pick button::after { content: ''; flex: none; width: 7px; height: 7px; margin: -3px 3px 0; border: solid currentColor; border-width: 0 2px 2px 0; rotate: 45deg; }
.pick button[aria-expanded="true"]::after { margin-top: 3px; rotate: 225deg; }
.list { max-height: 232px; overflow-y: auto; padding: 4px; border: 1px solid var(--strong); border-radius: 6px; background: var(--raised); }
.list li { padding: 5px 8px; border-radius: 4px; cursor: pointer; overflow-wrap: anywhere; }
.list li[aria-selected="true"] { font-weight: 600; }
.list li:is(.at, :hover) { background: var(--go); color: var(--on-go); }
.list li small { display: block; font-size: 13px; font-weight: 400; }
/* Not ready: greyed by its look and shape, while its words stay readable. */
.list li[aria-disabled="true"] { cursor: not-allowed; font-style: italic; }
.list li[aria-disabled="true"]:is(.at, :hover) { background: var(--sunken); color: var(--text); outline: 1px dashed var(--strong); outline-offset: -1px; }
.list li[aria-disabled="true"] span { opacity: .7; }
#s-line { font-size: 15px; font-weight: 600; font-variant-numeric: tabular-nums; }
#s-why { padding-left: 10px; border-left: 3px solid var(--ts-amber-600, #C27803); overflow-wrap: anywhere; }
#s-none { display: grid; gap: 4px; font-size: 13px; overflow-wrap: anywhere; }
.auto { display: flex; align-items: center; gap: 8px; min-height: 28px; font-size: 13px; cursor: pointer; }
.auto input { width: 16px; height: 16px; margin: 0; flex: none; accent-color: var(--go); }
.acts { display: flex; flex-wrap: wrap; gap: 8px; }
.acts button { min-height: 36px; padding: 0 14px; border: 1px solid var(--strong); border-radius: 999px; background: var(--surface); font-size: 13px; font-weight: 600; white-space: nowrap; }
.acts button:hover { background: var(--sunken); }
.acts .go { border-color: transparent; background: var(--go); color: var(--on-go); }
.acts .go:hover { background: var(--go-hover); }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
@media (forced-colors: active) { .list li.at { outline: 2px solid Highlight; } }
`;

const ENDS = ['pointerup', 'pointercancel', 'keyup', 'blur'];
const PICKS = ['engine', 'model', 'effort'];

export class KriyaStart extends (globalThis.HTMLElement ?? class {}) {
  #src = null;
  #data = null; // what engines() gave
  #at = { mode: 'none', engine: '', model: '', effort: '', auto: true, why: '' };
  #step = 'idle'; // idle | loading | ready | starting | failed | done
  #why = '';
  #left = 0;
  #count = null;
  #open = null; // the list that is open: { name, at }
  #turn = 0; // grows with every open(): an answer to an older one is dropped
  #changedAt = 0;
  #early = false; // a key or a click came while the engines were looked up
  #was = false; // it was shown before, and taken out of the page
  #said = '';
  #ui = null;
  #stopper = (e) => this.#touched(e);

  get source() {
    return this.#src;
  }
  set source(s) {
    this.#src = s;
    if (this.isConnected && s) void this.open();
  }
  /** What Start would use now. */
  get choice() {
    const { engine, model, effort, auto } = this.#at;
    return { engine, model, effort, auto };
  }

  connectedCallback() {
    this.#build();
    // Moved in the page: it never starts by itself again.
    if (this.#src && (this.#step === 'idle' || this.#step === 'loading')) void this.open({ wait: this.#was });
  }
  disconnectedCallback() {
    this.#endCount();
    this.#turn++;
    this.#was ||= this.#step === 'ready';
    if (this.#step !== 'done') this.#step = 'idle';
  }

  /** Shows it, with the engines as they are now. wait: no countdown. */
  async open({ wait = false, why = '' } = {}) {
    this.#build();
    this.#endCount();
    const turn = ++this.#turn;
    const want = why ? this.choice : null; // a start that failed: the choice stays
    this.#step = 'loading';
    this.#early = false;
    if (!wait && !this.hasAttribute('choose')) for (const n of ['pointerdown', 'keydown']) window.addEventListener(n, this.#stopper, true);
    this.#why = '';
    this.#open = null;
    this.hidden = false;
    this.#paint();
    let d;
    for (const end = Date.now() + ASK_FOR_MS; ; ) {
      try {
        d = await this.#src.engines();
      } catch (e) {
        if (turn !== this.#turn) return;
        this.#endCount();
        this.#step = 'failed';
        this.#why = e?.message || 'Kriya didn’t answer.';
        return this.#paint();
      }
      if (turn !== this.#turn) return;
      if (d?.engines?.length || Date.now() >= end) break;
      await new Promise((r) => setTimeout(r, ASK_MS));
      if (turn !== this.#turn) return;
    }
    this.#data = { engines: Array.isArray(d?.engines) ? d.engines : [], last: d?.last ?? null };
    this.#at = beginWith(want ? { engines: this.#data.engines, last: { ...want, auto: undefined } } : this.#data);
    if (want && this.#at.mode !== 'none') Object.assign(this.#at, { mode: 'hold', auto: want.auto, why });
    this.#endCount();
    if ((wait || this.#early || this.hasAttribute('wait') || this.hasAttribute('choose')) && this.#at.mode === 'soon') this.#at.mode = 'hold';
    this.#step = 'ready';
    if (this.#at.mode === 'soon') this.#startCount();
    this.#paint();
    if (want?.engine !== this.#at.engine) this.#tell('kriya-changed', { choice: this.choice });
  }

  /** The countdown ends for good: from now on it waits for Start. */
  hold() {
    if (this.#step !== 'ready' || this.#at.mode !== 'soon') return;
    this.#endCount();
    this.#at.mode = 'hold';
    this.#paint();
    this.#tell('kriya-cancelled');
  }

  /** Chooses an engine that is ready, with its first model. */
  pick(engine) {
    if (this.#step !== 'ready' || !this.#ready(engine)) return false;
    this.hold();
    this.#set('engine', engine);
    this.#paint();
    return true;
  }

  focus(o) {
    const u = this.#ui;
    [...(u?.acts.children ?? []), u?.engine?.button].find((b) => b?.getClientRects().length)?.focus(o);
  }

  // ---------------------------------------------------------------- what is chosen

  #engine = (id = this.#at.engine) => this.#data?.engines.find((e) => e.id === id);
  #ready = (id) => this.#engine(id)?.ready === true;
  #items(name) {
    if (name === 'engine') return (this.#data?.engines ?? []).map((e) => ({ id: e.id, label: e.label, off: e.ready !== true, why: e.ready === true ? '' : e.why || 'Not ready' }));
    if (name === 'model') return (this.#engine()?.models ?? []).map((m) => ({ id: m.id, label: m.label }));
    return (this.#engine()?.efforts ?? []).map((e) => ({ id: e, label: cap(String(e)) }));
  }
  #label = (name) => this.#items(name).find((x) => x.id === this.#at[name])?.label ?? '';
  #set(name, id) {
    const at = this.#at;
    if (at[name] === id) return;
    at[name] = id;
    if (name === 'engine') {
      at.model = this.#engine().models?.[0]?.id ?? '';
      at.effort = effortFor(this.#engine(), at.effort);
    }
    this.#tell('kriya-changed', { choice: this.choice });
  }

  // ---------------------------------------------------------------- the countdown

  #startCount() {
    const s = Number(this.getAttribute('seconds'));
    for (const n of ['pointerdown', 'keydown']) window.addEventListener(n, this.#stopper, true);
    this.#count = countdown({ seconds: this.hasAttribute('seconds') && s >= 1 ? Math.round(s) : COUNT_S, tick: (n) => ((this.#left = n), this.#ui && this.#paint()), go: () => void this.#go() });
  }
  #endCount() {
    this.#count?.stop();
    this.#count = null;
    for (const n of ['pointerdown', 'keydown']) window.removeEventListener(n, this.#stopper, true);
  }
  /** Any key or click ends it, but for the one that presses Start now. */
  #touched(e) {
    if (this.#step === 'loading') return void (this.#early = true); // already at work here: it doesn't start counting
    const on = e.composedPath().find((x) => x?.dataset?.do && x.getRootNode() === this.#ui?.root)?.dataset.do;
    const press = e.type === 'pointerdown' ? e.button === 0 : e.key === 'Enter' || e.key === ' ';
    if (!on || !press) return this.hold();
    if (on === 'start') return;
    // Change: no more counting from here, but its button stays until the press is over. Drawn anew at once, the same Enter
    // would land on Start.
    this.#endCount();
    const over = () => {
      for (const n of ENDS) window.removeEventListener(n, over, true);
      setTimeout(() => this.#change());
    };
    for (const n of ENDS) window.addEventListener(n, over, true);
  }
  #change() {
    if (this.#step !== 'ready' || this.#at.mode !== 'soon') return;
    this.#endCount();
    this.#at.mode = 'hold';
    this.#paint();
    this.#ui.engine.button.focus();
    this.#tell('kriya-cancelled');
  }

  async #go() {
    if (this.#step !== 'ready' || !this.#ready(this.#at.engine)) return;
    this.#endCount();
    const turn = this.#turn;
    const { choice } = this;
    this.#step = 'starting';
    this.#open = null;
    this.#paint();
    await Promise.resolve(this.#src.save(choice, { starting: true })).catch((e) => console.warn('kriya-start: the choice was not saved:', e?.message));
    try {
      if (turn !== this.#turn) return;
      await this.#src.start(choice);
    } catch (e) {
      if (turn === this.#turn) await this.open({ wait: true, why: e?.message || 'It did not start.' });
      return;
    }
    if (turn !== this.#turn) return;
    this.#step = 'done';
    this.hidden = true;
    this.#paint();
    this.#tell('kriya-started', { choice });
  }

  #tell(name, detail = {}) {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  // ---------------------------------------------------------------- drawing

  #build() {
    if (this.#ui) return;
    const root = this.attachShadow({ mode: 'open' });
    const picks = make('div', { class: 'picks' });
    const u = (this.#ui = { root, picks, line: make('p', { id: 's-line' }), why: make('p', { id: 's-why' }), none: make('ul', { id: 's-none' }), acts: make('div', { class: 'acts' }), say: make('div', { class: 'sr', role: 'status' }) });
    for (const name of PICKS) {
      const button = make('button', { type: 'button', id: `b-${name}`, role: 'combobox', 'aria-haspopup': 'listbox', 'aria-labelledby': `l-${name}`, 'aria-expanded': 'false', on: {
        click: () => this.#show(name, this.#open?.name !== name),
        keydown: (e) => this.#key(e, name),
        blur: () => this.#open?.name === name && document.hasFocus() && setTimeout(() => this.#open?.name === name && root.activeElement !== button && this.#show(name, false)),
      } }, make('span'));
      u[name] = { button, box: make('div', { class: `pick${name === 'engine' ? ' wide' : ''}`, id: `pick-${name}` }, make('span', { id: `l-${name}`, text: { engine: 'AI', model: 'Model', effort: 'Effort' }[name] }), button) };
      picks.append(u[name].box);
    }
    u.auto = make('input', { type: 'checkbox', id: 'c-auto', on: { change: () => this.#setAuto(u.auto.checked) } });
    u.autoRow = make('label', { class: 'auto' }, u.auto, make('span', { text: 'Start by itself next time' }));
    root.append(make('style', { text: CSS }), make('div', { class: 'box', role: 'group' }, u.why, picks, u.line, u.none, u.autoRow, u.acts), u.say);
    this.#paint();
  }

  /** Kept at once, for the choice that was saved: a choice that was never started is not saved by this. */
  #setAuto(on) {
    this.hold();
    this.#at.auto = on;
    const l = this.#data?.last;
    if (l && l.auto !== undefined && this.#ready(l.engine)) Promise.resolve(this.#src.save({ engine: l.engine, model: l.model, effort: l.effort, auto: on }, { starting: false })).catch((e) => console.warn('kriya-start: not saved:', e?.message));
    this.#paint();
  }

  #show(name, on = true) {
    this.hold();
    const list = this.#items(name);
    this.#open = on && list.length ? { name, at: Math.max(0, list.findIndex((x) => x.id === this.#at[name])) } : null;
    this.#paint();
  }
  #choose(i) {
    const { name } = this.#open;
    const x = this.#items(name)[i];
    if (!x || x.off) return;
    this.#at.why = '';
    this.#set(name, x.id);
    this.#show(name, false);
  }
  #key(e, name) {
    const n = this.#items(name).length;
    if (e.key === 'Tab' || !n) return;
    if (this.#open?.name !== name) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') e.preventDefault(), this.#show(name);
      return;
    }
    const { at } = this.#open;
    const to = { ArrowDown: Math.min(n - 1, at + 1), ArrowUp: Math.max(0, at - 1), Home: 0, End: n - 1 }[e.key];
    if (to !== undefined) this.#open.at = to;
    else if (e.key === 'Enter' || e.key === ' ') return e.preventDefault(), this.#choose(at);
    else if (e.key === 'Escape') return e.preventDefault(), e.stopPropagation(), this.#show(name, false);
    else return;
    e.preventDefault();
    this.#paint();
  }

  #drawList() {
    const u = this.#ui;
    u.list?.remove();
    u.list = null;
    for (const name of PICKS) {
      const b = u[name].button;
      const on = this.#open?.name === name;
      b.setAttribute('aria-expanded', String(on));
      for (const a of ['aria-controls', 'aria-activedescendant']) b.removeAttribute(a);
      if (!on) continue;
      u.list = make('ul', { id: 'list', class: 'list', role: 'listbox', 'aria-labelledby': `l-${name}`, on: { pointerdown: (e) => e.preventDefault() } }); // the focus stays on the button
      this.#items(name).forEach((x, i) => {
        const o = make('li', { id: `o-${i}`, role: 'option', 'aria-selected': String(x.id === this.#at[name]), 'aria-disabled': x.off ? 'true' : null, class: i === this.#open.at ? 'at' : null, on: { click: () => this.#choose(i) } }, make('span', { text: x.label }));
        if (x.why) o.append(' ', make('small', { text: x.why }));
        u.list.append(o);
      });
      b.setAttribute('aria-controls', 'list');
      b.setAttribute('aria-activedescendant', `o-${this.#open.at}`);
      (name === 'engine' ? u.engine.box : u.effort.box).after(u.list);
      u.list.querySelector('.at')?.scrollIntoView({ block: 'nearest' });
    }
  }

  #actions() {
    const again = [['reload', this.#step === 'failed' ? 'Try again' : 'Look again', 'go']];
    if (this.#step === 'failed') return again;
    if (this.#step !== 'ready') return [];
    if (this.#at.mode === 'none') return again;
    if (this.hasAttribute('choose')) return [];
    const start = this.getAttribute('start-label') || 'Start';
    return this.#at.mode === 'soon' ? [['start', this.hasAttribute('start-label') ? start : 'Start now', 'go'], ['wait', 'Change', '']] : [['start', start, 'go']];
  }
  #press(id, e) {
    // A button that has only just come under the pointer was not what the user meant to press.
    if (!byUser(e) || (e.detail > 0 && performance.now() - this.#changedAt < 400)) return;
    if (id === 'start') void this.#go();
    else if (id === 'reload') void this.open();
    else this.#change(); // also a screen reader's click, which comes without a key or a pointer
  }

  #paint() {
    const u = this.#ui;
    if (!u) return;
    const { mode } = this.#at;
    const ready = this.#step === 'ready';
    const app = this.getAttribute('app-name') || '';
    const pickable = ready && mode !== 'none';
    const only = this.hasAttribute('choose');
    u.root.querySelector('.box').setAttribute('aria-label', only ? 'Which AI' : app ? `Start ${app}` : 'Start');
    const line = this.#step === 'loading' ? 'Looking for the AI models…' : this.#step === 'starting' ? 'Starting…' : this.#step === 'failed' ? (only ? 'The AI models can’t be shown' : `${app || 'It'} can’t start`) : !ready ? ''
      : mode === 'none' ? 'No AI model is ready.' : only ? '' : mode === 'soon' ? `${this.getAttribute('soon-line') || 'Starting in'} ${this.#left}` : mode === 'gone' ? 'Choose another one to go on.' : mode === 'first' && app ? `Choose the AI for ${app}.` : 'Ready when you are.';
    put(u.line, line);
    u.line.hidden = !line;
    const why = this.#step === 'failed' ? this.#why : ready ? this.#at.why : '';
    put(u.why, why);
    u.why.hidden = !why;
    u.picks.hidden = !pickable;
    for (const name of PICKS) {
      put(u[name].button.firstChild, this.#label(name));
      u[name].box.hidden = !this.#items(name).length;
    }
    const off = ready && mode === 'none' ? this.#items('engine').map((x) => `${x.label}: ${x.why}`) : [];
    u.none.replaceChildren(...(ready && mode === 'none' ? [...off, 'Set one up in Kriya’s settings, under AI engines.'] : []).map((t) => make('li', { text: t })));
    u.none.hidden = !u.none.childElementCount;
    u.autoRow.hidden = !pickable || only;
    u.auto.checked = this.#at.auto;
    this.#drawList();
    const acts = this.#actions();
    const key = JSON.stringify(acts);
    if (key !== u.acts.dataset.key) {
      const had = u.acts.contains(u.root.activeElement);
      u.acts.dataset.key = key;
      u.acts.replaceChildren(...acts.map(([id, label, look]) => make('button', { type: 'button', 'data-do': id, 'data-act': id, class: look, text: label, on: { click: (e) => this.#press(id, e) } })));
      u.acts.hidden = !acts.length;
      this.#changedAt = performance.now();
      if (had) this.focus();
    }
    // A screen reader: one line per change, the countdown once.
    const chosen = [this.#label('engine'), this.#label('model'), this.#at.effort && `effort ${cap(this.#at.effort)}`].filter(Boolean).join(', ');
    const said = only && ready && mode !== 'none' ? why : [why, mode === 'soon' && ready ? `${this.getAttribute('soon-line') || 'Starting by itself in'} ${this.#left} seconds. ${chosen}. Any key stops it.` : line].filter(Boolean).join(' ');
    const k = mode === 'soon' && ready ? 'soon' : said;
    if (k !== this.#said) (this.#said = k), put(u.say, said);
  }
}

if (globalThis.customElements && !customElements.get('kriya-start')) customElements.define('kriya-start', KriyaStart);
