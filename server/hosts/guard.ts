// HS1 · the guard for host workers on machines joined with Kriya Host (host/sandbox*.go does the sandboxing there).
// Each joined machine has guard settings (Settings → Devices → Machines → Guard), kept on its record:
//   - on by default: the job folder read-write, the harness and its runtime read-only, a private tmp, the rest hidden;
//   - the owner's read-write and read-only folders ("~": the whole home), and folders blocked on top of the key files;
//   - "Allow everything" (allowAll): every folder, minus the key files (KEY_FILES_TEXT); confirmed with a warning, a
//     red badge on the machine;
//   - the founder's decisions of 9 Dec 2026, "open by default, hide only real secrets": no network setting (workers
//     have the machine's full network), Docker always (no approval; with it a worker can reach everything on the
//     machine, the key files too: DOCKER_NOTE), commands not limited; the guard limits files only;
//   - "Run unguarded" (unguarded): host workers there run with no guard at all, only by the owner's explicit choice
//     (the machine can't guard: native Windows, no bubblewrap or Landlock, an older Kriya Host).
//   - "Guard pending" (pending): a machine joined before the guard existed (0.4.11), with an older Kriya Host: its host
//     workers keep running unguarded, a yellow badge says so, and "Update Kriya Host" updates it there; once it reports
//     the guard, the guard is on by itself (hostlink.settleGuard). Machines joined from 0.4.11 on start guard-required.
// policyFor() turns the settings into what Kriya Host gets with each start (`guard`), or refuses to start a worker the
// machine can't guard. A brief can ask for more folders (machine_folders, "~" for the home): one approval (extraFolders).
// What the guard denied (Kriya Host's guard log, and denials in the worker's output) is shown on the worker's page.

export type GuardSettings = {
  allowAll: boolean;
  rw: string[];
  ro: string[];
  blocked: string[];
  unguarded: boolean;
  updatedAt: string | null;
  // The rollout (hostlink.ts migrateGuard): joined before the guard, still waiting for a Kriya Host that has it.
  pending?: true;
};

/** What a machine reports (host/sandbox.go GuardInfo). Absent: an older Kriya Host, which can't guard. */
export type GuardCaps = { available: boolean; backend: 'bwrap' | 'landlock' | 'seatbelt' | null; reason: string; hint: string; landlockAbi: number | null; bwrap: string; wsl: boolean; blocked: string[] };

/**
 * What Kriya Host gets with a start (host/sandbox.go GuardPolicy). network "full" and docker true are always sent for
 * a Kriya Host older than 0.4.17-dev.4 (it read no network as "model only" and kept Docker blocked without docker);
 * a newer one ignores both.
 */
export type GuardPolicy = { mode: 'guard' | 'unguarded'; allowAll?: boolean; rw?: string[]; ro?: string[]; blocked?: string[]; network?: 'full'; docker?: true; github?: { kriya?: boolean } };

/** A folder a brief asks for on the machine (spawn_host_worker machine_folders). */
export type FolderAsk = { path: string; access: 'rw' | 'ro' };

export type GuardEvent = { at: string; kind: 'file' | 'network' | 'start' | 'unguarded' | 'error'; text: string };

export const DEFAULT_GUARD: GuardSettings = { allowAll: false, rw: [], ro: [], blocked: [], unguarded: false, updatedAt: null };
// A machine joined from now on: guard on, the job folder only (the network was a setting until 9 Dec 2026).
export const JOIN_GUARD: GuardSettings = { ...DEFAULT_GUARD };

/** The key files: hidden from every guarded worker, even inside a folder it was given (host/sandbox.go keyFiles). */
export const KEY_FILES_TEXT = 'SSH and GPG keys, Claude Code’s sign-in, git’s sign-ins, Kriya’s own keys and tokens, browser profiles, cloud credentials, password stores';
/** The founder's words on Docker (9 Dec 2026, 08:54): open, no switch, the trade-off said plainly. */
export const DOCKER_NOTE = 'With Docker, workers can reach everything on this machine, including the hidden key files (Docker can do what root can).'; // native-copy: allow (Docker installed on a joined machine)

export const ALLOW_ALL_WARNING =
  `Allow everything gives host workers on this machine every folder its user can open, read and write, except the key files (${KEY_FILES_TEXT}). A worker that goes wrong, or is talked into it by what it reads, can change or delete any of it.`;
export const UNGUARDED_WARNING = 'Run unguarded lets host workers on this machine do anything its user can: no folder limits, no hidden key files. Only for a machine you would hand to the worker anyway.';

