#!/usr/bin/env node
// A stand-in for agent-desktop 1.4.1. The envelopes are the released program's own (recorded on a virtual Linux display,
// 24 Dec, and the Mac / Linux prototype reports): list-windows, list-surfaces, snapshot, get, click, type, set-value,
// press, scroll, focus-window, launch, status, and its errors with their dispositions. In a test: `new FakeDesktop()`,
// its exec given to the driver. As a program (the server's tests): state in $AGENT_DESKTOP_HOME/fake.json.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const env = (command, data) => ({ version: '2.7', ok: true, command, data });
export const fail = (command, code, message, disposition = { delivery: 'not_delivered', retry: 'safe' }, details) => ({ version: '2.7', ok: false, command, error: { code, message, ...(details ? { details } : {}), disposition } });

const el = (role, name, extra = {}) => ({ role, name, available_actions: ['Click', 'SetFocus'], bounds: { x: 390, y: 209, width: 500, height: 34 }, ref: true, ...extra });
export const button = (name, x) => el('button', name, x);
export const field = (name, value, x) => el('textfield', name, { available_actions: ['Click', 'SetValue', 'TypeText', 'SetFocus'], value, ...x });
export const text = (name) => ({ role: 'statictext', name });

export const notes = () => ({
  id: 'w-1', app_name: 'Notes', title: 'My notes',
  children: [text('status: ready'), field('Title', '', { states: ['focused'] }), field('Password', undefined, { states: ['secure'] }), field('Body', 'line one\nline two', { bounds: { x: 0, y: 0, width: 500, height: 200 } }), el('checkbox', 'Pin note'), button('Save'), button('Send'), button('Delete note'), el('scrollarea', undefined, { available_actions: ['SetFocus', 'Scroll'] }), ...Array.from({ length: 30 }, (_, i) => text(`Row ${i}`))],
});

export class FakeDesktop {
  constructor(windows = [notes()]) {
    this.windows = windows;
    this.front = windows[0]?.id ?? null;
    this.snap = 0;
    this.refs = {}; // ref → [window id, path]
    this.calls = [];
    this.on = {}; // command → (argv, stdin, window element) => answer | undefined: a test's own behaviour
  }

  win(id = this.front) {
    return this.windows.find((w) => w.id === id);
  }

  at(ref) {
    const r = this.refs[ref];
    const w = r && this.win(r[0]);
    let n = w && { children: w.children };
    for (const i of r?.[1] ?? []) n = n?.children?.[i];
    return n && (n.role !== r[2] || (n.name ?? '') !== r[3]) ? null : n;
  }

  /** What the computer's "open" does: the app of this fake shows the file in a new window, unless a test says otherwise. */
  start = async ({ cmd, args, verbatim }) => {
    const file = args.at(-1).replace(/^"|"$/g, '');
    this.started = [...(this.started ?? []), { cmd, args, verbatim }];
    if (this.onStart) return this.onStart(file);
    const had = this.windows.find((w) => w.file === file);
    if (had) this.front = had.id;
    else this.sheet(file);
    return true;
  };

  sheet(file, title = `${path.basename(file)} — Calc`) {
    const w = { id: `f-${this.windows.length + 1}`, file, app_name: 'Calc', title, children: [button('Bold'), ...Array.from({ length: 30 }, (_, i) => text(`x${i}`))] };
    this.windows.push(w);
    this.front = w.id;
    return w;
  }

  focused(w = this.win()) {
    const find = (l) => { for (const n of l ?? []) { if (n.states?.includes('focused')) return n; const d = find(n.children); if (d) return d; } return null; };
    return find(w?.children);
  }

  /** Commands in one run (its batch, through mcp): each as if alone; it ends at the first that fails. */
  async keys(argv, batch, signal) {
    this.calls.push({ argv, batch: batch.length });
    const results = [];
    for (const c of batch) {
      if (signal?.aborted) break;
      const n = this.calls.length;
      const r = await this.exec(['--headed', c.command, c.args.combo, '--window-id', c.args.window_id], { signal });
      this.calls.length = n;
      results.push({ command: c.command, ok: r.ok, ...(r.ok ? {} : { error: r.error }) });
      if (!r.ok) break;
    }
    return env('batch', { completed_entries: results.length, results });
  }

