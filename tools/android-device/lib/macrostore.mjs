// Where phone macros live (Kriya item 84, docs/PHONE-MACROS.md): the built-in ones in the tool's code
// (tools/android-device/macros/<app>.json, one file per app), the agent's own in the tool's state
// (<state>/macros/<app>.<name>.json, every earlier version kept in <state>/macros/history/), the runner's small
// key-value state (what the OTP relay has seen, the send gates waiting for an approval: <state>/macros/state.json),
// and the log of failed runs (<state>/macros/failures.jsonl, the last 300) so macros can be fixed.
import fs from 'node:fs';
import path from 'node:path';
import { macroId, parseMacro } from './macros.mjs';

export const BUILTIN_DIR = path.resolve(import.meta.dirname, '..', 'macros');
const MAX_FAILURES = 300;

/** The macros in one per-app file {app, package, macros: {name: macro}} → [macro] (app and package filled in). */
export function fromAppFile(j, source) {
  return Object.entries(j.macros ?? {}).map(([name, m]) => ({ app: j.app, package: j.package, ...m, name, source }));
}

export class MacroStore {
  constructor(stateDir, { builtinDir = BUILTIN_DIR } = {}) {
    this.dir = path.join(stateDir, 'macros');
    this.builtinDir = builtinDir;
    fs.mkdirSync(path.join(this.dir, 'history'), { recursive: true, mode: 0o700 });
  }

  builtins() {
    const out = [];
    let files = [];
    try { files = fs.readdirSync(this.builtinDir).filter((f) => f.endsWith('.json')).sort(); } catch {}
    for (const f of files) out.push(...fromAppFile(JSON.parse(fs.readFileSync(path.join(this.builtinDir, f), 'utf8')), 'built-in'));
    return out;
  }

  saved() {
    const out = [];
    for (const f of fs.readdirSync(this.dir).filter((x) => /^[a-z0-9_]+\.[a-z0-9_]+\.json$/.test(x)).sort()) {
      try { out.push({ ...JSON.parse(fs.readFileSync(path.join(this.dir, f), 'utf8')), source: 'saved' }); } catch {}
    }
    return out;
  }

  /** Every macro by id; a saved one shadows the built-in of the same id. */
  all() {
    const m = new Map();
    for (const x of this.builtins()) m.set(macroId(x), x);
    for (const x of this.saved()) m.set(macroId(x), { ...x, shadows: m.has(macroId(x)) });
    return m;
  }

  /** A macro by id ("whatsapp.send_message") or alias ("otp_relay"), checked; null when there is none. */
  get(id) {
    const all = this.all();
    const want = String(id ?? '').trim().toLowerCase();
    const raw = all.get(want) ?? [...all.values()].find((x) => (x.aliases ?? []).includes(want));
    if (!raw) return null;
    return parseMacro(raw, { known: this.ids(all), returnsOf: (t) => this.returnsOf(t, all) });
  }

  ids(all = this.all()) {
    return [...all.keys(), ...[...all.values()].flatMap((x) => x.aliases ?? [])];
  }

  returnsOf(id, all = this.all()) {
    const m = all.get(id) ?? [...all.values()].find((x) => (x.aliases ?? []).includes(id));
    return m ? m.returns ?? [] : null;
  }

  /** Save the agent's macro (a new version; the old one goes to history). A built-in is replaced only with replace. */
  save({ app, name, steps, params, description, package: pkg, returns, replace = false }) {
    const all = this.all();
    const id = `${app}.${name}`;
    const prev = all.get(id);
    if (prev?.source === 'built-in' && !replace) throw new Error(`${id} is built in: give replace: true to save your own version over it (device_macro_show ${id} shows the built-in)`);
    const pkgOf = pkg ?? prev?.package ?? this.builtins().find((x) => x.app === app)?.package;
    const m = parseMacro({ app, name, version: (prev?.version ?? 0) + 1, ...(pkgOf ? { package: pkgOf } : {}), ...(description ? { description } : {}), params: params ?? {}, ...(returns ? { returns } : {}), steps },
      { known: [...this.ids(all), id], returnsOf: (t) => this.returnsOf(t, all) });
    const file = path.join(this.dir, `${id}.json`);
    if (prev?.source === 'saved') fs.copyFileSync(file, path.join(this.dir, 'history', `${id}.v${prev.version}.json`));
    const { source, shadows, ...clean } = m;
    fs.writeFileSync(file, JSON.stringify({ ...clean, savedAt: new Date().toISOString() }, null, 2), { mode: 0o600 });
    return { ...m, replaced: prev?.source ?? null };
  }

  // ---------------------------------------------------------------- the runner's state
  #state() { try { return JSON.parse(fs.readFileSync(path.join(this.dir, 'state.json'), 'utf8')); } catch { return {}; } }
  /** The runner's store: get(key) / set(key, value|null). */
  kv() {
    return {
      get: async (k) => this.#state()[k] ?? null,
      set: async (k, v) => {
        const s = this.#state();
        if (v == null) delete s[k]; else s[k] = v;
        fs.writeFileSync(path.join(this.dir, 'state.json'), JSON.stringify(s), { mode: 0o600 });
      },
    };
  }

  // ---------------------------------------------------------------- failures
  /** Log a run that stopped (no codes or long digit runs in it: they are redacted). */
  logFailure(r, screen = '') {
    const red = (s) => String(s ?? '').replace(/\d{4,}/g, '####');
    const row = { at: new Date().toISOString(), macro: r.macro, version: r.version, status: r.status, step: r.step?.i != null ? r.step.i + 1 : null, stepId: r.step?.id ?? '', what: red(r.step?.what), via: r.step?.via ?? '', reason: red(r.reason), pkg: r.pkg, screen: red(screen).slice(0, 1500), screenshot: r.screenshot ?? null };
    const f = path.join(this.dir, 'failures.jsonl');
    let lines = [];
    try { lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean); } catch {}
    lines.push(JSON.stringify(row));
    fs.writeFileSync(f, `${lines.slice(-MAX_FAILURES).join('\n')}\n`, { mode: 0o600 });
    return row;
  }

  failures(id = null, n = 5) {
    let lines = [];
    try { lines = fs.readFileSync(path.join(this.dir, 'failures.jsonl'), 'utf8').split('\n').filter(Boolean); } catch {}
    return lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((x) => x && (!id || x.macro === id)).slice(-n);
  }
}
