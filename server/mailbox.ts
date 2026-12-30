import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { z } from 'zod';
import * as canvas from './canvas.ts';
import { WorkError, workApi, vaultEnabled } from './localwork.ts';
import { paths, platformSecret } from './config.ts';
import { ImapClient, ImapError, type ImapValue, decodeMailbox, fetchMap, mailboxArg, str, type Part } from './imap.ts';
import { dataChanged } from './livedata.ts';
import { SmtpError, sendMail } from './smtp.ts';
import * as guard from './guard.ts';
import { waitApproval } from './vault.ts';
import { canonicalSlug } from './tools.ts';
import type { Caller } from './verbs.ts';

// The mailbox behind the Gmail tool (tools/gmail): IMAP + SMTP to the owner's Gmail with an app password. The
// password stays in this server (user `upa`), as the vault's values do (docs/VAULT-SECURITY.md): it comes from the
// launchpad vault (an entry for gmail.com with an e-mail and a password field; the first use after a start asks the
// user) or from the agent's secrets UPA_IMAP_USER / UPA_IMAP_PASSWORD (the user set those for this agent). It is used
// for LOGIN / AUTH PLAIN and dropped; no result, log, file or command line ever holds it.
//
// The tool calls these tools-only verbs (mailbox_*) with its session's token; the canvas app calls the same functions
// through POST /api/mail/<op> as the signed-in owner (panelRoute). They return raw data (header blocks, the message
// as base64): the tool parses, trims and wraps it as untrusted. What this server enforces itself, whoever calls:
//   - sending needs an APPROVED approval whose title/details name the draft id, every recipient and the subject, and
//     each approval sends once (state/mail-sent.json); the app cannot send at all;
//   - "trash" moves to Gmail's Bin; nothing is ever expunged;
//   - a draft is From the account itself.

export class MailError extends WorkError {}

const ROWS_HEADERS = 'FROM TO CC SUBJECT DATE CONTENT-TYPE MESSAGE-ID';
const MAX_MESSAGE = 30 * 1024 * 1024;
const THREAD_PART = 64 * 1024;
const IDLE_MS = 5 * 60_000;
const ROLES: Record<string, string> = { '\\ALL': 'all', '\\DRAFTS': 'drafts', '\\SENT': 'sent', '\\FLAGGED': 'starred', '\\IMPORTANT': 'important', '\\TRASH': 'trash', '\\JUNK': 'spam' };
const ROLE_ALIASES: Record<string, string> = { inbox: 'inbox', starred: 'starred', sent: 'sent', 'sent mail': 'sent', drafts: 'drafts', draft: 'drafts', trash: 'trash', bin: 'trash', spam: 'spam', junk: 'spam', all: 'all', 'all mail': 'all', important: 'important' };

// ---------------------------------------------------------------- settings and the credential

export function mailSettings() {
  const imapTls = platformSecret('UPA_IMAP_TLS') !== '0';
  const smtpTls = platformSecret('UPA_SMTP_TLS') !== '0';
  return {
    host: platformSecret('UPA_IMAP_HOST') || 'imap.gmail.com',
    port: Number(platformSecret('UPA_IMAP_PORT')) || (imapTls ? 993 : 143),
    tls: imapTls,
    smtpHost: platformSecret('UPA_SMTP_HOST') || 'smtp.gmail.com',
    smtpPort: Number(platformSecret('UPA_SMTP_PORT')) || (smtpTls ? 465 : 587),
    smtpTls,
    entry: platformSecret('UPA_MAIL_VAULT_ENTRY'),
  };
}

type Cred = { user: string; password: string; source: 'vault' | 'secrets'; entry?: string };
type Who = { session: string } | 'panel';
const consent = new Map<string, string | true>();
const emailRe = /e-?mail|user|login|address|account/i;
const passRe = /pass|secret/i;
const hostMatches = (host: string, site: string) => host === site || host.endsWith(`.${site}`);

/** SET2: is a mailbox set up (the Secrets' IMAP user, or a Gmail vault entry)? For Settings → Sign-ins (Q1). */
export async function mailConfigured() {
  try {
    return !!platformSecret('UPA_IMAP_USER') || !!(await vaultEntry());
  } catch {
    return false;
  }
}