  exec = async (argv, { stdin = '', signal, batch } = {}) => {
    if (batch) return this.keys(argv, batch, signal);
    this.calls.push({ argv, stdin });
    const headed = argv[0] === '--headed';
    const [cmd, ...rest] = headed ? argv.slice(1) : argv;
    const opt = (k) => (rest.includes(k) ? rest[rest.indexOf(k) + 1] : undefined);
    const own = await this.on[cmd]?.(argv, stdin, signal);
    if (own) return own;
    const done = (extra = {}) => env(cmd, { action: cmd, disposition: { delivery: 'delivered_verified', retry: 'unsafe' }, ...extra });
    const w = this.win(opt('--window-id'));
    const row = (x) => ({ id: x.id, app_name: x.app_name, title: x.title, is_focused: x.id === this.front, minimized: false, visible: true, pid: 7, process_instance: x.instance ?? 'boot:7', accessible: true });
    if (cmd === 'status') return env(cmd, { permissions: { accessibility: { state: this.access ?? 'granted' } }, platform: 'linux', version: '1.4.1' });
    if (cmd === 'list-windows') return env(cmd, this.windows.map(row));
    if (cmd === 'launch') {
      const name = rest[0];
      const x = this.windows.find((y) => y.app_name.toLowerCase() === name.toLowerCase());
      if (!x) return fail(cmd, 'APP_NOT_FOUND', `'${name}' is not an executable, a desktop id or a desktop entry name`);
      this.front = x.id;
      return env(cmd, { app: x.app_name, disposition: { delivery: 'not_delivered', retry: 'safe' }, pid: 7, window: row(x) });
    }
    if (opt('--window-id') && !w) return fail(cmd, 'WINDOW_NOT_FOUND', `No window with id ${opt('--window-id')}`);
    if (cmd === 'list-surfaces') return env(cmd, { pid: 7, surfaces: [...(w.surfaces ?? []), { id: w.id, title: w.title, type: 'window' }] });
    if (cmd === 'focus-window') {
      if (!headed) return fail(cmd, 'POLICY_DENIED', 'focus-window takes key focus', undefined, { effect: 'focus_steal' });
      this.front = w.id;
      return env(cmd, { disposition: { delivery: 'delivered_verified', retry: 'unsafe' }, focused: row(w) });
    }
    if (cmd === 'find') {
      const f = this.focused(w);
      const own = f && { role: f.role, name: f.name ?? null, states: f.states, value: null, ref_id: '@f1:e1' };
      return env(cmd, { matches: own ? [own] : [], truncated: false });
    }
    if (cmd === 'snapshot' && w.large && !rest.includes('--skeleton')) return fail(cmd, 'TREE_TOO_LARGE', 'RefMap serialized to 1236572 bytes');
    if (cmd === 'snapshot') {
      const id = `s${++this.snap}`;
      let e = 0;
      const walk = (n, p) => {
        const { ref, children, ...o } = n;
        if (ref) this.refs[(o.ref_id = `@${id}:e${++e}`)] = [w.id, p, n.role, n.name ?? ''];
        if (o.states?.includes('secure')) delete o.value;
        return { ...o, ...(children ? { children: children.map((c, i) => walk(c, [...p, i])) } : {}) };
      };
      return env(cmd, { app: w.app_name, complete: true, snapshot_id: id, tree: { role: 'window', children: w.children.map((c, i) => walk(c, [i])) }, ref_count: e });
    }
    if (cmd === 'press') {
      if (!headed) return fail(cmd, 'ACTION_FAILED', 'not in front', undefined, { check: 'process_focus' });
      w.pressed = [...(w.pressed ?? []), rest[0]];
      this.onPress?.(rest[0], w);
      return env(cmd, { action: 'press', disposition: { delivery: 'delivered_unverified', retry: 'unsafe' }, steps: [{ label: 'XTEST.press_key', outcome: 'succeeded', verified: false }] });
    }
    const n = this.at(rest[0]);
    if (!n) return fail(cmd, 'STALE_REF', `${rest[0]} not found in current RefMap`);
    if (cmd === 'get') return env(cmd, { property: opt('--property'), ref: rest[0], value: { title: n.name ?? null, states: n.states ?? [], value: n.states?.includes('secure') ? null : n.value ?? null }[opt('--property')] });
    if (cmd === 'click') {
      this.clicked = [...(this.clicked ?? []), n.name];
      if (n.role === 'checkbox') n.states = n.states?.includes('checked') ? [] : ['checked'];
      else this.win().children[0] = text(`status: ${n.name} pressed`);
      return env(cmd, { action: 'click', disposition: { delivery: 'delivered_unverified', retry: 'unsafe' }, effect: 'not_observed' });
    }
    if (cmd === 'set-value') return (n.value = stdin), done();
    if (cmd === 'type') return (n.value = `${n.value ?? ''}${stdin}`), done({ details: { typing: { chunks: 1, echo: 'confirmed' } } });
    if (cmd === 'scroll') return fail(cmd, 'POLICY_DENIED', 'Physical pointer input takes key focus or raises a window', undefined, { effect: 'focus_steal' });
    return fail(cmd, 'INVALID_ARGS', `unrecognized subcommand '${cmd}'`);
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const file = path.join(process.env.AGENT_DESKTOP_HOME, 'fake.json');
  const f = new FakeDesktop();
  const argv = process.argv.slice(2);
  let stdin = '';
  if (argv.includes('--stdin') || argv.includes('mcp')) for await (const c of process.stdin) stdin += c;
  // The driver looks with several programs at the same time: one at a time at the state file. A killed one's lock ends.
  const lock = `${file}.lock`;
  for (const t0 = Date.now(); ; await new Promise((r) => setTimeout(r, 2))) {
    try { fs.mkdirSync(lock); break; } catch { if (Date.now() - t0 > 1000) break; }
  }
  process.on('exit', () => fs.rmSync(lock, { recursive: true, force: true }));
  try { Object.assign(f, JSON.parse(fs.readFileSync(file, 'utf8'))); } catch {}
  if (f.hang === argv.find((a) => a !== '--headed')) { fs.writeFileSync(`${file}.hanging`, String(process.pid)); await new Promise((r) => setTimeout(r, 60_000)); }
  const calls = argv.includes('mcp') ? stdin.trim().split('\n').map((l) => JSON.parse(l)).find((x) => x.id === 2).params.arguments : null;
  const r = await f.exec(argv, calls ? { batch: JSON.parse(calls.commands_json) } : { stdin });
  const { on: _on, exec: _exec, ...keep } = f;
  fs.writeFileSync(file, JSON.stringify({ ...keep, envKeys: Object.keys(process.env) }));
  process.stdout.write(calls ? `${JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} })}\n${JSON.stringify({ jsonrpc: '2.0', id: 2, result: { content: [{ type: 'text', text: JSON.stringify(r) }] } })}\n` : JSON.stringify(r));
}
