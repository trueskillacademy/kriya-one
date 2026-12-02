import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import { workApi } from './localwork.ts';
import { config, paths, platformSecret } from './config.ts';
import { DEFAULT_TZ, validTimeZone } from './cron.ts';
import type { Trigger } from './automations.ts';

// The event triggers of automations (automations.ts) that are looked at on a timer: a file landing in a folder, the
// task board, a web page, an email rule. Each poll gets the automation's triggerState to remember what it saw, and
// returns the events (payloads) to fire; the first poll only takes stock, so nothing that was already there fires.
// Webhooks, clicker buttons and phrases are pushed (automations.ts). Calendar: an extension point, see CALENDAR_NOTE.

export class TriggerError extends Error {}

export const POLLED: string[] = ['file', 'board', 'page', 'email'];
/** How often a trigger without its own interval_min is looked at. */
export const POLL_MS: Record<string, number> = { file: 20_000, board: 60_000 };

export const CALENDAR_NOTE =
  'calendar triggers have no calendar source yet: docs/AUTOMATIONS.md § Calendar says how to add one (a poll in server/autotriggers.ts that returns events, e.g. "starts in 15 min"). Until then use a schedule.';

const tz = () => (process.env.TZ && validTimeZone(process.env.TZ) ? process.env.TZ : DEFAULT_TZ);

export function checkRegex(src: string) {
  try {
    new RegExp(src, 'i');
  } catch {
    throw new TriggerError(`"${src}" is not a valid pattern`);
  }
  if (src.length > 300) throw new TriggerError('a pattern of at most 300 characters');
}

// ---------------------------------------------------------------- files

/** A folder to watch: inside the shared folder (/shared) or the agent's own data. Relative = under /shared. */
export function checkWatchFolder(folder: string): string {
  if (!folder) throw new TriggerError('trigger.folder: the folder to watch, e.g. /shared/Inbox');
  const roots = [config.sharedDir, paths.home].filter(Boolean).map((r) => path.resolve(r));
  const abs = path.isAbsolute(folder) ? path.resolve(folder) : config.sharedDir ? path.resolve(config.sharedDir, folder) : '';
  if (!abs || !roots.some((r) => abs === r || abs.startsWith(r + path.sep))) throw new TriggerError(`watch a folder in the shared folder${config.sharedDir ? ` (${config.sharedDir})` : ''} or your data folder`);
  return abs;
}

/** A glob (*, ?, **) as a RegExp over paths relative to the watched folder. */
export function globRe(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      i++;
      if (glob[i + 1] === '/') (i++, (re += '(?:.*/)?'));
      else re += '.*';
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, 'i');
}

function listFiles(root: string, deep: boolean): Map<string, number> {
  const out = new Map<string, number>();
  const walk = (dir: string, rel: string, depth: number) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.size >= 5000 || e.name.startsWith('.')) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory() && deep && depth < 8) walk(path.join(dir, e.name), r, depth + 1);
      else if (e.isFile()) {
        try {
          out.set(r, fs.statSync(path.join(dir, e.name)).size);
        } catch {}
      }
    }
  };
  walk(root, '', 0);
  return out;
}

/** New files matching the glob, once their size held still for one poll (so a file still being copied waits). */
export function pollFiles(t: { folder: string; glob: string }, st: Record<string, any>) {
  const re = globRe(t.glob);
  const now = new Map([...listFiles(t.folder, t.glob.includes('/'))].filter(([r]) => re.test(r)));
  if (!st.seen) {
    st.seen = [...now.keys()];
    st.pending = {};
    return [];
  }
  const seen = new Set<string>(st.seen);
  const pending: Record<string, number> = st.pending ?? {};
  const events = [];
  for (const [rel, size] of now) {
    if (seen.has(rel)) continue;
    if (pending[rel] === size) {
      events.push({ path: path.join(t.folder, rel), name: path.basename(rel), size, summary: `New file ${path.join(t.folder, rel)}` });
      seen.add(rel);
      delete pending[rel];
    } else pending[rel] = size;
  }
  // A file that went away and comes back with the same name is new again.
  st.seen = [...seen].filter((r) => now.has(r));
  st.pending = Object.fromEntries(Object.entries(pending).filter(([r]) => now.has(r)));
  return events;
}

// ---------------------------------------------------------------- the task board

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: tz() }).format(new Date());