const MAX_FOLDERS = 50;
// An absolute path (POSIX or Windows) or one under the home (~/…); no "..", no control characters.
const PATH_RE = /^(~(\/[^\0\n\r]*)?|\/[^\0\n\r]*|[A-Za-z]:[\\/][^\0\n\r]*)$/;

export function cleanPath(p: unknown): string | null {
  if (typeof p !== 'string') return null;
  let s = p.trim().replace(/\\/g, '/');
  if (!s || s.length > 400 || !PATH_RE.test(s)) return null;
  if (s.split('/').some((x) => x === '..')) return null;
  s = s.replace(/\/{2,}/g, '/');
  if (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1);
  return s;
}

const cleanList = (v: unknown) => [...new Set((Array.isArray(v) ? v : []).map(cleanPath).filter((p): p is string => !!p))].slice(0, MAX_FOLDERS);

/** Settings as stored (older records have none: the defaults). */
export function cleanGuard(raw: any): GuardSettings {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_GUARD };
  return {
    allowAll: raw.allowAll === true,
    rw: cleanList(raw.rw),
    ro: cleanList(raw.ro),
    blocked: cleanList(raw.blocked),
    unguarded: raw.unguarded === true,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt.slice(0, 40) : null,
    ...(raw.pending === true ? { pending: true as const } : {}),
  };
}

/** A change from Settings, checked; the confirms for allow-all and unguarded are the UI's, the flags must be explicit. */
export function applyGuard(cur: GuardSettings, b: any): GuardSettings {
  const next = { ...cur };
  const bad: string[] = [];
  for (const k of ['rw', 'ro', 'blocked'] as const) {
    if (b?.[k] === undefined) continue;
    if (!Array.isArray(b[k])) throw new Error(`${k} is a list of folders`);
    for (const p of b[k]) if (!cleanPath(p)) bad.push(String(p));
    next[k] = cleanList(b[k]);
  }
  if (bad.length) throw new Error(`not a folder path: ${bad.slice(0, 3).join(', ')} (absolute, or ~/… under the home; no "..")`);
  // (b.network: an older page's; there is no network setting any more, ignored.)
  if (b?.allowAll !== undefined) next.allowAll = b.allowAll === true;
  if (b?.unguarded !== undefined) next.unguarded = b.unguarded === true;
  // "Require the guard now": the owner ends the rollout's grace; only the migration ever sets it.
  if (b?.pending === false) delete next.pending;
  const both = next.rw.filter((p) => next.ro.includes(p));
  if (both.length) throw new Error(`${both[0]} is both read-write and read-only`);
  next.updatedAt = new Date().toISOString();
  return next;
}

export function cleanGuardCaps(raw: any): GuardCaps | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const s = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : '');
  return {
    available: raw.available === true,
    backend: (['bwrap', 'landlock', 'seatbelt'] as const).includes(raw.backend) ? raw.backend : null,
    reason: s(raw.reason, 400),
    hint: s(raw.hint, 600),
    landlockAbi: Number.isInteger(raw.landlockAbi) ? raw.landlockAbi : null,
    bwrap: s(raw.bwrap, 20),
    wsl: raw.wsl === true,
    blocked: Array.isArray(raw.blocked) ? raw.blocked.slice(0, 80).map((x: unknown) => s(x, 200)).filter(Boolean) : [],
  };
}

/**
 * KH1: the oldest Kriya Host each risky feature is safe with. The guard on bubblewrap (Debian, Fedora, Arch, …) stopped
 * every job before it ran in Kriya Host 0.4.12 (the 0.4.13 hotfix): an older Kriya Host there is refused guarded jobs
 * with a clear message, and Settings → Machines warns about it, until it is updated.
 */
export const MIN_HOST_VERSION = { bwrapGuard: '0.4.13' } as const;
/** The lowest of them: below it, a machine's row warns. */
export const MIN_HOST = MIN_HOST_VERSION.bwrapGuard;

