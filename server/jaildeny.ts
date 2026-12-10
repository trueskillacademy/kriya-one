import fs from 'node:fs';
import path from 'node:path';
import { paths, REPO } from './config.ts';

// SB1 (0.4.16): no silent refusals. The command jail's protected set (docker/jail/policy.json: "hide" = no access,
// "protect" = readable, never written, "why" = the plain words for each) as the server needs it: to say why an app's
// log line "Permission denied: '/home/agent/.claude/…'" happened (canvas error page, canvas_show, canvas_check), with
// the same wording kriya-jail prints after a command's error line (jail/explain.go), and to read the jail's log of
// refusals (state/logs/jail.jsonl, "denied" events) for the chat.

interface Rule {
  path: string;
  why: string;
}
export interface ProtectedEntry {
  path: string;
  /** hidden: no access at all; write-protected: readable, never written. */
  kind: 'hidden' | 'write-protected';
  why: string;
}

const policyFile = () => [process.env.KRIYA_JAIL_POLICY, path.join(paths.appRoot, 'jail', 'policy.json'), '/opt/upa/jail/policy.json', path.join(REPO, 'docker', 'jail', 'policy.json')].find((f) => f && fs.existsSync(f))!;

let cache: { file: string; hide: string[]; protect: string[]; why: Rule[]; list: ProtectedEntry[] } | null = null;

/** The homes the policy's ${HOME} stands for: the server's and the session user's (the image's /home/agent). */
const homes = () => [...new Set([process.env.HOME, process.env.UPA_SESSION_HOME, ...(process.env.KRIYA_RUNTIME === 'native' ? [] : ['/home/agent'])].filter((h): h is string => !!h).map((h) => path.resolve(h)))];
// ${CLAUDE_HOME} (0.4.17): Claude Code's home, ~/.claude (a session's own claude-local is inside state/, hidden whole here).
const expand = (p: string) => homes().map((h) => path.resolve(p.replaceAll('${CLAUDE_HOME}', path.join(h, '.claude')).replaceAll('${HOME}', h).replaceAll('${UPA_HOME}', paths.home)));
const within = (p: string, b: string) => b === '/' || p === b || p.startsWith(`${b}/`);

function load() {
  const file = policyFile();
  if (cache?.file === file) return cache;
  const pol = JSON.parse(fs.readFileSync(file, 'utf8')) as { hide?: string[]; protect?: string[]; why?: Record<string, string> };
  const hide = [...new Set((pol.hide ?? []).flatMap(expand))];
  const protect = [...new Set((pol.protect ?? []).flatMap(expand))];
  const why = Object.entries(pol.why ?? {})
    .flatMap(([k, w]) => expand(k).map((p) => ({ path: p, why: w })))
    .sort((a, b) => b.path.length - a.path.length);
  const list: ProtectedEntry[] = [
    ...(pol.hide ?? []).map((p) => ({ path: p, kind: 'hidden' as const, why: pol.why?.[p] ?? '' })),
    ...(pol.protect ?? []).map((p) => ({ path: p, kind: 'write-protected' as const, why: pol.why?.[p] ?? '' })),
  ];
  cache = { file, hide, protect, why, list };
  return cache;
}

/** The protected set as the policy writes it (paths with ${HOME}, ${UPA_HOME}), each with its reason. */
export const protectedSet = (): ProtectedEntry[] => load().list;

/** Why `p` is protected ('' when it isn't). */
export function whyProtected(p: string): string {
  const c = load();
  const q = path.resolve(p);
  if (!c.hide.some((h) => within(q, h)) && !c.protect.some((h) => within(q, h))) return '';
  return c.why.find((w) => within(q, w.path))?.why ?? 'Kriya keeps it from commands';
}