/** The vault entry for this mailbox (names, sites and fields only), or null. */
async function vaultEntry() {
  if (!vaultEnabled()) return null;
  let entries: any[];
  try {
    entries = (await workApi('GET', '/vault')).entries ?? [];
  } catch {
    return null;
  }
  const s = mailSettings();
  const want = s.entry.trim().toLowerCase();
  const hosts = [s.host, 'mail.google.com', 'gmail.com'];
  const e = entries.find((x) => (want ? x.name.toLowerCase() === want : /gmail|e-?mail|mail/i.test(x.name) && (x.domains ?? []).some((d: string) => hosts.some((h) => hostMatches(h, d)))));
  if (!e) return null;
  const host = hosts.find((h) => (e.domains ?? []).some((d: string) => hostMatches(h, d)));
  const userField = (e.fields as string[]).find((f) => emailRe.test(f));
  const passField = (e.fields as string[]).find((f) => passRe.test(f));
  if (!host) throw new MailError(`the vault entry “${e.name}” must list gmail.com (or google.com) as its site`, 409);
  if (!userField || !passField) throw new MailError(`the vault entry “${e.name}” needs an e-mail field and an app password field (it has ${e.fields.join(', ')})`, 409);
  return { name: String(e.name), host, userField, passField };
}

/** Ask the user once per server start before the assistant uses the vault entry; null when allowed. */
async function allowed(who: Who, entry: string) {
  if (who === 'panel') return null;
  const k = entry.toLowerCase();
  const got = consent.get(k);
  if (got === true) return null;
  const pending = typeof got === 'string' && canvas.getApproval(got).status === 'pending' ? got : null;
  const id =
    pending ??
    canvas.requestApproval({
      title: `Use ${entry} for Gmail`,
      details: `The assistant wants to use the vault entry “${entry}” to read and organise your Gmail and save drafts (the Gmail tool). The app password is used by the server and never shown to the assistant. Sending an email still asks you every time. Approving allows it until the assistant restarts.`,
    }).approval_id;
  consent.set(k, id);
  const status = await waitApproval(id);
  if (status === 'approved') return consent.set(k, true), null;
  if (status === 'pending') throw new MailError(`waiting for the user to approve "Use ${entry} for Gmail" (approval ${id}); call again once it is approved`, 409);
  consent.delete(k);
  throw new MailError(`the user did not approve using ${entry} for Gmail (${status})`, 403);
}

async function credential(who: Who, purpose: string): Promise<Cred> {
  const e = await vaultEntry();
  if (e) {
    await allowed(who, e.name);
    const base = { entry: e.name, host: e.host, session: who === 'panel' ? 'panel' : who.session, browser_session: 'gmail', purpose: 'mail' };
    const user = (await workApi('POST', '/vault/reveal', { ...base, field: e.userField })).value as string;
    const password = (await workApi('POST', '/vault/reveal', { ...base, field: e.passField })).value as string;
    await workApi('POST', '/vault/outcome', { entry: e.name, field: e.passField, session: base.session, host: e.host, result: `used for ${purpose}` }).catch(() => {});
    return { user: user.trim(), password: password.replace(/\s+/g, ''), source: 'vault', entry: e.name };
  }
  const user = platformSecret('UPA_IMAP_USER');
  const password = platformSecret('UPA_IMAP_PASSWORD');
  if (user && password) return { user: user.trim(), password: /gmail\.com$/i.test(mailSettings().host) ? password.replace(/\s+/g, '') : password, source: 'secrets' };
  throw new MailError(
    'Gmail is not set up: create a Gmail app password (Google Account → Security → 2-Step Verification → App passwords), then add a vault entry “Gmail app password” (site gmail.com; fields Email and App password) in the launchpad (Settings → Vault), or set UPA_IMAP_USER / UPA_IMAP_PASSWORD in this assistant\'s secrets',
    409,
  );
}

// ---------------------------------------------------------------- the connection

type Folder = { path: string; name: string; role: string | null; selectable: boolean };
type Conn = { imap: ImapClient; account: string; folders: Folder[] | null; selected: string | null; writable: boolean; idle: NodeJS.Timeout | null };
let conn: Conn | null = null;
let connecting: Promise<Conn> | null = null;