export async function pollBoard(t: { event: string; column?: string; assignee?: string }, st: Record<string, any>, at = Date.now()) {
  const r = await workApi('GET', '/board');
  const me = r.me ?? {};
  const cards: any[] = r.cards ?? [];
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: tz() }).format(new Date(at)) || today();
  const overdue = (c: any) => !!c.due && c.due < day && c.status !== 'done';
  const first = !st.cards;
  const before: Record<string, { status: string; assignee: string | null }> = st.cards ?? {};
  st.cards = Object.fromEntries(cards.map((c) => [c.id, { status: c.status, assignee: c.assignee ?? null }]));
  const flagged = new Set<string>(st.overdue ?? []);
  if (first) {
    st.overdue = cards.filter(overdue).map((c) => c.id);
    return [];
  }
  const who = (t.assignee ?? 'me').toLowerCase();
  const isTarget = (c: any) => (who === 'any' ? !!c.assignee : who === 'me' ? c.assignee === me.id : [c.assigneeName, c.assigneeLogin].some((x) => String(x ?? '').toLowerCase() === who));
  const col = (t.column ?? '').toLowerCase();
  const payload = (c: any, event: string) => ({ event, card: c.id, title: c.title, status: c.statusLabel ?? c.status, assignee: c.assigneeName ?? null, due: c.due ?? null, summary: `Card ${c.id} "${c.title}" ${event === 'overdue' ? `is overdue (due ${c.due})` : event === 'moved' ? `moved to ${c.statusLabel ?? c.status}` : `was assigned to ${c.assigneeName ?? 'you'}`}` });
  const events = [];
  for (const c of cards) {
    const was = before[c.id];
    if (t.event === 'assigned' && (was?.assignee ?? null) !== (c.assignee ?? null) && isTarget(c)) events.push(payload(c, 'assigned'));
    if (t.event === 'moved' && was && was.status !== c.status && (String(c.status).toLowerCase() === col || String(c.statusLabel ?? '').toLowerCase() === col)) events.push(payload(c, 'moved'));
    if (t.event === 'overdue' && overdue(c) && !flagged.has(c.id)) {
      events.push(payload(c, 'overdue'));
      flagged.add(c.id);
    }
  }
  st.overdue = [...flagged].filter((id) => cards.some((c) => c.id === id && overdue(c)));
  return events;
}

// ---------------------------------------------------------------- web pages

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : (ENTITIES[e.toLowerCase()] ?? m)));