/** -1, 0 or 1 for x.y.z versions (a -suffix is ignored); null when either isn't one (e.g. "dev"). */
export function cmpVersion(a: string | null | undefined, b: string | null | undefined): -1 | 0 | 1 | null {
  const p = (v: string | null | undefined) => (typeof v === 'string' && /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(v) ? v.split('-')[0]!.split('.').map(Number) : null);
  const x = p(a);
  const y = p(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! > y[i]! ? 1 : -1;
  return 0;
}

const BACKEND_LABEL = { bwrap: 'bubblewrap + seccomp', landlock: 'Landlock + seccomp', seatbelt: 'Seatbelt' } as const;

/** The machine's guard as the Machines card and list_machines show it: state, badge, one line. */
export function guardStatus(m: { label: string; caps?: { guard?: GuardCaps } | null; guard?: GuardSettings | null; info?: { os?: string; version?: string } | null }) {
  const g = cleanGuard(m.guard);
  const caps = m.caps?.guard;
  const backend = caps?.available ? caps.backend : null;
  if (g.unguarded) return { state: 'unguarded' as const, badge: 'red' as const, label: 'Unguarded', line: `Host workers on ${m.label} run unguarded (the owner’s choice).`, backend, settings: g, caps: caps ?? null };
  if (g.pending && !caps?.available) {
    const why = !caps ? `${m.label} runs an older Kriya Host without the guard` : `${m.label}’s Kriya Host can’t guard here yet (${caps.reason || 'no sandbox'})`;
    return { state: 'pending' as const, badge: 'yellow' as const, label: 'Guard pending: update Kriya Host', line: `${why}: its host workers keep running unguarded, as before, until you update Kriya Host there; the guard then turns on by itself.`, backend: null, settings: g, caps: caps ?? null };
  }
  if (!caps?.available) {
    const why = !caps ? `${m.label} runs an older Kriya Host without the guard: update Kriya Host there` : caps.reason || 'no sandbox here';
    return { state: 'unavailable' as const, badge: 'amber' as const, label: 'Guard unavailable', line: `${why}. Host workers can’t start there until it can guard them, or you choose “Run unguarded”.`, backend: null, settings: g, caps: caps ?? null };
  }
  const how = BACKEND_LABEL[caps.backend!] ?? caps.backend;
  if (caps.backend === 'bwrap' && cmpVersion(m.info?.version, MIN_HOST_VERSION.bwrapGuard) === -1) {
    const why = `Kriya Host ${m.info!.version} on ${m.label} is too old for the guard on bubblewrap (it needs ${MIN_HOST_VERSION.bwrapGuard} or newer): update Kriya Host there (Settings → Devices → Machines → Update now)`;
    return { state: 'outdated' as const, badge: 'amber' as const, label: 'Update Kriya Host', line: `${why}. Guarded host workers are refused there until then.`, backend, settings: g, caps };
  }
  if (g.allowAll) return { state: 'allow-all' as const, badge: 'red' as const, label: 'Allow everything', line: `Guarded (${how}): every folder except the key files.`, backend, settings: g, caps };
  const extra = g.rw.length + g.ro.length;
  const home = g.rw.includes('~') ? ', the home folder among them' : '';
  return { state: 'guarded' as const, badge: 'ok' as const, label: 'Guarded', line: `Guarded (${how}): the job folder${extra ? ` and ${extra} more folder${extra > 1 ? 's' : ''}${home}` : ' only'}; the key files hidden.`, backend, settings: g, caps };
}

/** Whether a folder asked for is already within what the machine allows (no approval needed then). */
export function folderAllowed(g: GuardSettings, f: FolderAsk) {
  if (g.allowAll) return true;
  const under = (p: string, d: string) => p === d || p.startsWith(d.endsWith('/') ? d : d + '/');
  if (g.rw.some((d) => under(f.path, d))) return true;
  return f.access === 'ro' && g.ro.some((d) => under(f.path, d));
}

/** The folders of a brief (machine_folders), checked; [] when none. */
export function cleanFolderAsks(raw: unknown): FolderAsk[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new Error('machine_folders is a list of { path, access: "rw" | "ro" }');
  if (raw.length > 5) throw new Error('at most 5 machine_folders');
  return raw.map((x: any) => {
    const p = cleanPath(typeof x === 'string' ? x : x?.path);
    if (!p) throw new Error(`machine_folders: "${typeof x === 'string' ? x : x?.path}" is not an absolute folder path (or ~/…)`);
    const access = (typeof x === 'object' && x?.access === 'ro') ? 'ro' : 'rw';
    return { path: p, access };
  });
}

/** The folders that need the user's approval (not already allowed on the machine). */
export const extraFolders = (g: GuardSettings | null | undefined, asks: FolderAsk[]) => asks.filter((f) => !folderAllowed(cleanGuard(g), f));

/**
 * What Kriya Host gets with a start on this machine: the policy, or an Error when it can't run a worker there now (the
 * guard unavailable and the owner hasn't chosen "Run unguarded"). `asks`: the folders the approved brief added.
 */
export function policyFor(m: Parameters<typeof guardStatus>[0], asks: FolderAsk[] = []): GuardPolicy {
  const st = guardStatus(m);
  if (st.state === 'unguarded' || st.state === 'pending') return { mode: 'unguarded' };
  if (st.state === 'unavailable') throw new Error(`the guard is unavailable on ${m.label}: ${st.line}`);
  if (st.state === 'outdated') throw new Error(st.line);
  const g = st.settings;
  const rw = [...g.rw, ...asks.filter((f) => f.access === 'rw').map((f) => f.path)];
  const ro = [...g.ro, ...asks.filter((f) => f.access === 'ro').map((f) => f.path)];
  // network / docker: for an older Kriya Host (see GuardPolicy).
  return { mode: 'guard', ...(g.allowAll ? { allowAll: true } : {}), rw: [...new Set(rw)], ro: [...new Set(ro)], blocked: g.blocked, network: 'full', docker: true };
}

/** HS1b: the line in a worker's brief about its machine's guard: what it is, and how to ask for more. */
export function guardBriefLine(st: ReturnType<typeof guardStatus>): string {
  if (st.state === 'unguarded' || st.state === 'pending' || st.state === 'unavailable') return '';
  return `- You run inside this machine's Kriya guard (${st.line}) It limits files only: any command, the full network and Docker are yours. Outside the folders it gives you, files read as "Permission denied" or "No such file"; the key files (${KEY_FILES_TEXT}) stay hidden even inside them. That is the guard, not a fault: if the task needs another folder on this machine, ask_master naming it (machine_folders; "~" is the whole home minus the key files): the master briefs you again with it and the user approves it once.`; // native-copy: allow (Docker on a joined Kriya Host machine)
}

// ---------------------------------------------------------------- what was denied

const DENIED_RE = /(permission denied|operation not permitted|read-only file system|\bEACCES\b|\bEPERM\b|\bEROFS\b|kriya guard: .* is not allowed|sandbox.*deny)/i;

/** Denials in a worker's output (best effort: the lines with EACCES, EPERM, EROFS or the proxy's refusal). */
export function deniedFromText(text: string, max = 20): string[] {
  const out: string[] = [];
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const l = raw.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trim();
    if (l && l.length < 400 && DENIED_RE.test(l) && !out.includes(l)) out.push(l);
    if (out.length >= max) break;
  }
  return out;
}