async function open(who: Who): Promise<Conn> {
  if (conn && !conn.imap.closed) return touch(conn);
  connecting ??= (async () => {
    const s = mailSettings();
    let cred: Cred | null = await credential(who, 'IMAP');
    const imap = await ImapClient.connect({ host: s.host, port: s.port, tls: s.tls });
    try {
      await imap.login(cred.user, cred.password);
    } catch (e) {
      imap.close();
      if (e instanceof ImapError && e.status === 409) throw new MailError(`Gmail refused the login for ${cred.user}: check the app password (${e.message.replace(/^IMAP login failed: /, '')})`, 401);
      throw e;
    }
    const account = cred.user;
    cred = null;
    const c: Conn = { imap, account, folders: null, selected: null, writable: false, idle: null };
    conn = c;
    return touch(c);
  })().finally(() => (connecting = null));
  return connecting;
}

function touch(c: Conn) {
  if (c.idle) clearTimeout(c.idle);
  c.idle = setTimeout(() => closeMailbox(), IDLE_MS);
  c.idle.unref();
  return c;
}

export function closeMailbox() {
  if (conn?.idle) clearTimeout(conn.idle);
  conn?.imap.close();
  conn = null;
}

/** Run `fn` on the connection; a dropped connection is opened again once. */
async function withImap<T>(who: Who, fn: (c: Conn) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const c = await open(who);
    try {
      return await fn(c);
    } catch (e) {
      if (attempt === 0 && c.imap.closed) {
        conn = null;
        continue;
      }
      if (e instanceof ImapError) throw new MailError(e.message, e.status);
      throw e;
    }
  }
}

async function folders(c: Conn): Promise<Folder[]> {
  if (c.folders) return c.folders;
  const r = await c.imap.command(['LIST', '""', '"*"'], 'LIST');
  c.folders = r.untagged
    .filter((u) => String(u[1]).toUpperCase() === 'LIST')
    .map((u) => {
      const attrs = (Array.isArray(u[2]) ? u[2] : []).map((a) => String(a).toUpperCase());
      const p = str(u[4]);
      const role = p.toUpperCase() === 'INBOX' ? 'inbox' : (attrs.map((a) => ROLES[a]).find(Boolean) ?? null);
      return { path: p, name: decodeMailbox(p), role, selectable: !attrs.includes('\\NOSELECT') };
    });
  return c.folders;
}

/** A folder by role ("inbox", "starred", "bin"…), path or label name. */
async function folderOf(c: Conn, f: string | undefined): Promise<Folder> {
  const all = await folders(c);
  const want = (f ?? 'inbox').trim();
  const role = ROLE_ALIASES[want.toLowerCase()];
  const hit = (role && all.find((x) => x.role === role)) || all.find((x) => x.path === want || x.name === want) || all.find((x) => x.name.toLowerCase() === want.toLowerCase() && x.selectable);
  if (!hit || !hit.selectable) throw new MailError(`no folder or label "${want}" (see the folders: ${all.filter((x) => x.selectable).map((x) => x.role ?? x.name).join(', ')})`, 404);
  return hit;
}

async function select(c: Conn, f: Folder, write = false) {
  if (c.selected === f.path && (c.writable || !write)) return;
  await c.imap.command([write ? 'SELECT' : 'EXAMINE', mailboxArg(f.path)], write ? 'SELECT' : 'EXAMINE');
  c.selected = f.path;
  c.writable = write;
}

async function uidSearch(c: Conn, criteria: Part[]): Promise<number[]> {
  const r = await c.imap.command(['UID', 'SEARCH', ...criteria], 'SEARCH');
  const out: number[] = [];
  for (const u of r.untagged) if (String(u[1]).toUpperCase() === 'SEARCH') for (const x of u.slice(2)) out.push(Number(x));
  return out.filter(Number.isFinite);
}

const gmailRaw = (c: Conn, q: string): Part[] =>
  c.imap.gmail ? (/^[\x20-\x7e]*$/.test(q) ? ['X-GM-RAW', `"${q.replace(/[\\"]/g, (x) => `\\${x}`)}"`] : ['CHARSET', 'UTF-8', 'X-GM-RAW', { literal: Buffer.from(q, 'utf8') }]) : /^[\x20-\x7e]*$/.test(q) ? ['TEXT', `"${q.replace(/[\\"]/g, (x) => `\\${x}`)}"`] : ['CHARSET', 'UTF-8', 'TEXT', { literal: Buffer.from(q, 'utf8') }];

type Row = { id: string; thread: string; uid: number; folder: string; flags: string[]; labels: string[]; date: string; size: number; headers: string };

