// FG1: the Fleet map's data, without the DOM (test/fleetmodel-web.test.ts): the server's GET /api/one/fleet (Kriya One,
// the latest Kriya Host, the joined machines with what they serve) and the panel's two worker lists (S.workers,
// S.hostWorkers.workers) become one fleet: who runs where, on which engine. nodesFor() is the map's rule for how many
// cards: one per machine up to 8; past 8, busy machines and model servers keep theirs, the idle and the offline ones
// fold into one group each (the frozen design, NOTES.md §2). Imports nothing.

/** The five engines the map tells apart: one monochrome mark each (web/icons.js engine-*), the colour is the badge's. */
export const ENGINES = {
  claude: { label: 'Claude', harness: 'Claude Code' },
  codex: { label: 'OpenAI', harness: 'Codex' },
  agy: { label: 'Gemini', harness: 'Antigravity' },
  local: { label: 'Local model', harness: 'Local' },
  task: { label: 'Task job', harness: 'Task job' },
};
/** Kriya One's own node (the workers in its container). */
export const MASTER_ID = '@kriya-one';
export const MAX_NODES = 8;

const isActive = (w) => ['starting', 'working', 'idle'].includes(w.status);

/** A worker's engine: its harness; the open-source engines (OpenCode, Pi, Qwen Code) run a local model; a task job. */
export function engineOf(w) {
  if (w.kind === 'task') return 'task';
  if (w.harness === 'codex' || w.harness === 'agy') return w.harness;
  if (['local', 'opencode', 'pi', 'qwen'].includes(w.harness)) return 'local';
  return 'claude';
}

// x.y.z[-pre]: numbers first, then a pre-release is before its release (0.4.15-dev.2 < 0.4.15).
const parse = (v) => {
  const m = String(v ?? '').trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/);
  return m ? { n: [+m[1], +m[2], +m[3]], pre: m[4] ?? null } : null;
};
/** a < b, for versions; false when either is not one. */
export function verLt(a, b) {
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x.n[i] !== y.n[i]) return x.n[i] < y.n[i];
  if (x.pre === y.pre) return false;
  if (!x.pre) return false;
  if (!y.pre) return true;
  return x.pre.localeCompare(y.pre, undefined, { numeric: true }) < 0;
}
/** The machine's Kriya Host is behind the latest one: the amber ↑ pill. */
export const needsUpdate = (m, latest) => !!m?.hostVersion && !!latest && verLt(m.hostVersion, latest);

// The task in one line, when the server didn't send it (an older server): the brief's first line, marks off, the
// secrets of a known shape masked as the server does (server/taskline.ts).
const SECRETS = [/\bsk-(ant-)?[A-Za-z0-9_-]{16,}/g, /\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, /\bxox[abprs]-[A-Za-z0-9-]{10,}/g, /\bAKIA[0-9A-Z]{16}\b/g, /\bAIza[0-9A-Za-z_-]{30,}/g];
export function taskOf(w) {
  if (w?.taskLine) return w.taskLine;
  const first = String(w?.task ?? '').split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  let t = first.replace(/^(#{1,6}\s+|>\s*|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)/, '').replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim();
  for (const re of SECRETS) t = t.replace(re, '[REDACTED]');
  return t.length > 120 ? `${t.slice(0, 119).trimEnd()}…` : t;
}

/** How long it has been running: "5 m", "1 h 18 m". */
export function dur(ts, now = Date.now()) {
  const t = Date.parse(ts ?? '');
  if (!Number.isFinite(t)) return '';
  const m = Math.max(1, Math.round((now - t) / 60000));
  return m < 60 ? `${m} m` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} m`;
}

const worker = (w, where) => ({ id: w.id, name: w.name, where, engine: engineOf(w), model: w.model || '', effort: w.effort || '', started: w.createdAt ?? null, task: taskOf(w), host: where !== MASTER_ID });

/**
 * The fleet: { master, latestHost, machines, workers, on(id) }. `fleet` is GET /api/one/fleet (null when there is none:
 * the launchpad, or it failed); then the machines are those the host workers name. A host worker on 'master' runs on
 * the machine Kriya One runs on; one on a machine the server didn't list still shows (as online: it reported).
 */
export function buildFleet({ fleet, workers = [], hostWorkers = [] }) {
  const master = { instance: 'assistant', version: '', runsOn: null, runsOnName: null, ...(fleet?.master ?? {}) };
  const machines = (fleet?.machines ?? []).map((m) => ({ ...m, serves: m.serves ?? [] }));
  const known = new Set(machines.map((m) => m.id));
  const host = hostWorkers.filter(isActive);
  for (const w of host) {
    const id = w.machine === 'master' || !w.machine ? master.runsOn ?? 'master' : w.machine;
    if (known.has(id)) continue;
    known.add(id);
    machines.push({ id, name: id === 'master' ? 'this machine' : w.machineLabel || id, os: 'linux', arch: '', hw: null, online: true, lastSeen: null, hostVersion: null, serves: [] });
  }
  const all = [
    ...workers.filter(isActive).map((w) => worker(w, MASTER_ID)),
    ...host.map((w) => worker(w, w.machine === 'master' || !w.machine ? master.runsOn ?? 'master' : w.machine)),
  ];
  const per = new Map();
  for (const w of all) per.set(w.where, [...(per.get(w.where) ?? []), w]);
  return { master, latestHost: fleet?.latestHost ?? null, machines, workers: all, on: (id) => per.get(id) ?? [] };
}

/** The cards to draw, in order (busy, model servers, idle, offline); past MAX_NODES the idle and offline ones fold. */
export function nodesFor(f) {
  const busy = (m) => f.on(m.id).length > 0;
  const server = (m) => m.serves.length > 0;
  const rank = (m) => (busy(m) ? 0 : server(m) ? 1 : m.online ? 2 : 3);
  const sorted = f.machines.map((m, i) => [m, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([m]) => m);
  if (sorted.length <= MAX_NODES) return sorted.map((m) => ({ type: 'machine', id: m.id, m }));
  const idle = sorted.filter((m) => !busy(m) && !server(m) && m.online);
  const off = sorted.filter((m) => !busy(m) && !server(m) && !m.online);
  return [
    ...sorted.filter((m) => busy(m) || server(m)).map((m) => ({ type: 'machine', id: m.id, m })),
    ...(idle.length ? [{ type: 'group', id: 'g-idle', label: `+${idle.length} idle`, members: idle, offline: false }] : []),
    ...(off.length ? [{ type: 'group', id: 'g-off', label: `${off.length} offline`, members: off, offline: true }] : []),
  ];
}

/** A card's engine badges: [{engine, n}], the most first. */
export function engineCounts(ws) {
  const c = new Map();
  for (const w of ws) c.set(w.engine, (c.get(w.engine) ?? 0) + 1);
  return [...c].sort((a, b) => b[1] - a[1]).map(([engine, n]) => ({ engine, n }));
}

const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
/** "10 workers live · 4/5 machines online": the Workers view's line and the Kriya One card's two numbers. */
export function fleetSummary(f) {
  const live = f.workers.length;
  const total = f.machines.length;
  const online = f.machines.filter((m) => m.online).length;
  return { live, online, total, text: `${plural(live, 'worker')} live · ${online}/${total} ${total === 1 ? 'machine' : 'machines'} online` };
}
