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
import { blockedKeys, clickKind, grantsAccess, isBrowser, isField, isFiles, isOwnWindow, isSecret, isSystemPrompt, keyKind, parseKeys, typeKinds } from './ad-guard.mjs';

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
      if (c.name) out.push(line(c.name, 80));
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
    const own = target && !name && !/^(scrollarea|list|listbox|table|tree|grid|group|outline)$/.test(role);
    if (own) name = line(n.description ?? '') || line([...new Set(inner(n))].join(' '), 80);
    const node = { role, name, description: line(n.description ?? ''), states: [...(n.states ?? [])], actions, ref: n.ref_id ?? null, bounds: n.bounds ?? null, group, value: null };
    if (isSecret(node)) node.states = [...new Set([...node.states, 'secure'])];
    else if (n.value != null && String(n.value) !== '') node.value = String(n.value).slice(0, 4000);
    // The text inside a button that only repeats its name is not a row of its own.
    const echo = !target && role === 'statictext' && name === group;
    if ((target || name) && !echo) nodes.push(node);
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
    this.abort = null;
    this.queue = Promise.resolve();
  }

  // ---------------------------------------------------------------- the stop, and the checks before every single call

  /** Control goes back to the user now: the running call is killed, and nothing runs until they write again. */
  stop() {
    const was = !!this.abort;
    this.stoppedAt = this.now();
    this.obs = null;
    this.seen = null; // after a stop the whole window is shown again
    this.abort?.abort();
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

  call(argv, { stdin, timeoutMs = 20_000 } = {}) {
    return this.during((signal) => this.exec(argv, { stdin, timeoutMs, signal }));
  }

  sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  /** Whatever runs, Stop ends it. */
  async during(f) {
    this.gate();
    const ac = new AbortController();
    this.abort = ac;
    try {
      const r = await f(ac.signal);
      if (ac.signal.aborted) throw new AdError('user_control', '');
      return r;
    } catch (e) {
      if (ac.signal.aborted) throw new AdError('user_control', 'stopped by the user while it ran: it may have happened in part. Do nothing more on this computer until they ask you to carry on');
      throw e;
    } finally {
      if (this.abort === ac) this.abort = null;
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
    if (ad === 'PERM_DENIED') throw new AdError('permission', this.platform === 'win32' ? 'Windows does not let Kriya use this window: it belongs to a program run as administrator' : 'this computer has not allowed Kriya to control it yet: the user turns it on in Settings → Devices → Desktop control', { ad, sent });
    if (GONE.has(ad)) throw new AdError('stale', 'the window changed since it was read', { ad, sent });
    if (REFUSED.has(ad)) throw new AdError('refused', `the app does not take this (${ad}${kind ? `, ${line(kind, 40)}` : ''})`, { ad, sent });
    throw new AdError('error', `agent-desktop: ${ad}`, { ad, sent });
  }

  async preflight() {
    this.gate();
    const l = await this.locked();
    if (l === true) throw new AdError('locked', 'locked');
    if (l !== false) throw new AdError('locked_unknown', 'Kriya could not check whether the screen is locked, so it did nothing');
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
    const wins = await this.wins();
    const w = windowId ? wins.find((x) => x.id === windowId) : wins.find((x) => x.active);
    if (!w) return (this.obs = { window: null, nodes: [], surface: null });
    if (isOwnWindow(w, this.names)) {
      this.obs = null;
      throw new AdError('own_window', `Kriya's own window is in front, and the assistant does not use that one. Bring another to the front with desktop_focus: ${wins.filter((x) => !isOwnWindow(x, this.names)).slice(0, 12).map((x) => quote(x.title || x.app, 40)).join(', ') || 'none is open'}`);
    }
    // A menu, a sheet or an alert over the window is what can be used now: read that, not what is behind it.
    const s = await this.ok(['list-surfaces', '--window-id', w.id]).catch((e) => {
      if (['user_control', 'disabled'].includes(e.code)) throw e;
      return {};
    });
    const surface = OVERLAYS.find((t) => (s.surfaces ?? []).some((x) => x.type === t)) ?? null;
    const d = await this.ok(['snapshot', '--window-id', w.id, ...(surface ? ['--surface', surface] : []), '--compact', '--include-bounds', '--max-depth', '40', '--timeout-ms', '8000'], { timeoutMs: 25_000 });
    const f = flatten(d.tree, { browser: isBrowser(w) });
    const prev = this.obs?.window?.id === w.id && this.obs.window.instance === w.instance && this.obs.surface === surface ? this.obs : null;
    const obs = { window: w, surface, nodes: f.nodes, page: f.page, pageFocused: f.pageFocused || (f.page && !f.nodes.some((n) => n.states.includes('focused'))), partial: d.complete === false || f.truncated, snapshot: d.snapshot_id };
    this.assign(prev, obs);
    return (this.obs = obs);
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

  /** After an action: the window as it is now. A failure to look is said, never taken for success. */
  async after(prev) {
    if (this.settleMs) await new Promise((r) => setTimeout(r, this.settleMs));
    try {
      const obs = await this.observe();
      const d = diff(prev, obs);
      return { obs, changed: !d || d.nodes.length > 0 || d.gone.length > 0 || prev.window.title !== obs.window.title, after: this.view(obs) };
    } catch (e) {
      if (['user_control', 'disabled'].includes(e.code)) throw e;
      this.obs = null;
      return { obs: null, changed: false, afterError: line(e.message, 200) };
    }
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
      const f = { read: this.read, click: this.click, type: this.type, key: this.key, scroll: this.scroll, open: this.open, windows: this.windows, focus: this.focus, status: this.status }[op];
      if (!f) throw new AdError('not_in_beta', op === 'screenshot' ? 'screenshots are not part of desktop control (Beta) on this computer: use desktop_read' : `"${line(op, 20)}" is not part of desktop control (Beta)`);
      if (op !== 'status') await this.preflight();
      // An action on what was read: no question of the system's own is open, and the window is still that one.
      if (['click', 'type', 'key', 'scroll'].includes(op) && this.obs?.window) {
        const w = (await this.wins()).find((x) => x.id === this.obs?.window.id);
        if (w?.instance !== this.obs?.window.instance) throw new AdError('stale', 'the window that was read is gone');
      }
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

  /** The approval, checked by the server; what: the step in words; on: the button or key it covers when its words are unknown. */
  async approve(kind, what, ctx, on = '') {
    const name = line(this.obs?.window?.app, 40) || 'the desktop';
    const app = (kind === 'unknown' && on ? `${line(on, 40)} in ${name}` : name).replace(/"/g, "'");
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

  /** The result of a step, honestly: seen (the program read it back, or the window changed) or not. */
  async finish(prev, d, extra = {}) {
    const { obs: _obs, ...r } = await this.after(prev);
    return { ...extra, verified: d.disposition?.delivery === 'delivered_verified' || d.effect === 'observed' || r.changed, ...r };
  }

  /** An action that failed after something may have been sent is neither done nor safe to repeat. */
  async sentOr(prev, e, what) {
    if (!(e instanceof AdError) || !e.sent || ['user_control', 'disabled'].includes(e.code)) throw e;
    const { obs: _obs, ...r } = await this.after(prev);
    return { what, verified: false, unsure: true, ...r };
  }

  async click(a, ctx) {
    if (a.id == null && !a.name) throw new AdError('bad_args', 'on this computer desktop_click takes an element: "[3]" or its text from desktop_read (no x, y)');
    if ((a.button && a.button !== 'left') || (a.clicks ?? 1) !== 1) throw new AdError('not_in_beta', 'only a single left click is part of desktop control (Beta)');
    const n = this.node(a);
    const prev = this.obs;
    const label = n.name || n.description || n.role;
    if (grantsAccess(label, prev)) throw new AdError('system_prompt', `${quote(label)} would give an app a permission. Only the user answers that: ask them to`);
    const kind = clickKind(n, prev);
    if (kind) await this.approve(kind, `clicking ${quote(label)}`, ctx, label);
    await this.fresh(n);
    const cmd = n.actions.includes('Click') || !n.actions.includes('Select') ? 'click' : 'select';
    try {
      const d = await this.ok([cmd, n.ref, ...(cmd === 'select' ? [n.name] : []), '--timeout-ms', '3000']);
      return await this.finish(prev, d, { what: `${n.role} ${quote(label)}`, n: n.n });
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
    const f = this.obs.nodes.find((n) => n.ref && n.states.includes('focused'));
    if (!f) throw new AdError('no_field', 'no field has the focus: say which one with into: "[n]"');
    return f;
  }

  webPage() {
    return new AdError('web_page', "that is inside a web page: use Kriya's browser tool for web pages. desktop control works on the browser's own buttons and address bar");
  }

  async type(a, ctx) {
    const text = String(a.text ?? '');
    if (!text || text.length > 4000 || Buffer.byteLength(text) > 10_000) throw new AdError('bad_args', 'text: 1 to 4000 characters');
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) throw new AdError('bad_args', 'text has control characters');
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
    let d;
    let via = 'accessibility';
    try {
      d = await this.ok([replace ? 'set-value' : 'type', n.ref, '--stdin'], { stdin: text, timeoutMs: 30_000 + text.length * 40 });
    } catch (e) {
      // Not taken in the background, and nothing was sent: the window to the front, then real keys. Never to replace.
      if (e.code !== 'refused' || e.sent) return this.sentOr(prev, e, quote(label));
      if (replace && has) throw new AdError('refused', `the app does not let ${quote(label)} be replaced. Nothing was typed. Select its text with desktop_key, then type with replace: false`);
      await this.front(prev.window);
      via = 'keyboard';
      try {
        d = await this.ok(['--headed', 'type', n.ref, '--stdin'], { stdin: text, timeoutMs: 30_000 + text.length * 40 });
      } catch (e2) {
        return this.sentOr(prev, e2, quote(label));
      }
    }
    // Read back: the text must be in the field before anything (Enter) builds on it.
    const { obs: read, ...r } = await this.after(prev);
    const now = read?.nodes.find((x) => x.n === n.n);
    const seen = now?.value != null && (replace ? squash(now.value) === squash(text) : squash(now.value).includes(squash(text)));
    const out = { what: quote(label), n: n.n, via, mode: replace ? 'replace' : has ? 'caret' : undefined, chars: [...text].length, verified: seen, ...r };
    if (a.enter !== true) return out;
    if (!seen) return { ...out, enter: false };
    // Shown together: what the text changed and what Enter changed.
    this.seen = prev;
    const k = await this.press(parseKeys('Enter'), read);
    return { ...out, enter: true, after: k.after, afterError: k.afterError };
  }

  /** Real keys go to whatever has the focus: the observed window first, then the chord, then a look. */
  async press(k, obs) {
    await this.front(obs.window);
    const d = await this.ok(['--headed', 'press', k.combo, '--window-id', obs.window.id]);
    return this.finish(obs, d, { keys: k.combo });
  }

  async key(a, ctx) {
    const k = parseKeys(a.keys);
    if (!k) throw new AdError('bad_args', 'keys: one key or chord, like "Enter", "Escape", "ctrl+s"');
    if (blockedKeys(k, this.platform)) throw new AdError('refused', `${this.platform === 'darwin' ? k.combo : k.combo.replace(/\bcmd\b/, 'super')} is refused: it locks, logs out or opens the computer's own controls. desktop_open and desktop_focus open and switch apps`);
    if (!this.obs?.window) throw new AdError('stale', 'read the window first');
    const prev = await this.sameFocus();
    const f = prev.nodes.find((n) => n.states.includes('focused'));
    const plain = !k.mods.some((m) => m !== 'shift');
    if (f && isSecret(f) && !(plain && ['tab', 'escape'].includes(k.key))) throw new AdError('password', 'the focus is in a password field');
    if (prev.pageFocused && ((plain && !['escape', 'pagedown', 'pageup', 'home', 'end', 'up', 'down', 'tab'].includes(k.key)) || k.key === 'return')) throw this.webPage();
    if (['return', 'space'].includes(k.key)) for (const n of prev.nodes) if (/button/.test(n.role) && (n === f || k.key === 'return') && grantsAccess(n.name, prev)) throw new AdError('system_prompt', 'this window asks for a permission: only the user answers that');
    const kind = keyKind(k, prev);
    if (kind) await this.approve(kind, `pressing ${k.combo}`, ctx, k.key === 'return' ? 'Enter' : k.combo);
    try {
      return await this.press(k, prev);
    } catch (e) {
      return this.sentOr(prev, e, k.combo);
    }
  }

  /** Keys land where the focus is NOW: look again, and only go on in the window that was read. */
  async sameFocus() {
    const was = this.obs;
    const obs = this.usable(await this.observe({ windowId: was.window.id }));
    if (obs.window.instance !== was.window.instance) throw new AdError('stale', 'the window changed since it was read');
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
        const d = await this.ok(['scroll', n.ref, '--direction', dir, '--amount', String(Math.min(30, Math.abs(dy || dx))), '--timeout-ms', '3000']);
        return await this.finish(prev, d, { dy, dx, via: 'accessibility' });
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
    const asked = documentAt(want, roots, { platform: this.platform });
    const before = await this.wins();
    const shows = (f) => (w) => !isFiles(w) && namesFile(w.title, f);
    let file = asked;
    let kept = null;
    if (version != null) ({ file, kept } = this.files.replace(asked, documentAt(version, roots, { platform: this.platform }), { open: before.some(shows(asked)) }));
    const how = opener(file, app || null, { platform: this.platform });
    const edited = this.files.opened(file);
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
    if (!w) throw new AdError('no_window', `${quote(path.basename(file))} was handed to ${app ? quote(app) : 'its app'}, but no window came up. Check with desktop_windows; don't open it again at once`);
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
    return { beta: true, version: line(d.version, 20), access: acc, driving: !!this.abort, ...(this.stoppedAt && !this.carryOn(this.stoppedAt) ? { handback: 'you pressed Stop' } : {}), helper: { locked: (await this.locked()) === true } };
  }
}