async function fetchRows(c: Conn, f: Folder, uids: number[], extra = ''): Promise<(Row & { body?: string; truncated?: boolean })[]> {
  if (!uids.length) return [];
  const gm = c.imap.gmail ? ' X-GM-MSGID X-GM-THRID X-GM-LABELS' : '';
  const r = await c.imap.command(['UID', 'FETCH', uids.join(','), `(UID FLAGS INTERNALDATE RFC822.SIZE${gm} BODY.PEEK[HEADER.FIELDS (${ROWS_HEADERS})]${extra})`], 'FETCH');
  const rows = [];
  for (const u of r.untagged) {
    const m = fetchMap(u);
    if (!m) continue;
    const uid = Number(str(m.get('UID')));
    const hdrKey = [...m.keys()].find((k) => k.startsWith('BODY[HEADER.FIELDS'));
    const bodyKey = [...m.keys()].find((k) => k.startsWith('BODY[]'));
    const body = bodyKey ? (m.get(bodyKey) as Buffer | null) : null;
    const size = Number(str(m.get('RFC822.SIZE')));
    rows.push({
      id: str(m.get('X-GM-MSGID')) || `${f.path}:${uid}`,
      thread: str(m.get('X-GM-THRID')) || '',
      uid,
      folder: f.path,
      flags: list(m.get('FLAGS')),
      labels: list(m.get('X-GM-LABELS')),
      date: imapDate(str(m.get('INTERNALDATE'))),
      size,
      headers: hdrKey ? str(m.get(hdrKey)) : '',
      ...(bodyKey ? { body: body ? Buffer.from(body).toString('base64') : '', truncated: !!body && body.length < size } : {}),
    });
  }
  return rows;
}

const list = (v: ImapValue | undefined) => (Array.isArray(v) ? v.map((x) => str(x)) : []);
function imapDate(s: string) {
  const d = new Date(s.replace(/^(\d+)-(\w+)-(\d+) /, '$2 $1 $3 '));
  return Number.isNaN(d.getTime()) ? s : d.toISOString();
}

/** Where a message is now: its folder and UID (All Mail first, then Bin, Spam, Drafts). */
async function locate(c: Conn, id: string, prefer?: string[]): Promise<{ folder: Folder; uid: number } | null> {
  const fs_ = await folders(c);
  const local = id.match(/^(.+):(\d+)$/);
  if (local) {
    const f = fs_.find((x) => x.path === local[1]);
    return f ? { folder: f, uid: Number(local[2]) } : null;
  }
  if (!/^\d{1,24}$/.test(id)) throw new MailError(`not a message id: ${id.slice(0, 40)}`, 400);
  const order = (prefer ?? ['all', 'trash', 'spam', 'drafts']).map((r) => fs_.find((x) => x.role === r)).filter((x): x is Folder => !!x);
  for (const f of order) {
    await select(c, f);
    const uids = await uidSearch(c, ['X-GM-MSGID', id]);
    if (uids.length) return { folder: f, uid: uids[0]! };
  }
  return null;
}

// ---------------------------------------------------------------- operations

export async function mailFolders(_a: unknown, who: Who) {
  return withImap(who, async (c) => ({ account: c.account, gmail: c.imap.gmail, folders: (await folders(c)).filter((f) => f.selectable).map(({ path: p, name, role }) => ({ path: p, name, role })) }));
}

export async function mailRows(a: { folder?: string; query?: string; page?: number; size?: number; ids?: string[] }, who: Who) {
  return withImap(who, async (c) => {
    const size = Math.max(1, Math.min(50, a.size ?? 10));
    if (a.ids?.length) {
      const rows: Row[] = [];
      for (const id of a.ids.slice(0, 50)) {
        const at = await locate(c, id);
        if (!at) continue;
        await select(c, at.folder);
        rows.push(...(await fetchRows(c, at.folder, [at.uid])));
      }
      return { account: c.account, folder: null, total: rows.length, page: 1, pages: 1, rows };
    }
    const f = await folderOf(c, a.folder);
    await select(c, f);
    const uids = (a.query?.trim() ? await uidSearch(c, gmailRaw(c, a.query.trim())) : await uidSearch(c, ['ALL'])).sort((x, y) => y - x);
    const pages = Math.max(1, Math.ceil(uids.length / size));
    const page = Math.max(1, Math.min(pages, a.page ?? 1));
    const want = uids.slice((page - 1) * size, page * size);
    const rows = (await fetchRows(c, f, want)).sort((x, y) => y.uid - x.uid);
    return { account: c.account, folder: { path: f.path, name: f.name, role: f.role }, total: uids.length, page, pages, rows };
  });
}