export function htmlText(html: string): string {
  return decode(
    html
      .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The text of the first element matching a simple selector: tag, #id, .class, [attr=value] and combinations of them
 * (div.price, span#gold, td[data-k="x"]). Descendant chains ("a b") use the last part. Enough to watch one value.
 */
export function selectText(html: string, selector: string): string | null {
  const sel = selector.trim().split(/\s+/).at(-1)!;
  const m = sel.match(/^([a-zA-Z][\w-]*)?((?:[#.][\w-]+|\[[^\]]+\])*)$/);
  if (!m) throw new TriggerError(`selector "${selector}" is not supported: use tag, #id, .class or [attr=value]`);
  const tag = m[1]?.toLowerCase();
  const parts = [...(m[2] ?? '').matchAll(/([#.])([\w-]+)|\[([\w-]+)(?:=["']?([^"'\]]*)["']?)?\]/g)];
  const attr = (attrs: string, name: string) => attrs.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'))?.slice(1).find((x) => x !== undefined) ?? (new RegExp(`(?:^|\\s)${name}(?:\\s|$)`, 'i').test(attrs) ? '' : null);
  const open = /<([a-zA-Z][\w-]*)(\s[^>]*)?>/g;
  let o: RegExpExecArray | null;
  while ((o = open.exec(html))) {
    const name = o[1].toLowerCase();
    const attrs = o[2] ?? '';
    if (tag && name !== tag) continue;
    const ok = parts.every((p) => {
      if (p[1] === '#') return attr(attrs, 'id') === p[2];
      if (p[1] === '.') return (attr(attrs, 'class') ?? '').split(/\s+/).includes(p[2]);
      const v = attr(attrs, p[3]);
      return p[4] === undefined ? v !== null : v === p[4];
    });
    if (!ok) continue;
    // Its end: the matching close tag, counting nested ones of the same name.
    const tagRe = new RegExp(`<(/?)${name}\\b[^>]*>`, 'gi');
    tagRe.lastIndex = o.index + o[0].length;
    let depth = 1;
    let t: RegExpExecArray | null;
    while ((t = tagRe.exec(html))) {
      depth += t[1] ? -1 : 1;
      if (!depth) return htmlText(html.slice(o.index + o[0].length, t.index));
    }
    return htmlText(html.slice(o.index + o[0].length));
  }
  return null;
}

/** The first number in a text: "₹ 1,23,456.78" → 123456.78. */
export function firstNumber(s: string): number | null {
  const m = s.match(/-?\d[\d,]*(?:\.\d+)?/);
  if (!m) return null;
  const n = Number(m[0].replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

export async function pollPage(t: { url: string; selector?: string; match?: string; threshold_pct?: number }, st: Record<string, any>) {
  const r = await fetch(t.url, { headers: { 'user-agent': 'Mozilla/5.0 (Kriya automation; page watch)', accept: 'text/html,*/*' }, signal: AbortSignal.timeout(20_000), redirect: 'follow' });
  if (!r.ok) throw new TriggerError(`${t.url} answered HTTP ${r.status}`);
  const html = (await r.text()).slice(0, 3_000_000);
  let value = t.selector ? selectText(html, t.selector) : htmlText(html);
  if (value === null) throw new TriggerError(`nothing on the page matches ${t.selector}`);
  if (t.match) {
    const m = value.match(new RegExp(t.match, 'i'));
    value = m ? (m[1] ?? m[0]) : '';
  }
  value = value.slice(0, 2000);
  const num = firstNumber(value);
  const first = st.value === undefined;
  const before: string = st.value;
  st.value = value;
  st.checkedAt = new Date().toISOString();
  if (first) {
    st.baseline = num;
    return [];
  }
  if (t.threshold_pct) {
    if (num === null || st.baseline === null || st.baseline === undefined || st.baseline === 0) {
      if (st.baseline === null || st.baseline === undefined) st.baseline = num;
      return [];
    }
    const pct = ((num - st.baseline) / Math.abs(st.baseline)) * 100;
    if (Math.abs(pct) < t.threshold_pct) return [];
    const from = st.baseline;
    st.baseline = num;
    const p = Math.round(pct * 100) / 100;
    return [{ url: t.url, before: from, after: num, change_pct: p, summary: `${t.url}: ${from} → ${num} (${p > 0 ? '+' : ''}${p}%)` }];
  }
  if (value === before) return [];
  st.baseline = num;
  const change_pct = num !== null && firstNumber(before ?? '') ? Math.round(((num - firstNumber(before)!) / Math.abs(firstNumber(before)!)) * 10_000) / 100 : null;
  return [{ url: t.url, before: before.slice(0, 500), after: value.slice(0, 500), change_pct, summary: `${t.url} changed: "${before.slice(0, 80)}" → "${value.slice(0, 80)}"` }];
}

// ---------------------------------------------------------------- email (opt-in, IMAP)

/**
 * IMAP settings from the agent's secrets (launchpad: the agent's Secrets): UPA_IMAP_HOST, UPA_IMAP_USER,
 * UPA_IMAP_PASSWORD (for Gmail, an app password), optional UPA_IMAP_PORT (993) and UPA_IMAP_TLS=0 for a plain local
 * server. Names starting UPA_ never reach a Claude session (safeenv.ts); the password is only sent to the server.
 */
export function imapSettings() {
  const host = platformSecret('UPA_IMAP_HOST');
  const user = platformSecret('UPA_IMAP_USER');
  const password = platformSecret('UPA_IMAP_PASSWORD');
  if (!host || !user || !password) return null;
  const secure = platformSecret('UPA_IMAP_TLS') !== '0';
  return { host, user, password, secure, port: Number(platformSecret('UPA_IMAP_PORT')) || (secure ? 993 : 143) };
}
export const imapConfigured = () => !!imapSettings();

const q = (s: string) => `"${s.replace(/[\\"]/g, (c) => `\\${c}`).replace(/[\r\n]/g, ' ')}"`;

/** A minimal IMAP conversation: LOGIN, EXAMINE (read-only), UID SEARCH, header FETCH, LOGOUT. */
export class Imap {
  private sock!: net.Socket;
  private buf = '';
  private n = 0;
  private waiting: ((line: string) => void) | null = null;

  async connect(s: NonNullable<ReturnType<typeof imapSettings>>) {
    this.sock = await new Promise<net.Socket>((resolve, reject) => {
      const sock = s.secure ? tls.connect({ host: s.host, port: s.port, servername: s.host }, () => resolve(sock)) : net.connect({ host: s.host, port: s.port }, () => resolve(sock));
      sock.once('error', reject);
      sock.setTimeout(30_000, () => sock.destroy(new Error('IMAP timed out')));
    });
    this.sock.setEncoding('utf8');
    this.sock.on('data', (d: string) => {
      this.buf += d;
      this.waiting?.(this.buf);
    });
    this.sock.on('error', () => {});
    await this.until((b) => /^\* (OK|PREAUTH)/m.test(b) || /^\* BYE/m.test(b));
    if (/^\* BYE/m.test(this.buf)) throw new TriggerError('the IMAP server refused the connection');
    this.buf = '';
    await this.cmd(`LOGIN ${q(s.user)} ${q(s.password)}`, 'login');
  }

  private until(done: (b: string) => boolean): Promise<void> {
    return new Promise((resolve, reject) => {
      if (done(this.buf)) return resolve();
      const t = setTimeout(() => ((this.waiting = null), reject(new TriggerError('IMAP timed out'))), 30_000);
      this.waiting = (b) => {
        if (!done(b)) return;
        clearTimeout(t);
        this.waiting = null;
        resolve();
      };
    });
  }

  /** Send a command; returns the untagged lines. `what` names it in errors (never the command: it may hold the password). */
  async cmd(c: string, what = c.split(' ')[0]): Promise<string[]> {
    const tag = `k${++this.n}`;
    this.buf = '';
    this.sock.write(`${tag} ${c}\r\n`);
    const end = new RegExp(`^${tag} (OK|NO|BAD)(.*)$`, 'm');
    await this.until((b) => end.test(b));
    const m = this.buf.match(end)!;
    const lines = this.buf.slice(0, m.index).split('\r\n');
    if (m[1] !== 'OK') throw new TriggerError(`IMAP ${what} failed: ${m[2].trim().slice(0, 200)}`);
    return lines;
  }

  close() {
    try {
      this.sock.write(`k${++this.n} LOGOUT\r\n`);
    } catch {}
    this.sock.end();
  }
}

export async function pollEmail(t: { from?: string; subject?: string; label?: string }, st: Record<string, any>) {
  const s = imapSettings();
  if (!s) throw new TriggerError('IMAP is not configured (UPA_IMAP_HOST, UPA_IMAP_USER, UPA_IMAP_PASSWORD)');
  const imap = new Imap();
  try {
    await imap.connect(s);
    const sel = await imap.cmd(`EXAMINE ${q(t.label || 'INBOX')}`, 'EXAMINE');
    const uidNext = Number(sel.join('\n').match(/UIDNEXT (\d+)/)?.[1] ?? 0);
    if (st.uidNext === undefined) {
      st.uidNext = uidNext;
      return [];
    }
    const from = Number(st.uidNext) || 1;
    const crit = [`UID ${from}:*`, t.from ? `FROM ${q(t.from)}` : '', t.subject ? `SUBJECT ${q(t.subject)}` : ''].filter(Boolean).join(' ');
    const found = (await imap.cmd(`UID SEARCH ${crit}`, 'SEARCH'))
      .filter((l) => l.startsWith('* SEARCH'))
      .flatMap((l) => l.slice(8).trim().split(/\s+/))
      .map(Number)
      .filter((u) => u >= from)
      .slice(0, 20);
    st.uidNext = Math.max(uidNext, ...found.map((u) => u + 1), from);
    const events = [];
    for (const uid of found) {
      const lines = await imap.cmd(`UID FETCH ${uid} (BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE)])`, 'FETCH');
      const head = lines.join('\n');
      const h = (k: string) => head.match(new RegExp(`^${k}:\\s*(.*)$`, 'mi'))?.[1]?.trim().slice(0, 300) ?? '';
      events.push({ uid, from: h('From'), subject: h('Subject'), date: h('Date'), mailbox: t.label || 'INBOX', summary: `Email from ${h('From')}: ${h('Subject')}` });
    }
    return events;
  } finally {
    imap.close();
  }
}

// ---------------------------------------------------------------- dispatch

export async function poll(t: Trigger, st: Record<string, any>, at = Date.now()): Promise<Record<string, unknown>[]> {
  switch (t.type) {
    case 'file':
      return pollFiles(t, st);
    case 'board':
      return pollBoard(t, st, at);
    case 'page':
      return pollPage(t, st);
    case 'email':
      return pollEmail(t, st);
    default:
      return [];
  }
}