const DENIED = /permission denied|operation not permitted|read-only file system|\bEACCES\b|\bEPERM\b|\bEROFS\b/i;
const PATHS = /(?:^|[\s'"`‘“([=:])(\/[^\s'"`’”:,;()[\]{}]+)/g;
const READING = /(^|\s)(cat|head|tail|less|more|grep|ls|stat|file|du|find|wc|sort|diff|cmp|source|\.):|cannot open .* for reading|cannot access|cannot read|opendir|for reading|reading /i;

function candidates(line: string): string[] {
  return [...line.matchAll(PATHS)].map((m) => path.resolve(m[1]!.replace(/\.+$/, ''))).filter((p) => p !== '/' && !p.startsWith('/proc/') && !p.startsWith('/dev/'));
}

/** kriya-jail's plain-words line for an error line that names a refused path (jail/explain.go explainLine), or ''. */
/** Expected, harmless refusals (as jail/explain.go quiet): Claude Code's bash writing its shell snapshot into the
 *  session's folder under Kriya's state, refused before 0.4.16 too; saying it would alert the user every session. */
const quiet = (p: string) => p.includes('/shell-snapshots/');

export function explainLine(line: string): string {
  if (!DENIED.test(line) || line.startsWith('kriya-jail: ')) return '';
  const ps = candidates(line);
  const all = [...line.matchAll(PATHS)].map((m) => m[1]!);
  const kernelLast = /^\/(proc|dev)\//.test(all.at(-1) ?? ''); // another user's process, a device: not the jail (explain.go kernelLast)
  const p = ps.find((x) => whyProtected(x)) ?? (kernelLast ? undefined : ps.at(-1));
  if (!p || quiet(p)) return '';
  const verb = READING.test(line) ? 'reading' : 'writing to';
  const why = whyProtected(p);
  if (why) return `kriya-jail: ${verb} ${p} was blocked: it's protected (${why}). Commands may read and write anywhere else in the container: use your folder, /shared, $APP_DATA, /tmp or $HOME.`;
  return `kriya-jail: ${verb} ${p} was refused by file permissions (it belongs to another user, such as root or Kriya's server), not by the jail. Commands may write anywhere their user can: your folder, /shared, $APP_DATA, /tmp or $HOME.`;
}

/** A log's text with kriya-jail's line after each refusal it can explain (once per path; lines it already has kept). */
export function explainText(text: string): string {
  const said = new Set(text.split('\n').filter((l) => l.startsWith('kriya-jail: ')));
  const out: string[] = [];
  for (const line of text.split('\n')) {
    out.push(line);
    const x = explainLine(line);
    if (x && !said.has(x)) {
      said.add(x);
      out.push(x);
    }
  }
  return out.join('\n');
}

// ---------------------------------------------------------------- the jail's log of refusals → the chat

export interface Denial {
  at: string;
  path: string;
  why?: string;
  session?: string;
  message: string;
}

/** The "denied" file events in jail.jsonl from byte `from` on, and where the file ends. */
export function readDenials(file: string, from: number): { denials: Denial[]; end: number } {
  let st: fs.Stats;
  try {
    st = fs.statSync(file);
  } catch {
    return { denials: [], end: 0 };
  }
  const start = st.size < from ? 0 : from; // rotated or cut: from the top
  if (st.size === start) return { denials: [], end: start };
  const fd = fs.openSync(file, 'r');
  try {
    const len = Math.min(st.size - start, 1 << 20);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, st.size - len);
    const denials: Denial[] = [];
    for (const l of buf.toString('utf8').split('\n')) {
      try {
        const j = JSON.parse(l);
        if (j.event === 'denied' && j.kind === 'file' && typeof j.path === 'string') denials.push({ at: String(j.at ?? ''), path: j.path, why: j.why, session: j.session, message: String(j.message ?? '') });
      } catch {
        /* a partial or foreign line */
      }
    }
    return { denials, end: st.size };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Watch the jail's log: each refusal of a protected path a command met is one chat event the user sees (at most one
 * per path every 10 minutes). The assistant got the same words in its command's output.
 */
export function watchDenials(post: (text: string, d: Denial) => void, file = path.join(paths.logs, 'jail.jsonl'), everyMs = 5000): () => void {
  let pos = (() => {
    try {
      return fs.statSync(file).size;
    } catch {
      return 0;
    }
  })();
  const last = new Map<string, number>();
  const tick = () => {
    const r = readDenials(file, pos);
    pos = r.end;
    for (const d of r.denials) {
      if (!d.why || quiet(d.path)) continue;
      const now = Date.now();
      if ((last.get(d.path) ?? 0) > now - 10 * 60_000) continue;
      last.set(d.path, now);
      post(`Command jail: a command${d.session ? ` of ${d.session}` : ''} tried to use ${d.path} and was blocked: it's protected (${d.why}).`, d);
    }
  };
  const t = setInterval(tick, everyMs);
  t.unref();
  return () => clearInterval(t);
}
