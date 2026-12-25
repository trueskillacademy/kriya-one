// The agent-desktop driver (Beta): one computer's own apps through their accessibility tree, on macOS, Windows and Linux.
// It runs in Kriya's SERVER (server/desktopdriver.ts), never in the tool's process: the flag, the approvals, the stop
// and every refusal hold where the agent can't reach them. `exec` starts the program: here, or on a machine joined
// with Kriya Host.
//
//   observe → numbered elements ([n] stays the same element's number, or is never used again)
//   act by [n] → read back → what changed, and whether the change was seen
//
// agent-desktop itself would type into a password field and answer a dialog when asked to: the checks here come first.
// Every action is tied to the last observation; an element that is gone means "read again", never a guess or a repeat.
// What is typed goes through stdin (never the command line) and is not logged.
import path from 'node:path';
import { FileError, Shown, documentAt, namesFile, opener, unsaved } from './ad-files.mjs';
import { commandKind } from './guard.mjs';
import { blockedKeys, clickKind, dropButton, dropsWork, focusOf, grantsAccess, isBrowser, isCanvas, isField, isFiles, isOwnWindow, isSecret, isSheet, isSystemPrompt, keyKind, parseKeys, secretFocus, typeKinds } from './ad-guard.mjs';

export class AdError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    Object.assign(this, extra);
  }
}