/** Kriya Host's guard log (op guardlog) as events for the worker's page: newest last, at most `max`. */
export function guardEvents(log: any, screen = '', max = 50): GuardEvent[] {
  const evs: GuardEvent[] = [];
  for (const e of Array.isArray(log?.events) ? log.events : []) {
    const at = typeof e?.at === 'string' ? e.at : '';
    // (A Kriya Host older than 0.4.17-dev.4 limited the network.)
    if (e?.event === 'denied' && e.kind === 'network') evs.push({ at, kind: 'network', text: `network: ${String(e.host ?? '?').slice(0, 200)} refused by an older Kriya Host’s guard: update Kriya Host there` });
    else if (e?.event === 'denied') evs.push({ at, kind: 'file', text: String(e.line ?? '').slice(0, 300) });
    else if (e?.event === 'start') evs.push({ at, kind: 'start', text: `guarded by ${BACKEND_LABEL[e.backend as keyof typeof BACKEND_LABEL] ?? e.backend}${e.allowAll ? ', allow everything' : ''}` });
    else if (e?.event === 'unguarded') evs.push({ at, kind: 'unguarded', text: 'ran unguarded (the owner’s choice)' });
    else if (e?.event === 'error') evs.push({ at, kind: 'error', text: `guard error: ${String(e.error ?? '').slice(0, 300)}` });
  }
  const seen = new Set(evs.filter((e) => e.kind === 'file').map((e) => e.text));
  for (const l of deniedFromText(screen)) if (!seen.has(l)) evs.push({ at: '', kind: 'file', text: l });
  return evs.slice(-max);
}

/** HS1b: for get_host_worker, when the guard refused something: that it was the guard, and how to get the exception. */
export function guardHint(evs: GuardEvent[]): string | null {
  if (!evs.some((e) => e.kind === 'network' || e.kind === 'file')) return null;
  return `The machine’s Kriya guard refused what is listed here, not a fault of the worker. To give it a folder, brief a worker again with machine_folders [{path, access}] ("~" for the whole home); the user approves that brief once. The key files (${KEY_FILES_TEXT}) are never given. The machine’s own settings: Settings → Devices → Machines → Guard.`;
}