export async function mailMessage(a: { id: string; max_bytes?: number }, who: Who) {
  return withImap(who, async (c) => {
    const at = await locate(c, a.id);
    if (!at) throw new MailError(`no message ${a.id} (moved or deleted?)`, 404);
    await select(c, at.folder);
    const head = (await fetchRows(c, at.folder, [at.uid]))[0];
    if (!head) throw new MailError(`no message ${a.id}`, 404);
    if (head.size > MAX_MESSAGE) throw new MailError(`message ${a.id} is too large (${Math.round(head.size / 1048576)} MB)`, 413);
    const part = a.max_bytes ? `<0.${Math.max(1024, Math.min(MAX_MESSAGE, a.max_bytes))}>` : '';
    const [row] = await fetchRows(c, at.folder, [at.uid], ` BODY.PEEK[]${part}`);
    return { account: c.account, ...row! };
  });
}

export async function mailThread(a: { id: string; limit?: number }, who: Who) {
  return withImap(who, async (c) => {
    const at = await locate(c, a.id);
    if (!at) throw new MailError(`no message ${a.id}`, 404);
    await select(c, at.folder);
    const [head] = await fetchRows(c, at.folder, [at.uid]);
    if (!head?.thread) {
      const [one] = await fetchRows(c, at.folder, [at.uid], ` BODY.PEEK[]<0.${THREAD_PART}>`);
      return { account: c.account, thread: '', total: 1, messages: [one] };
    }
    const all = (await folders(c)).find((f) => f.role === 'all') ?? at.folder;
    await select(c, all);
    const uids = (await uidSearch(c, ['X-GM-THRID', head.thread])).sort((x, y) => x - y);
    const keep = uids.slice(-Math.max(1, Math.min(30, a.limit ?? 15)));
    const messages = (await fetchRows(c, all, keep, ` BODY.PEEK[]<0.${THREAD_PART}>`)).sort((x, y) => x.uid - y.uid);
    return { account: c.account, thread: head.thread, total: uids.length, messages };
  });
}

const ACTIONS = ['archive', 'inbox', 'read', 'unread', 'star', 'unstar', 'label', 'unlabel', 'trash'] as const;
type Action = (typeof ACTIONS)[number];

export async function mailAct(a: { ids: string[]; action: Action; label?: string }, who: Who) {
  if ((a.action === 'label' || a.action === 'unlabel') && !a.label?.trim()) throw new MailError(`${a.action} needs a label name`, 400);
  return withImap(who, async (c) => {
    const fs_ = await folders(c);
    const trash = fs_.find((f) => f.role === 'trash');
    const done: string[] = [];
    const missing: string[] = [];
    for (const id of a.ids.slice(0, 100)) {
      const at = await locate(c, id);
      if (!at) {
        missing.push(id);
        continue;
      }
      await select(c, at.folder, true);
      const uid = String(at.uid);
      const s =(op: string, val: string) => c.imap.command(['UID', 'STORE', uid, op, `(${val})`], 'STORE');
      const labelArg = (name: string) => {
        const p = mailboxArg(name);
        if (typeof p !== 'string') throw new MailError('label names must be plain text', 400);
        return p;
      };
      switch (a.action) {
        case 'read': await s('+FLAGS.SILENT', '\\Seen'); break;
        case 'unread': await s('-FLAGS.SILENT', '\\Seen'); break;
        case 'star': await s('+FLAGS.SILENT', '\\Flagged'); break;
        case 'unstar': await s('-FLAGS.SILENT', '\\Flagged'); break;
        case 'archive': if (!c.imap.gmail) throw new MailError('archive needs Gmail', 400); await s('-X-GM-LABELS.SILENT', '\\Inbox'); break;
        case 'inbox': if (!c.imap.gmail) throw new MailError('inbox needs Gmail', 400); await s('+X-GM-LABELS.SILENT', '\\Inbox'); break;
        case 'label': await s('+X-GM-LABELS.SILENT', labelArg(a.label!.trim())); c.folders = null; break;
        case 'unlabel': await s('-X-GM-LABELS.SILENT', labelArg(a.label!.trim())); break;
        case 'trash':
          if (!trash) throw new MailError('this mailbox has no Bin folder', 409);
          // Gmail's Bin keeps it for 30 days; never \Deleted + EXPUNGE.
          if (at.folder.path !== trash.path) await c.imap.command(['UID', c.imap.caps.has('MOVE') ? 'MOVE' : 'COPY', uid, mailboxArg(trash.path)], 'MOVE');
          break;
      }
      done.push(id);
    }
    return { action: a.action, ...(a.label ? { label: a.label } : {}), done, missing };
  });
}