const MAX_NODES = 600;
const OVERLAYS = ['alert', 'sheet', 'menu', 'popover']; // what covers the window, the most pressing first
const GONE = new Set(['STALE_REF', 'AMBIGUOUS_TARGET', 'SNAPSHOT_NOT_FOUND', 'ELEMENT_NOT_FOUND', 'WINDOW_NOT_FOUND', 'APP_NOT_FOUND']);
const REFUSED = new Set(['POLICY_DENIED', 'ACTION_NOT_SUPPORTED', 'ACTION_FAILED', 'PLATFORM_NOT_SUPPORTED']);
const LIST_MAX = 50; // steps in one call
const LIST_MS = 45_000; // no step starts after that: the call itself may take two minutes
const KEYS_MAX = 500;
const KEYS_MS = 75_000; // no more keys after that, for the same reason
// Keys sent before the window is looked at again: a word with the Tab after it, a space with the word after it, or an Enter.
const PIECE = /\n| ?[^ \t\n]{0,40}\t{0,20}/g;
const CONTROL = ['user_control', 'disabled'];
const line = (s, n = 200) => {
  const t = String(s ?? '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const quote = (s, n = 60) => `“${line(s, n)}”`;
// Windows starts apps by their program's name, not the name people say.
const WIN_APPS = { 'file explorer': 'explorer', files: 'explorer', calculator: 'calc', paint: 'mspaint', word: 'winword', excel: 'excel', powerpoint: 'powerpnt', outlook: 'outlook', edge: 'msedge', 'microsoft edge': 'msedge', 'google chrome': 'chrome', wordpad: 'write' };

/** agent-desktop's tree as flat rows. In a browser the page itself is left out: that is Kriya's browser tool's job. */
export function flatten(tree, { browser = false } = {}) {
  const nodes = [];
  let page = false;
  let pageFocused = false;
  let truncated = false;
  const hasFocus = (n) => (n.states ?? []).includes('focused') || (n.children ?? []).some(hasFocus);
  const inner = (n, out = []) => {
    for (const c of n.children ?? []) {
      if (c.ref_id && (c.available_actions ?? []).includes('Click')) continue;
      if (isSecret({ role: String(c.role ?? '').toLowerCase(), name: c.name, description: c.description, states: c.states })) continue; // never its text
      if (c.name || (c.role === 'statictext' && c.value)) out.push(line(c.name || c.value, 80));
      inner(c, out);
    }
    return out;
  };
  const walk = (n, group) => {
    if (nodes.length >= MAX_NODES) return void (truncated = true);
    const role = String(n.role ?? '').toLowerCase();
    if (browser && /^(webarea|document|document web)$/.test(role)) {
      page = true;
      pageFocused ||= hasFocus(n);
      return;
    }
    if (n.subtree_truncated) truncated = true;
    const actions = n.available_actions ?? [];
    const target = !!n.ref_id;
    let name = line(n.name ?? '');
    // Some apps give a text (what a cell shows) as a value only.
    if (!target && !name && role === 'statictext' && n.value != null) name = line(n.value);
    const secret = isSecret({ role, name, description: n.description, states: n.states });
    const own = target && !secret && !name && !/^(scrollarea|list|listbox|table|tree|grid|group|outline)$/.test(role);
    if (own) name = line(n.description ?? '') || line([...new Set(inner(n))].join(' '), 80);
    const node = { role, name, description: line(n.description ?? ''), states: [...(n.states ?? [])], actions, ref: n.ref_id ?? null, bounds: n.bounds ?? null, group, value: null };
    if (secret || isSecret(node)) node.states = [...new Set([...node.states, 'secure'])];
    else if (n.value != null && String(n.value) !== '' && !(role === 'statictext' && line(n.value) === name)) node.value = String(n.value).slice(0, 4000);
    // The text inside a button that only repeats its name is not a row of its own.
    const echo = !target && role === 'statictext' && name === group;
    if ((target || name) && !echo) nodes.push(node);
    if (secret) return; // nothing inside a password field is looked at
    const under = name || group;
    // An unnamed control took its name from the text inside it: that text is not a row of its own.
    if (own && name && !(n.children ?? []).some((c) => c.ref_id)) return;
    for (const c of n.children ?? []) walk(c, under);
  };
  if (tree) walk(tree, '');
  return { nodes, page, pageFocused, truncated };
}

const shown = (n) => JSON.stringify([n.role, n.name, n.value, [...n.states].sort()]);

/** What differs between two observations of one window; null when they are not of the same one. */
export function diff(a, b) {
  if (!a?.window || !b?.window || a.window.id !== b.window.id || a.window.instance !== b.window.instance || a.surface !== b.surface) return null;
  const was = new Map(a.nodes.filter((n) => n.n).map((n) => [n.n, shown(n)]));
  const text = new Set(a.nodes.filter((n) => !n.n).map((n) => n.name));
  const now = new Set(b.nodes.map((n) => n.n));
  return { nodes: b.nodes.filter((n) => (n.n ? was.get(n.n) !== shown(n) : !text.has(n.name))), added: new Set(b.nodes.filter((n) => n.n && !was.has(n.n)).map((n) => n.n)), gone: [...was.keys()].filter((n) => !now.has(n)) };
}

/** [["n", 1], …] → the text of its keys: Tab between the cells, Enter after each row. */
function tableText(rows) {
  const ok = Array.isArray(rows) && rows.length && rows.every((r) => Array.isArray(r) && r.length && r.every((c) => ['string', 'number'].includes(typeof c) && !/[\t\r\n]/.test(String(c))));
  if (!ok) throw new AdError('bad_args', 'table: rows of texts or numbers, without tabs or line breaks in them');
  return rows.map((r) => `${r.join('\t')}\n`).join('');
}

export class AdDriver {
  /**
   * exec(argv, {stdin, timeoutMs, signal}) → the program's JSON answer. locked() → true | false | null (unknown).
   * start({cmd, args, verbatim}, signal) → did the program that opens a file end well (desktop_open({file})).
   * enabled() → "" or why not. carryOn(at) → has the user written since `at`? names: Kriya's own window names.
   */
  constructor({ exec, locked, enabled = () => '', carryOn = () => false, start = null, platform = process.platform, names = ['kriya'], now = Date.now, settleMs = 250, launchMs = 10_000, lookMs = 150, sameMs = 2500, fileMs = 25_000, onDrive = () => {} }) {
    Object.assign(this, { exec, locked, enabled, carryOn, start, platform, names, now, settleMs, launchMs, lookMs, sameMs, fileMs, onDrive });
    this.obs = null; // the last observation: what an action is checked against
    this.seen = null; // the last one the agent was shown: what "changed" is measured from
    this.next = 1; // a number is never given to a second element
    this.files = new Shown(); // the documents opened here, and what they were like
    this.stoppedAt = 0;
    this.running = new Set(); // what Stop ends
    this.lockOk = 0; // when the screen was last seen unlocked
    this.listed = 0; // its steps that are done
    this.list = false; // in a list of steps: one look for the agent, at the end
    this.big = null; // a window too large to read whole
    this.queue = Promise.resolve();
  }

  // ---------------------------------------------------------------- the stop, and the checks before every single call

  /** Control goes back to the user now: the running call is killed, and nothing runs until they write again. */
  stop() {
    const was = this.running.size > 0;
    this.stoppedAt = this.now();
    this.obs = null;
    this.seen = null; // after a stop the whole window is shown again
    for (const ac of this.running) ac.abort();
    return was;
  }

  gate() {
    const off = this.enabled();
    if (off) throw new AdError('disabled', off);
    if (this.stoppedAt) {
      if (!this.carryOn(this.stoppedAt)) throw new AdError('user_control', 'not done: the user pressed Stop. Do nothing more on this computer until they ask you to carry on, then read the window again');
      this.stoppedAt = 0;
    }
  }

  call(argv, { timeoutMs = 20_000, ...o } = {}) {
    return this.during((signal) => this.exec(argv, { ...o, timeoutMs, signal }));
  }

  sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  /** Whatever runs, Stop ends it. */
  async during(f) {
    this.gate();
    const ac = new AbortController();
    this.running.add(ac);
    try {
      const r = await f(ac.signal);
      if (ac.signal.aborted) throw new AdError('user_control', '');
      return r;
    } catch (e) {
      if (ac.signal.aborted) throw new AdError('user_control', 'stopped by the user while it ran: it may have happened in part. Do nothing more on this computer until they ask you to carry on');
      throw e;
    } finally {
      this.running.delete(ac);
    }
  }

  /** The program's answer, or an AdError that says plainly what it means and whether anything was sent. */
  async ok(argv, opt) {
    const r = await this.call(argv, opt);
    if (r?.ok === true) return r.data ?? {};
    const e = r?.error ?? {};
    const sent = e.disposition?.delivery !== 'not_delivered';
    const ad = String(e.code ?? 'INTERNAL');
    const kind = e.details?.kind;
    if (ad === 'PERM_DENIED') throw new AdError('permission', this.platform === 'win32' ? 'Windows does not let Kriya use this window: it belongs to a program run as administrator' : 'this computer has not allowed Kriya to control it yet: the user turns it on in Settings → Devices → Machines → Companion (Beta)', { ad, sent });
    if (GONE.has(ad)) throw new AdError('stale', 'the window changed since it was read', { ad, sent });
    if (REFUSED.has(ad)) throw new AdError('refused', `the app does not take this (${ad}${kind ? `, ${line(kind, 40)}` : ''})`, { ad, sent });
    throw new AdError('error', `agent-desktop: ${ad}`, { ad, sent });
  }

  async preflight() {
    this.gate();
    if (this.list && this.now() - this.lockOk < 1000) return; // between the steps of one call: a second at most
    const l = await this.locked();
    if (l === true) throw new AdError('locked', 'locked');
    if (l !== false) throw new AdError('locked_unknown', 'Kriya could not check whether the screen is locked, so it did nothing');
    this.lockOk = this.now();
  }

  /** The windows; refuses while the operating system asks the person something. */
  async wins({ act = true } = {}) {
    const d = await this.ok(['list-windows']);
    const list = (Array.isArray(d) ? d : d.windows ?? []).filter((w) => w.visible !== false).map((w) => ({ id: String(w.id), app: line(w.app_name, 80), title: line(w.title, 160), active: w.is_focused === true && w.minimized !== true, instance: w.process_instance ?? w.pid ?? null }));
    const p = list.find(isSystemPrompt);
    if (p && (act || p.active)) throw new AdError('system_prompt', `the computer itself is asking the user something (${quote(p.title || p.app)}). Only they answer that: ask them to, then read again`);
    return list;
  }

  // ---------------------------------------------------------------- observe

  async observe({ windowId = null } = {}) {
    // The window is most likely the one of last time: its parts are read at the same time as the list, and thrown away
    // when another one turns out to be in front, or the list says that nothing may be done.
    const guess = windowId ?? this.obs?.window?.id ?? null;
    const early = guess ? this.parts(guess).then((p) => () => p, (e) => () => { throw e; }) : null;
    let wins;
    try {
      wins = await this.wins();
    } finally {
      await early;
    }
    const w = windowId ? wins.find((x) => x.id === windowId) : wins.find((x) => x.active);
    if (!w) return (this.obs = { window: null, nodes: [], surface: null });
    if (isOwnWindow(w, this.names)) {
      this.obs = null;
      throw new AdError('own_window', `Kriya's own window is in front, and the assistant does not use that one. Bring another to the front with desktop_focus: ${wins.filter((x) => !isOwnWindow(x, this.names)).slice(0, 12).map((x) => quote(x.title || x.app, 40)).join(', ') || 'none is open'}`);
    }
    const p = w.id === guess ? (await early)() : await this.parts(w.id);
    // Some apps name a dialog on every window they have, though it stands beside this one. Only when it is really there,
    // as a window of the same app in the list, is this window read without it.
    if (p.elsewhere?.some((t) => !t || !wins.some((x) => x.id !== w.id && x.app === w.app && line(x.title) === t))) throw new AdError('stale', 'the window changed since it was read');
    const f = flatten(p.tree, { browser: isBrowser(w) });
    // Not all of it was read, and what has the focus is not in what was: it is looked for, since keys go there.
    if ((p.partial || f.truncated) && !p.focused && !f.pageFocused && !f.nodes.some((n) => n.states.includes('focused'))) Object.assign(p, await this.focusIn(w.id, p.surface));
    for (const n of flatten({ role: 'window', children: p.focused ?? [] }).nodes) if (!f.nodes.some((x) => x.role === n.role && x.name === n.name && x.states.includes('focused'))) f.nodes.push(n);
    const prev = this.obs?.window?.id === w.id && this.obs.window.instance === w.instance && this.obs.surface === p.surface ? this.obs : null;
    const obs = { window: w, surface: p.surface, nodes: f.nodes, page: f.page, pageFocused: f.pageFocused || (f.page && !f.nodes.some((n) => n.states.includes('focused'))), partial: p.partial || f.truncated, blind: p.blind === true };
    this.assign(prev, obs);
    return (this.obs = obs);
  }

  /** A menu, a sheet or an alert over the window is what can be used now: read that, not what is behind it. */
  async parts(id) {
    const [s, whole] = await Promise.all([
      this.ok(['list-surfaces', '--window-id', id]).catch((e) => { if (CONTROL.includes(e.code)) throw e; return {}; }),
      this.tree(id).then((t) => () => t, (e) => () => { throw e; }),
    ]);
    const elsewhere = [];
    for (const surface of OVERLAYS) {
      const open = (s.surfaces ?? []).filter((x) => x.type === surface);
      if (!open.length) continue;
      try {
        return { surface, ...(await this.tree(id, surface)) };
      } catch (e) {
        if (e.ad !== 'ELEMENT_NOT_FOUND') throw e;
        elsewhere.push(...open.map((x) => line(x.title ?? '')));
      }
    }
    return { surface: null, ...whole(), elsewhere };
  }

  async tree(id, surface = null) {
    const at = ['--window-id', id, ...(surface ? ['--surface', surface] : []), '--compact', '--include-bounds'];
    if (surface || this.big !== id) {
      try {
        const d = await this.ok(['snapshot', ...at, '--max-depth', '40', '--timeout-ms', '8000'], { timeoutMs: 25_000 });
        return { tree: d.tree, partial: d.complete === false };
      } catch (e) {
        if (surface || e.ad !== 'TREE_TOO_LARGE') throw e;
        this.big = id;
      }
    }
    // A spreadsheet: the outline of the window, and what has the focus, looked for in all of it.
    const [d, f] = await Promise.all([
      this.ok(['snapshot', ...at, '--skeleton', '--timeout-ms', '8000'], { timeoutMs: 25_000 }),
      this.focusIn(id),
    ]);
    return { tree: d.tree, partial: true, ...f };
  }

  /** What has the focus, looked for in all of the window. blind: it could not be seen, so no key is pressed. */
  async focusIn(id, surface = null) {
    const f = await this.ok(['find', '--window-id', id, ...(surface ? ['--surface', surface] : []), '--state', 'focused', '--limit', '10', '--timeout-ms', '8000'], { timeoutMs: 25_000 }).catch((e) => { if (CONTROL.includes(e.code)) throw e; return {}; });
    const focused = f.matches ?? [];
    return { focused, blind: !focused.length || f.truncated !== false };
  }

  /** Numbers for the targets: the same element keeps its number; twins keep theirs only while nothing around changed. */
  assign(prev, obs) {
    const keyed = (nodes) => {
      const by = new Map();
      for (const [i, n] of nodes.entries()) {
        if (!n.ref) continue;
        const before = nodes[i - 1];
        const k = JSON.stringify([n.role, n.name, n.group, n.name ? '' : before && !before.ref ? before.name : '']);
        by.set(k, [...(by.get(k) ?? []), n]);
      }
      return by;
    };
    const old = prev ? keyed(prev.nodes) : new Map();
    const shape = (o) => JSON.stringify(o.nodes.map((n) => [n.role, n.name]));
    const still = prev && shape(prev) === shape(obs);
    for (const [k, group] of keyed(obs.nodes)) {
      const was = old.get(k) ?? [];
      const keep = was.length === group.length && (group.length === 1 || still);
      group.forEach((n, i) => (n.n = keep ? was[i].n : this.next++));
    }
  }

  /** What the agent is shown: everything the first time, then only what is new, changed or gone since it last looked. */
  view(obs, { full = false } = {}) {
    const out = (n) => ({ ...(n.n ? { n: n.n } : {}), role: n.role, name: n.name, states: n.states, ...(n.value != null ? { text: n.value.slice(0, 400) } : {}) });
    const base = { window: obs.window ? { app: obs.window.app, title: obs.window.title } : null, surface: obs.surface ?? null, count: obs.nodes.filter((n) => n.n).length, page: obs.page === true, truncated: obs.partial === true };
    const d = full ? null : diff(this.seen, obs);
    this.seen = obs;
    if (!d) return { ...base, full: true, nodes: obs.nodes.map(out) };
    return { ...base, full: false, nodes: d.nodes.map((n) => ({ ...out(n), ...(d.added.has(n.n) ? { added: true } : {}) })), gone: d.gone };
  }

  /**
   * Does an action and looks at what came of it. The program that acts goes on for a while after the key or the click has
   * arrived, so the looking starts beside it. Done when the action has ended and the window has changed and is still;
   * a window that did not change is watched for as long as before (settleMs) before that is said.
   * whole: only a look after the action has ended counts (typing: the text has to be all there).
   */
  async act(prev, run, extra = {}, { whole = false } = {}) {
    let ended = 0;
    let failed = null;
    let d = null;
    const acting = run().then((x) => (d = x), (e) => (failed = e)).then(() => (ended = this.now()));
    const same = (a, b) => { const x = diff(a, b); return !!x && !x.nodes.length && !x.gone.length && a.window.title === b.window.title; };
    const pause = Math.min(60, this.settleMs);
    let obs = null;
    let afterError;
    try {
      await Promise.race([acting, this.sleep(pause)]);
      const t0 = this.now();
      let began = t0;
      obs = await this.observe();
      for (;;) {
        const still = !same(prev, obs);
        // Changed: once more, and equal. Not changed: what counts is a look after the action has ended.
        if (still ? this.now() - t0 > 800 && ended : ended && began >= ended && this.now() - ended >= this.settleMs) break;
        if (still && !this.list && (!whole || ended)) {
          // One step alone: is it still the same? The window itself says it (one program); the next step looks at all of it.
          const now = await this.again(obs);
          if (now) break;
        }
        if (!still && !ended) await Promise.race([acting, this.sleep(pause)]);
        else if (!still && began >= ended) await this.sleep(pause);
        const last = obs;
        began = this.now();
        obs = await this.observe();
        if (still && same(last, obs) && (!whole || (ended && began >= ended))) break;
      }
    } catch (e) {
      if (CONTROL.includes(e.code)) failed ??= e;
      this.obs = null;
      obs = null;
      afterError = line(e.message, 200);
    }
    await acting;
    if (failed) throw failed;
    const changed = !!obs && !same(prev, obs);
    return { d, obs, changed, ...(afterError ? { afterError } : {}), ...extra, verified: d.disposition?.delivery === 'delivered_verified' || d.effect === 'observed' || changed };
  }

  /** Is the window still as this look has it? */
  async again(obs) {
    const t = await this.tree(obs.window.id, obs.surface).catch((e) => { if (CONTROL.includes(e.code)) throw e; return null; });
    if (!t) return false;
    const shape = (l) => JSON.stringify(l.map((n) => [n.role, n.name, n.value, [...n.states].sort()]));
    const f = flatten(t.tree, { browser: isBrowser(obs.window) }).nodes;
    return shape(f) === shape(obs.nodes.slice(0, f.length)) && (t.focused ?? []).every((x) => obs.nodes.some((n) => n.role === x.role && n.states.includes('focused') && (!x.name || line(x.name) === n.name)));
  }

  /** What the agent gets of it: without the inner parts; in a list of steps the look comes at the end. */
  told({ d: _d, obs, changed, ...r }) {
    return { ...r, changed, ...(obs && !this.list ? { after: this.view(obs) } : {}) };
  }

  // ---------------------------------------------------------------- the ops

  /** One step at a time. Answers {ok: true, …} or {ok: false, code, error, …}. */
  run(op, args = {}, ctx = {}) {
    const step = this.queue.then(() => this.runNow(op, args, ctx));
    this.queue = step.catch(() => {});
    return step;
  }

  async runNow(op, a, ctx) {
    const t0 = this.now();
    try {
      const f = { read: this.read, click: this.click, type: this.type, key: this.key, scroll: this.scroll, open: this.open, windows: this.windows, focus: this.focus, status: this.status, steps: this.steps }[op];
      if (!f) throw new AdError('not_in_beta', op === 'screenshot' ? 'screenshots can’t be taken on this computer yet (Beta): use desktop_read' : `"${line(op, 20)}" can’t be done on this computer yet (Beta)`);
      if (op !== 'status') await this.preflight();
      // An action on what was read: no question of the system's own is open, and the window is still that one.
      if (['type', 'scroll'].includes(op) && this.obs?.window) await this.still();
      if (!['status', 'read', 'windows'].includes(op)) this.onDrive(op);
      return { ok: true, driver: 'agent-desktop', ms: this.now() - t0, ...(await f.call(this, a, ctx)) };
    } catch (err) {
      const e = err instanceof FileError ? new AdError(err.code, err.message) : err;
      if (!(e instanceof AdError)) return { ok: false, code: 'error', error: line(e?.message ?? e, 200) };
      const out = { ok: false, code: e.code, error: e.message, ...(e.app ? { app: e.app } : {}) };
      // Stale: look again at once, so the agent picks from what is there now. Never act again by itself.
      if (e.code === 'stale') {
        const again = await this.observe().then((o) => this.view(o, { full: true }), () => null);
        if (again) out.after = again;
      }
      return out;
    }
  }

  /** No question of the system's own is open, and the window that was read is still there. */
  async still() {
    const w = (await this.wins()).find((x) => x.id === this.obs?.window.id);
    if (w?.instance !== this.obs?.window.instance) throw new AdError('stale', 'the window that was read is gone');
  }

  usable(obs) {
    if (!obs.window) throw new AdError('no_window', 'no app window is in front');
    if (!obs.nodes.some((n) => n.ref) && !obs.page) {
      throw new AdError('no_tree', `${quote(obs.window.app || obs.window.title, 40)} can't be controlled yet: it does not tell the computer about its buttons and fields. Tell the user so; don't guess`);
    }
    return obs;
  }

  async read(a) {
    return this.view(this.usable(await this.observe()), { full: a.full === true });
  }

  /** The element of the last observation: by its number (id), or by its text (name). Two that fit: ask, never guess. */
  node({ id, name }) {
    if (!this.obs?.window) throw new AdError('stale', 'read the window first');
    const all = this.obs.nodes.filter((x) => x.n);
    if (id != null) {
      const n = all.find((x) => x.n === Number(id));
      if (!n) throw new AdError('stale', `there is no [${line(id, 8)}] in the window now`);
      return n;
    }
    const want = squash(name).toLowerCase();
    for (const fits of [(t) => t === want, (t) => t.startsWith(want), (t) => t.includes(want)]) {
      const hit = want ? all.filter((x) => fits(x.name.toLowerCase())) : [];
      if (hit.length === 1) return hit[0];
      if (hit.length) throw new AdError('ambiguous', `more than one element fits ${quote(name, 40)}: ${hit.slice(0, 8).map((x) => `[${x.n}] ${x.role} ${quote(x.name, 30)}`).join(', ')}. Say which by its number`);
    }
    throw new AdError('not_found', `nothing in this window is called ${quote(name, 40)}. desktop_read shows what is there`);
  }

  /** The approval, checked by the server; what: the step in words; on: the button or key it covers when its words are unknown,
   * or (named) when a yes for the same kind of step in this app would be too much. */
  async approve(kind, what, ctx, on = '', named = false) {
    const name = line(this.obs?.window?.app, 40) || 'the desktop';
    const app = ((kind === 'unknown' || named) && on ? `${line(on, 40)} in ${name}` : name).replace(/"/g, "'");
    if (!ctx.approve) throw new AdError('needs_approval', `${kind}|${line(what, 80)}`, { app });
    await ctx.approve(kind, line(what, 80), app);
    this.gate(); // Stop may have been pressed meanwhile
  }

  /** Just before acting: is it still the element that was read (and judged)? */
  async fresh(n) {
    if (isField(n) || !n.name) return;
    const d = await this.ok(['get', n.ref, '--property', 'title']);
    if (d.value != null && line(d.value) && line(d.value) !== n.name && !n.name.includes(line(d.value, 80))) throw new AdError('stale', 'that element is something else now');
  }

  /** An action that failed after something may have been sent is neither done nor safe to repeat. */
  async sentOr(prev, e, what) {
    if (!(e instanceof AdError) || !e.sent || CONTROL.includes(e.code)) throw e;
    return { what, ...this.told(await this.act(prev, async () => ({}))), verified: false, unsure: true };
  }

  async click(a, ctx) {
    if (a.id == null && !a.name) throw new AdError('bad_args', 'on this computer desktop_click takes an element: "[3]" or its text from desktop_read (no x, y)');
    if ((a.button && a.button !== 'left') || (a.clicks ?? 1) !== 1) throw new AdError('not_in_beta', 'only a single left click works on this computer yet (Beta)');
    const n = this.node(a);
    const prev = this.obs;
    const label = n.name || n.description || n.role;
    if (grantsAccess(label, prev)) throw new AdError('system_prompt', `${quote(label)} would give an app a permission. Only the user answers that: ask them to`);
    const kind = clickKind(n, prev);
    const [now, real] = await Promise.allSettled([this.still(), this.fresh(n)]);
    if (now.status === 'rejected') throw now.reason;
    if (kind) await this.approve(kind, `clicking ${quote(label)}`, ctx, label, dropsWork(n, prev));
    if (real.status === 'rejected') throw real.reason;
    const cmd = n.actions.includes('Click') || !n.actions.includes('Select') ? 'click' : 'select';
    try {
      return this.told(await this.act(prev, () => this.ok([cmd, n.ref, ...(cmd === 'select' ? [n.name] : []), '--timeout-ms', '3000']), { what: `${n.role} ${quote(label)}`, n: n.n }));
    } catch (e) {
      if (e.code === 'refused' && !e.sent) throw new AdError('refused', `${quote(label)} can't be clicked this way in this app (it wants the real mouse, which is not part of the Beta). Nothing was done. A shortcut with desktop_key may do the same`);
      return this.sentOr(prev, e, `${n.role} ${quote(label)}`);
    }
  }

  /** Bring the observed window to the front, and be sure it is there. */
  async front(w) {
    const d = await this.ok(['--headed', 'focus-window', '--window-id', w.id]);
    if (d.focused && d.focused.is_focused !== true) throw new AdError('refused', 'the window did not come to the front, so nothing was typed', { sent: false });
  }

  target(a) {
    if (a.id != null || a.name) return this.node(a);
    if (!this.obs?.window) throw new AdError('stale', 'read the window first');
    if (this.obs.pageFocused) throw this.webPage();
    const f = focusOf(this.obs);
    if (!f?.ref) throw new AdError('no_field', 'no field has the focus: say which one with into: "[n]"');
    return f;
  }

  webPage() {
    return new AdError('web_page', "that is inside a web page: use Kriya's browser tool for web pages. The desktop tool works on the browser's own buttons and address bar");
  }

  async type(a, ctx) {
    const table = a.table != null;
    const text = table ? tableText(a.table) : String(a.text ?? '');
    if (!text || text.length > 4000 || Buffer.byteLength(text) > 10_000) throw new AdError('bad_args', 'text: 1 to 4000 characters');
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) throw new AdError('bad_args', 'text has control characters');
    if (this.obs?.window && a.id == null && !a.name) {
      const f = focusOf(this.obs);
      if (table && !isSheet(this.obs)) throw new AdError('refused', 'the focus is not in a spreadsheet, so no table was typed. Write a file and open it with desktop_open instead');
      // A cell or a drawing area is no field: real keys. In a sheet also when it edits the cell in a field of its own.
      if (table || (isSheet(this.obs) && (!isField(f) || /[\t\n]/.test(text))) || (!isField(f) && isCanvas(this.obs) && !f.actions.some((x) => x === 'TypeText' || x === 'SetValue'))) return this.typeKeys(text + (a.enter === true && !text.endsWith('\n') ? '\n' : ''), ctx);
    } else if (table) throw new AdError('bad_args', 'a table goes to the cell that has the focus: read the window and select the first cell');
    const n = this.target(a);
    const prev = this.obs;
    const label = n.name || n.role;
    if (isSecret(n)) throw new AdError('password', `${quote(label)} is a password or secret field`);
    if (!isField(n) && !n.actions.some((x) => x === 'TypeText' || x === 'SetValue')) throw new AdError('refused', `${quote(label)} is not a field. Nothing was typed`);
    for (const k of typeKinds(text, a.enter === true, prev, n)) await this.approve(k, k === 'send' ? 'typing and sending' : `typing ${quote(text, 40)}`, ctx, 'Enter');
    if (a.enter === true && !typeKinds(text, true, prev, n).includes('send')) {
      const k = keyKind({ key: 'return', mods: [] }, prev);
      if (k) await this.approve(k, `typing into ${quote(label)} and pressing Enter`, ctx, 'Enter');
    }
    // The field as it is now: a password box may have taken its place.
    const st = await this.ok(['get', n.ref, '--property', 'states']);
    if ((Array.isArray(st.value) ? st.value : []).includes('secure')) throw new AdError('password', `${quote(label)} is a password field`);
    const has = n.value ?? '';
    const oneLine = !/textarea|document|terminal/.test(n.role) && !has.includes('\n') && !!n.bounds && n.bounds.height > 0 && n.bounds.height <= 48;
    const replace = typeof a.replace === 'boolean' ? a.replace : oneLine && !!has;
    let r;
    let via = 'accessibility';
    try {
      r = await this.act(prev, () => this.ok([replace ? 'set-value' : 'type', n.ref, '--stdin'], { stdin: text, timeoutMs: 30_000 + text.length * 40 }), {}, { whole: true });
    } catch (e) {
      // Not taken in the background, and nothing was sent: the window to the front, then real keys. Never to replace.
      if (e.code !== 'refused' || e.sent) return this.sentOr(prev, e, quote(label));
      if (replace && has) throw new AdError('refused', `the app does not let ${quote(label)} be replaced. Nothing was typed. Select its text with desktop_key, then type with replace: false`);
      await this.front(prev.window);
      via = 'keyboard';
      try {
        r = await this.act(prev, () => this.ok(['--headed', 'type', n.ref, '--stdin'], { stdin: text, timeoutMs: 30_000 + text.length * 40 }), {}, { whole: true });
      } catch (e2) {
        return this.sentOr(prev, e2, quote(label));
      }
    }
    // Read back: the text must be in the field before anything (Enter) builds on it.
    const read = r.obs;
    const now = read?.nodes.find((x) => x.n === n.n);
    const seen = now?.value != null && (replace ? squash(now.value) === squash(text) : squash(now.value).includes(squash(text)));
    const out = { what: quote(label), n: n.n, via, mode: replace ? 'replace' : has ? 'caret' : undefined, chars: [...text].length, ...this.told(r), verified: seen };
    if (a.enter !== true) return out;
    if (!seen) return { ...out, enter: false };
    // Shown together: what the text changed and what Enter changed.
    if (!this.list) this.seen = prev;
    const k = await this.press(parseKeys('Enter'), read);
    return { ...out, enter: true, after: k.after, afterError: k.afterError };
  }

  /** Real keys go to whatever has the focus. The program brings the window to the front, and sends nothing when it can't. */
  async press(k, obs) {
    return this.told(await this.act(obs, () => this.ok(['--headed', 'press', k.combo, '--window-id', obs.window.id]), { keys: k.combo }));
  }

  /**
   * Is the window still as typing found it (base)? A cheaper look than a whole one: it is in front, no dialog or menu is
   * open over it, and the focus is still where text may go. "" or why not. What can't be seen counts as "not".
   */
  async glance(base, sheet) {
    await this.preflight();
    const id = base.window.id;
    const [wins, s, f] = await Promise.all([this.wins(), this.ok(['list-surfaces', '--window-id', id]), this.ok(['find', '--window-id', id, '--state', 'focused', '--limit', '10', '--timeout-ms', '8000'], { timeoutMs: 25_000 })]);
    const w = wins.find((x) => x.id === id);
    if (!w || w.instance !== base.window.instance || !w.active) return 'another window came to the front';
    // An overlay that is a window of its own, and not the one in front, does not get the keys.
    if ((s.surfaces ?? []).some((x) => OVERLAYS.includes(x.type) && (String(x.id) === id || !wins.some((y) => y.id === String(x.id))))) return 'a dialog or a menu came up';
    const found = f.matches ?? [];
    const now = { ...base, window: w, blind: !found.length || f.truncated !== false, nodes: [...base.nodes.map((n) => ({ ...n, states: n.states.filter((x) => x !== 'focused') })), ...flatten({ role: 'window', children: found }).nodes] };
    return !secretFocus(now) && (sheet ? isSheet(now) : isCanvas(now)) ? '' : 'something else has the focus now';
  }

  /**
   * Text as real keys, for a cell or a drawing area: Tab and Enter are keys too, and only a sheet gets them (elsewhere
   * they could leave the field, press a button or send). The window comes to the front first; then there is a look before
   * every cell, every space and every Enter, and the first that is not as it was ends it. So nothing that a finished cell
   * brings up gets a key, and no space or Enter answers what came up in the middle of one. The keys name the window: where
   * the program can tell (X11), it refuses each one while a dialog has the focus. The text goes through stdin, never the
   * command line.
   */
  async typeKeys(text, ctx) {
    if (!/^[\x20-\x7e\t\n]*$/.test(text)) throw new AdError('refused', 'only plain letters, digits and signs can be typed here as keys. Nothing was typed. Write a file and open it with desktop_open instead');
    if (text.length > KEYS_MAX) throw new AdError('refused', `that is ${text.length} keys, and at most ${KEYS_MAX} are typed at once. Nothing was typed. Write a file and open it with desktop_open instead: it is much faster`);
    const kind = commandKind(text);
    if (kind) await this.approve(kind, `typing ${quote(text, 40)}`, ctx);
    if (secretFocus(this.obs)) throw new AdError('password', 'the focus is in a password field');
    await this.front(this.obs.window);
    const first = await this.sameFocus();
    const sheet = isSheet(first);
    if (secretFocus(first)) throw new AdError('password', 'the focus is in a password field');
    if (!sheet && /[\t\n]/.test(text)) throw new AdError('refused', 'tabs and line breaks are only typed into a spreadsheet. Nothing was typed');
    if (!first.window.active || (!sheet && !isCanvas(first))) throw new AdError('refused', 'the focus is not where text goes. Nothing was typed');
    const pieces = text.match(PIECE).filter(Boolean);
    const out = { what: sheet ? 'the sheet' : 'the window', via: 'keys', total: text.length };
    const cut = async (chars, why) => ({ ...out, chars, cut: line(why, 200), verified: false, ...(this.list ? {} : await this.look()) });
    let at = 0;
    let r;
    const t0 = this.now();
    for (const [i, piece] of pieces.entries()) {
      if (i) {
        const why = this.now() - t0 > KEYS_MS ? 'the time for one call is over' : await this.glance(first, sheet).catch((e) => { if (CONTROL.includes(e.code) || !(e instanceof AdError)) throw e; return e.message; });
        if (why) return cut(at, why);
      }
      const keys = [...piece].map((c) => ({ ' ': 'space', '\t': 'tab', '\n': 'return', '+': 'plus' })[c] ?? c);
      const send = async () => {
        const b = await this.ok(['--headed', 'mcp'], { batch: keys.map((combo) => ({ command: 'press', args: { combo, window_id: first.window.id } })), timeoutMs: 30_000 });
        const done = b.results?.filter((x) => x.ok === true).length ?? b.completed_entries ?? 0;
        if (done >= keys.length && !b.results?.some((x) => x.ok !== true)) return {};
        // Its own words for the dialog are the app's: not repeated here.
        const dialog = b.results?.some((x) => x.error?.details?.cause === 'blocked_by_modal_dialog');
        throw new AdError(dialog ? 'dialog' : 'error', dialog ? 'a dialog came up' : 'not every key was taken', { sent: true, done });
      };
      try {
        if (i === pieces.length - 1) r = await this.act(first, send, {}, { whole: true });
        else await send();
      } catch (e) {
        if (!(e instanceof AdError) || CONTROL.includes(e.code) || (!e.sent && !at)) throw e;
        if (e.code === 'dialog') return cut(at + e.done, e.message);
        return { ...out, ...(await this.sentOr(first, Object.assign(e, { sent: true }), out.what)), chars: at + (e.done ?? 0), cut: line(e.message, 200) };
      }
      at += piece.length;
    }
    const shows = (r.obs?.nodes ?? []).flatMap((n) => [n.name, n.value]);
    return { ...out, chars: text.length, ...this.told(r), readBack: text.split(/[\t\n]/).filter(Boolean).every((x) => shows.includes(x)), verified: true };
  }

  /** Several steps in one call. Each has all the checks it has alone; the first that is not plainly done ends the list. */
  async steps(a, ctx) {
    const list = a.steps;
    if (!Array.isArray(list) || !list.length || list.length > LIST_MAX) throw new AdError('bad_args', `steps: 1 to ${LIST_MAX}`);
    const f = { click: this.click, type: this.type, key: this.key, scroll: this.scroll };
    for (const s of list) if (!Object.hasOwn(f, s?.op ?? '')) throw new AdError('bad_args', 'a step is one click, type, key or scroll');
    if (!this.obs?.window) throw new AdError('stale', 'read the window first');
    const t0 = this.now();
    const start = this.obs;
    const seen = this.seen;
    let done = 0;
    let end = null;
    this.list = true;
    try {
      for (const s of list) {
        const before = this.obs;
        this.listed = done;
        if (this.now() - t0 > LIST_MS) end = { code: 'time', error: 'the time for one call is over' };
        else {
          try {
            if (done) await this.preflight();
            if (['type', 'scroll'].includes(s.op)) await this.still();
            this.onDrive(s.op);
            const r = await f[s.op].call(this, s.args ?? {}, ctx);
            const now = this.obs;
            if (r.afterError) end = { code: 'no_look', error: r.afterError, after: true, maybe: r.verified === false };
            else if (r.unsure) end = { code: 'unsure', error: 'it is not certain that this step went through', maybe: true };
            else if (r.cut) end = { code: 'cut', error: r.cut, maybe: true };
            else if (r.verified === false && s.op !== 'key' && s.op !== 'scroll') end = { code: 'no_effect', error: 'no effect of this step was seen', maybe: true };
            else if (s.args?.enter && r.enter === false) end = { code: 'no_effect', error: 'its text was not seen in the field, so Enter was not pressed', maybe: true };
            else if (now?.window?.id !== start.window.id || now.window.instance !== start.window.instance) end = { code: 'other_window', error: 'another window came to the front', after: true };
            else if (now.surface !== before.surface && ['alert', 'sheet'].includes(now.surface)) end = { code: 'dialog', error: 'a dialog came up', after: true };
          } catch (err) {
            const e = err instanceof AdError ? err : new AdError('error', line(err?.message ?? err, 200));
            end = { code: e.code, error: e.message, ...(e.app ? { app: e.app } : {}) };
          }
        }
        if (end && !end.after) break;
        done++;
        if (end) break;
      }
    } finally {
      this.list = false;
    }
    if (end?.after && done === list.length) end = null; // it was the last one anyway: the look shows it
    if (end && CONTROL.includes(end.code)) return { done, total: list.length, end };
    this.seen = seen;
    const look = ['locked', 'locked_unknown'].includes(end?.code) ? {} : await this.look();
    return { done, total: list.length, ...(end ? { end } : {}), ...look };
  }

  async key(a, ctx) {
    const k = parseKeys(a.keys);
    if (!k) throw new AdError('bad_args', 'keys: one key or chord, like "Enter", "Escape", "ctrl+s"');
    if (blockedKeys(k, this.platform)) throw new AdError('refused', `${this.platform === 'darwin' ? k.combo : k.combo.replace(/\bcmd\b/, 'super')} is refused: it locks, logs out or opens the computer's own controls. desktop_open and desktop_focus open and switch apps`);
    if (!this.obs?.window) throw new AdError('stale', 'read the window first');
    const prev = await this.sameFocus();
    if (prev.blind) throw new AdError('no_field', 'Kriya could not see what has the focus in this window, so no key was pressed');
    const f = focusOf(prev);
    const plain = !k.mods.some((m) => m !== 'shift');
    if (secretFocus(prev) && !(plain && ['tab', 'escape'].includes(k.key))) throw new AdError('password', 'the focus is in a password field');
    if (prev.pageFocused && ((plain && !['escape', 'pagedown', 'pageup', 'home', 'end', 'up', 'down', 'tab'].includes(k.key)) || k.key === 'return')) throw this.webPage();
    if (['return', 'space'].includes(k.key)) for (const n of prev.nodes) if (/button/.test(n.role) && (n === f || k.key === 'return') && grantsAccess(n.name, prev)) throw new AdError('system_prompt', 'this window asks for a permission: only the user answers that');
    const kind = keyKind(k, prev);
    const drop = kind === 'delete' && dropButton(prev);
    if (kind) await this.approve(kind, `pressing ${k.combo}`, ctx, drop ? drop.name : k.key === 'return' ? 'Enter' : k.combo, !!drop);
    try {
      return await this.press(k, prev);
    } catch (e) {
      return this.sentOr(prev, e, k.combo);
    }
  }

  /** Keys land where the focus is NOW: look again, and only go on in the window that was read. In a list of steps a
   * dialog that came up meanwhile was not meant either. */
  async sameFocus() {
    const was = this.obs;
    const obs = this.usable(await this.observe({ windowId: was.window.id }));
    if (obs.window.instance !== was.window.instance) throw new AdError('stale', 'the window changed since it was read');
    if (this.list && obs.surface !== was.surface && ['alert', 'sheet'].includes(obs.surface)) throw new AdError('dialog', 'a dialog came up');
    if (this.list && this.listed && was.window.active && !obs.window.active) throw new AdError('other_window', 'another window came to the front');
    return obs;
  }

  async scroll(a) {
    if (!this.obs?.window) throw new AdError('stale', 'read the window first');
    const dx = Number(a.dx) || 0;
    const dy = Number(a.dy) || (dx ? 0 : 3);
    const prev = this.obs;
    const area = (n) => (n.bounds ? n.bounds.width * n.bounds.height : 0);
    const n = a.id != null ? this.node(a) : prev.nodes.filter((x) => x.ref && x.actions.includes('Scroll')).sort((x, y) => area(y) - area(x))[0];
    const dir = dy ? (dy > 0 ? 'down' : 'up') : dx > 0 ? 'right' : 'left';
    if (n) {
      try {
        return this.told(await this.act(prev, () => this.ok(['scroll', n.ref, '--direction', dir, '--amount', String(Math.min(30, Math.abs(dy || dx))), '--timeout-ms', '3000']), { dy, dx, via: 'accessibility' }));
      } catch (e) {
        if (e.code !== 'refused' || e.sent) return this.sentOr(prev, e, 'scrolling');
      }
    }
    if (!dy) throw new AdError('refused', 'this window does not scroll sideways this way. Nothing was done');
    const obs = await this.sameFocus();
    const r = await this.press(parseKeys(dy > 0 ? 'PageDown' : 'PageUp'), obs);
    return { ...r, dy, dx: 0, via: 'the Page key' };
  }

  async open(a, ctx) {
    const app = String(a.app ?? '').trim();
    if (a.url) throw new AdError('web_page', "web pages open in Kriya's browser tool; desktop_open here opens apps");
    // A name only: never a path, a command line or a flag. Windows package ids look like Family_id!App.
    if ((app || a.file == null) && !/^[\p{L}\p{N}][\p{L}\p{N} .&'()+_-]{0,79}(![\w.-]{1,60})?$/u.test(app)) throw new AdError('bad_args', "app: the app's name, like \"Notes\"");
    if (isSystemPrompt({ app }) || isOwnWindow({ app }, this.names)) throw new AdError('refused', `${quote(app)} is the user's own to open`);
    if (a.file != null || a.new_version != null) return this.openFile({ file: a.file, version: a.new_version, app }, ctx);
    const name = (this.platform === 'win32' && WIN_APPS[app.toLowerCase()]) || app;
    await this.wins();
    this.obs = null;
    let d;
    try {
      d = await this.ok(['--headed', 'launch', name, '--activate', '--timeout', String(this.launchMs)], { timeoutMs: this.launchMs + 10_000 });
    } catch (e) {
      if (e.ad === 'APP_NOT_FOUND') throw new AdError('no_app', `no app called ${quote(app)} was found on this computer`);
      if (e.sent) throw new AdError('no_window', `${quote(app)} may have started, but no window was seen. Check with desktop_windows; don't open it again`);
      throw e;
    }
    const already = d.disposition?.delivery === 'not_delivered';
    if (!d.window) throw new AdError('no_window', `${quote(app)} started, but no window appeared yet. Check with desktop_windows; don't open it again`);
    if (already && d.window.is_focused !== true) await this.front({ id: String(d.window.id) });
    return { opened: line(d.app ?? app, 60), window: line(d.window.title, 80), already };
  }

  /**
   * Shows a document from the assistant's own folders: done when a window whose title names it is seen, else it is said
   * what came up. No Open dialog. version: the assistant's new version of a file opened before (Shown.replace says
   * where it goes). A window that was open before is never closed or typed into here: there may be unsaved work in it.
   */
  async openFile({ file: want, version, app }, ctx) {
    if (!this.start) throw new AdError('not_in_beta', 'files are not opened this way on this computer');
    const roots = ctx.roots ?? [];
    const at = (f) => documentAt(f, roots, { platform: this.platform });
    const before = await this.wins();
    // From here to the start of the program there is no waiting: what is checked is what is opened.
    const asked = at(want);
    opener(asked, app || null, { platform: this.platform }); // refused before anything is written
    const shows = (f) => (w) => !isFiles(w) && namesFile(w.title, f);
    let file = asked;
    let kept = null;
    if (version != null) ({ file, kept } = this.files.replace(asked, at(version), { open: before.some(shows(asked)) }));
    const how = opener(file, app || null, { platform: this.platform });
    const edited = this.files.opened(file);
    if (at(file) !== file) throw new FileError('refused', 'that file was swapped for another one');
    this.obs = null;
    if (how.launch) await this.ok(['--headed', 'launch', how.launch, '--arg', file, '--timeout', String(this.launchMs)], { timeoutMs: this.launchMs + 10_000 });
    else if (!(await this.during((signal) => this.start(how, signal)))) throw new AdError('no_app', `the computer did not open ${quote(path.basename(file))}${app ? ` with ${quote(app)}: is that app installed?` : ': no app is set for this type of file. Name one with app'}`);
    const old = new Set(before.map((w) => w.id));
    const t0 = this.now();
    let now = before;
    let hit = null;
    let calm = t0; // since when the windows have been the same
    for (;;) {
      const list = await this.wins();
      if (JSON.stringify(list) !== JSON.stringify(now)) calm = this.now();
      now = list;
      hit = now.find((w) => !old.has(w.id) && shows(file)(w));
      const had = now.find(shows(file));
      const quiet = this.now() - calm;
      if (hit ? quiet >= this.lookMs : had ? quiet >= this.sameMs : now.some((w) => !old.has(w.id)) && quiet >= this.sameMs * 2) break;
      if (this.now() - t0 > this.fileMs) break;
      await this.sleep(this.lookMs);
    }
    const already = !hit && now.find(shows(file));
    const other = !hit && !already && now.find((w) => !old.has(w.id));
    const w = hit || already || other;
    if (!w) throw new AdError('no_window', `${quote(path.basename(file))} was handed to ${app ? quote(app) : 'its app'}, but no window came up. An app that waits for an answer opens nothing: check with desktop_windows, and don't open it again at once`);
    if (already && !already.active) await this.front(already);
    const older = now.filter((x) => x.id !== w.id && (shows(file)(x) || shows(asked)(x)));
    const look = await this.look();
    return {
      file, kept, app: w.app, window: w.title, seen: !other, already: !!already, outdated: !!already && edited,
      older: older.map((x) => ({ title: x.title, unsaved: unsaved(x.title) })), ...look,
    };
  }

  /** The window in front as it is now, for the answer. Not being able to look is said, not thrown. */
  async look() {
    try {
      return { after: this.view(await this.observe()) };
    } catch (e) {
      if (['user_control', 'disabled'].includes(e.code)) throw e;
      return { afterError: line(e.message, 200) };
    }
  }

  async windows() {
    const list = await this.wins({ act: false });
    return { windows: list.map(({ app, title, active }) => ({ app, title, active })) };
  }

  async focus(a) {
    const want = String(a.name ?? '').trim().toLowerCase();
    if (!want) throw new AdError('bad_args', 'name: the app or window');
    const list = await this.wins();
    const by = (t) => list.filter((w) => t(w.app.toLowerCase()) || t(w.title.toLowerCase()));
    const hit = [by((s) => s === want), by((s) => s.startsWith(want)), by((s) => s.includes(want))].find((h) => h.length);
    if (!hit) throw new AdError('no_window', `no open window called ${quote(a.name, 40)}: desktop_windows lists them, desktop_open opens an app`);
    if (hit.length > 1 && new Set(hit.map((w) => w.title)).size > 1 && !hit.every((w) => w.app === hit[0].app)) throw new AdError('no_window', `more than one window matches ${quote(a.name, 40)}: give more of its title`);
    this.obs = null;
    await this.front(hit[0]);
    const now = (await this.wins()).find((w) => w.active);
    return { focused: hit[0].title || hit[0].app, verified: now?.id === hit[0].id };
  }

  async status() {
    const off = this.enabled();
    if (off) throw new AdError('disabled', off);
    const d = await this.exec(['status'], { timeoutMs: 10_000 }).then((r) => r?.data ?? {}, () => ({}));
    const acc = d.permissions?.accessibility?.state ?? 'unknown';
    return { beta: true, version: line(d.version, 20), access: acc, driving: this.running.size > 0, ...(this.stoppedAt && !this.carryOn(this.stoppedAt) ? { handback: 'you pressed Stop' } : {}), helper: { locked: (await this.locked()) === true } };
  }
}