/** A draft must be From the account: add the header when it is missing, refuse another sender. */
function fromAccount(raw: Buffer, account: string): Buffer {
  const head = headerBlock(raw);
  const from = header(head, 'from');
  if (!from) return Buffer.concat([Buffer.from(`From: ${account}\r\n`), raw]);
  if (!addresses(from).includes(account.toLowerCase())) throw new MailError(`drafts are sent from ${account}, not ${from.slice(0, 80)}`, 400);
  return raw;
}

export async function mailAppendDraft(a: { raw: string; replace_id?: string }, who: Who) {
  const raw0 = Buffer.from(a.raw, 'base64');
  if (!raw0.length || raw0.length > 25 * 1024 * 1024) throw new MailError('a draft must be between 1 byte and 25 MB', 400);
  return withImap(who, async (c) => {
    const raw = fromAccount(raw0, c.account);
    const drafts = (await folders(c)).find((f) => f.role === 'drafts');
    if (!drafts) throw new MailError('this mailbox has no Drafts folder', 409);
    const r = await c.imap.command(['APPEND', mailboxArg(drafts.path), '(\\Draft \\Seen)', { literal: raw }], 'APPEND');
    const uid = Number(r.text.match(/APPENDUID \d+ (\d+)/i)?.[1]);
    c.selected = null;
    await select(c, drafts);
    const [row] = uid ? await fetchRows(c, drafts, [uid]) : [];
    if (a.replace_id && a.replace_id !== row?.id) {
      const old = await locate(c, a.replace_id, ['drafts']);
      if (old) {
        await select(c, old.folder, true);
        const trash = (await folders(c)).find((f) => f.role === 'trash');
        if (trash) await c.imap.command(['UID', c.imap.caps.has('MOVE') ? 'MOVE' : 'COPY', String(old.uid), mailboxArg(trash.path)], 'MOVE');
      }
    }
    return { id: row?.id ?? '', thread: row?.thread ?? '', account: c.account };
  });
}

// ---------------------------------------------------------------- sending (approval enforced here)

const ledgerFile = () => path.join(paths.state, 'mail-sent.json');
function ledger(): Record<string, { draft_id: string; to: string[]; subject: string; at: string }> {
  try {
    return JSON.parse(fs.readFileSync(ledgerFile(), 'utf8'));
  } catch {
    return {};
  }
}

export function headerBlock(raw: Buffer) {
  const s = raw.toString('latin1');
  const end = s.search(/\r?\n\r?\n/);
  return (end < 0 ? s : s.slice(0, end)).replace(/\r?\n[ \t]+/g, ' ');
}
export function header(block: string, name: string) {
  const m = block.match(new RegExp(`^${name}:[ \\t]*(.*)$`, 'im'));
  return m ? decodeWords(m[1]!.trim()) : '';
}
/** RFC 2047 encoded words (B and Q), as UTF-8. */
export function decodeWords(s: string) {
  const bytes = Buffer.from(s, 'latin1').toString('utf8');
  return bytes.replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=(\s+(?==\?))?/gi, (_, cs: string, enc: string, text: string) => {
    const b = enc.toLowerCase() === 'b' ? Buffer.from(text, 'base64') : Buffer.from(text.replace(/_/g, ' ').replace(/=([0-9a-f]{2})/gi, (_x, h: string) => String.fromCharCode(parseInt(h, 16))), 'latin1');
    try {
      return new TextDecoder(cs.toLowerCase().replace(/\*.*$/, '')).decode(b);
    } catch {
      return b.toString('utf8');
    }
  });
}
export const addresses = (s: string) => [...s.matchAll(/[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)].map((m) => m[0].toLowerCase());
const squash = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();

/** What the approval must name for this draft: its id, every recipient and the subject. */
export function approvalMismatch(approval: { title: string; details: string }, draftId: string, to: string[], subject: string): string | null {
  const text = squash(`${approval.title}\n${approval.details}`);
  if (!text.includes(draftId)) return `it does not name draft ${draftId}`;
  const missing = to.filter((t) => !text.includes(t));
  if (missing.length) return `it does not name the recipient${missing.length > 1 ? 's' : ''} ${missing.join(', ')}`;
  if (squash(subject) && !text.includes(squash(subject))) return `it does not name the subject "${subject}"`;
  return null;
}

export async function mailSend(a: { draft_id: string; approval_id: string }, who: Who) {
  if (who === 'panel') throw new MailError('the app cannot send: ask the assistant, which asks for your approval', 403);
  let approval;
  try {
    approval = canvas.getApproval(a.approval_id);
  } catch {
    throw new MailError(`no approval ${a.approval_id}: ask the user first (request_approval)`, 403);
  }
  if (approval.status !== 'approved') throw new MailError(`approval ${a.approval_id} is "${approval.status}", not approved: nothing was sent`, 403);
  const used = ledger()[a.approval_id];
  if (used) throw new MailError(`approval ${a.approval_id} was already used to send draft ${used.draft_id} at ${used.at}: ask again to send another`, 409);
  const sent = await withImap(who, async (c) => {
    const at = await locate(c, a.draft_id, ['drafts']);
    if (!at) throw new MailError(`no draft ${a.draft_id} in Drafts (edited since? its id changes with every save)`, 404);
    await select(c, at.folder);
    const [row] = await fetchRows(c, at.folder, [at.uid], ' BODY.PEEK[]');
    const raw = Buffer.from(row!.body ?? '', 'base64');
    const block = headerBlock(raw);
    const to = [...new Set(['to', 'cc', 'bcc'].flatMap((h) => addresses(header(block, h))))];
    const subject = header(block, 'subject');
    if (!to.length) throw new MailError('the draft has no recipients', 400);
    const why = approvalMismatch(approval, a.draft_id, to, subject);
    if (why) throw new MailError(`approval ${a.approval_id} does not match this draft: ${why}. Nothing was sent; ask for an approval that names the draft id, every recipient and the subject`, 403);
    // The guard (guard.ts) as for every outward tool: never from an untrusted worker; the approval's recorded action,
    // target and recipients must match; new recipients named; the per-hour limit; the audit.
    try {
      guard.outwardCheck(who.session, { approval_id: a.approval_id, action: 'mail.send', tool: 'gmail', recipients: to, target: a.draft_id });
    } catch (e) {
      if (e instanceof guard.GuardError) throw new MailError(`${e.message}. Nothing was sent`, e.status);
      throw e;
    }
    // Without Bcc (the recipients get it from RCPT TO).
    const out = Buffer.from(raw.toString('latin1').replace(/^Bcc:.*(\r?\n[ \t].*)*\r?\n/im, ''), 'latin1');
    const s = mailSettings();
    let cred: Cred | null = await credential(who, 'sending');
    try {
      await sendMail({ host: s.smtpHost, port: s.smtpPort, tls: s.smtpTls, user: cred.user, password: cred.password, from: c.account, to, raw: out });
    } catch (e) {
      if (e instanceof SmtpError) throw new MailError(e.message, e.status);
      throw e;
    } finally {
      cred = null;
    }
    // Gmail files what it sends in Sent by itself; another server gets a copy.
    const fs_ = await folders(c);
    if (!c.imap.gmail) {
      const sentBox = fs_.find((f) => f.role === 'sent');
      if (sentBox) await c.imap.command(['APPEND', mailboxArg(sentBox.path), '(\\Seen)', { literal: out }], 'APPEND').catch(() => {});
    }
    const trash = fs_.find((f) => f.role === 'trash');
    if (trash) {
      await select(c, at.folder, true);
      await c.imap.command(['UID', c.imap.caps.has('MOVE') ? 'MOVE' : 'COPY', String(at.uid), mailboxArg(trash.path)], 'MOVE').catch(() => {});
    }
    return { to, subject };
  });
  const all = ledger();
  all[a.approval_id] = { draft_id: a.draft_id, to: sent.to, subject: sent.subject, at: new Date().toISOString() };
  fs.mkdirSync(paths.state, { recursive: true });
  fs.writeFileSync(ledgerFile(), JSON.stringify(all, null, 2), { mode: 0o600 });
  return { sent: true, to: sent.to, subject: sent.subject, approval_id: a.approval_id };
}

// ---------------------------------------------------------------- verbs (tools only) and the app's routes

const run = <A>(fn: (a: A, who: Who) => Promise<unknown>) => (a: A, c: Caller) => fn(a, { session: c.session });
/** One that changes the mailbox: an open Gmail app hears of it. */
const told = <A>(fn: (a: A, who: Who) => Promise<unknown>) => (a: A, c: Caller) => run(fn)(a, c).then((r) => (dataChanged({ tool: canonicalSlug('gmail') }), r));
const id = z.string().min(1).max(200);

export const MAIL_VERBS = {
  mailbox_folders: { description: 'Gmail tool: the account and its folders and labels.', input: {}, roles: [] as Caller['role'][], forTools: true, run: run(mailFolders) },
  mailbox_rows: {
    description: 'Gmail tool: a page of header rows of a folder or label (optionally a Gmail search), or rows by id.',
    input: { folder: z.string().max(200).optional(), query: z.string().max(1000).optional(), page: z.number().int().min(1).max(100000).optional(), size: z.number().int().min(1).max(50).optional(), ids: z.array(id).max(50).optional() },
    roles: [] as Caller['role'][],
    forTools: true,
    run: run(mailRows),
  },
  mailbox_message: { description: 'Gmail tool: one message, raw (base64).', input: { id, max_bytes: z.number().int().optional() }, roles: [] as Caller['role'][], forTools: true, run: run(mailMessage) },
  mailbox_thread: { description: 'Gmail tool: the messages of a thread (the start of each, raw).', input: { id, limit: z.number().int().min(1).max(30).optional() }, roles: [] as Caller['role'][], forTools: true, run: run(mailThread) },
  mailbox_act: {
    description: 'Gmail tool: archive, inbox, read, unread, star, unstar, label, unlabel or trash (to the Bin) messages.',
    input: { ids: z.array(id).min(1).max(100), action: z.enum(ACTIONS), label: z.string().max(200).optional() },
    roles: [] as Caller['role'][],
    forTools: true,
    run: told(mailAct),
  },
  mailbox_append_draft: { description: 'Gmail tool: save a draft (raw RFC 822, base64) in Drafts, replacing an older one.', input: { raw: z.string().max(36_000_000), replace_id: id.optional() }, roles: [] as Caller['role'][], forTools: true, run: told(mailAppendDraft) },
  mailbox_send: {
    description: 'Gmail tool: send a draft, only with an APPROVED approval that names the draft id, every recipient and the subject (each approval sends once).',
    input: { draft_id: id, approval_id: z.string().min(1).max(64) },
    roles: [] as Caller['role'][],
    forTools: true,
    run: told(mailSend),
  },
};

const PANEL_OPS: Record<string, { input: Record<string, z.ZodType>; fn: (a: any, who: Who) => Promise<unknown> }> = {
  folders: { input: MAIL_VERBS.mailbox_folders.input, fn: mailFolders },
  rows: { input: MAIL_VERBS.mailbox_rows.input, fn: mailRows },
  message: { input: MAIL_VERBS.mailbox_message.input, fn: mailMessage },
  thread: { input: MAIL_VERBS.mailbox_thread.input, fn: mailThread },
  act: { input: MAIL_VERBS.mailbox_act.input, fn: mailAct },
  draft: { input: MAIL_VERBS.mailbox_append_draft.input, fn: mailAppendDraft },
};

/** POST /api/mail/<op> for the Gmail app, as the signed-in owner (not a shared viewer). No send. */
export async function panelRoute(req: http.IncomingMessage, res: http.ServerResponse, p: string, role: string, readJson: (req: http.IncomingMessage) => Promise<any>): Promise<boolean> {
  const m = p.match(/^\/api\/mail\/(\w+)$/);
  if (!m) return false;
  const reply = (status: number, j: unknown) => void res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(j));
  if (role === 'shared') return reply(403, { error: 'the mailbox is the owner\'s' }), true;
  const op = PANEL_OPS[m[1]!];
  if (!op) return reply(404, { error: `no mail operation ${m[1]}` }), true;
  if (req.method !== 'POST') return reply(405, { error: 'POST' }), true;
  const parsed = z.object(op.input).safeParse(await readJson(req));
  if (!parsed.success) return reply(400, { error: parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ') }), true;
  try {
    reply(200, await op.fn(parsed.data, 'panel'));
    if (m[1] === 'act' || m[1] === 'draft') dataChanged({ tool: canonicalSlug('gmail') }, req.headers['x-upa-page']);
  } catch (e) {
    const status = e instanceof WorkError ? e.status : 500;
    reply(status, { error: (e as Error).message });
  }
  return true;
}

/** Tests: forget the connection and the consent. */
export const _resetMailbox = () => (closeMailbox(), consent.clear());
