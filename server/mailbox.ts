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
import * as accs from './mailaccounts.ts';
import { type Account, FIRST, isMs, MailError } from './mailaccounts.ts';
import * as graph from './msgraph.ts';
import { atomicWrite } from './store.ts';
import { waitApproval } from './vault.ts';
import { canonicalSlug } from './tools.ts';
import type { Caller } from './verbs.ts';

// The mailboxes behind the mail tool (tools/mail): one or more accounts (mailaccounts.ts). Here: which account a call is
// for, what a send needs, and Gmail itself (IMAP + SMTP with an app password); Outlook and Microsoft 365: msgraph.ts.
// The app password stays in this server (user `upa`), as the vault's values do (docs/VAULT-SECURITY.md): it comes from the
// vault (an entry for gmail.com with an e-mail and a password field; the first use after a start asks the user) or from
// the agent's secrets UPA_IMAP_USER / UPA_IMAP_PASSWORD (the user set those for this agent). It is used for LOGIN / AUTH
// PLAIN and dropped; no result, log, file or command line ever holds it.
//
// The tool calls these tools-only verbs (mailbox_*) with its session's token; the canvas app calls the same functions
// through POST /api/mail/<op> as the signed-in owner (panelRoute). They return raw data (header blocks, the message
// as base64): the tool parses, trims and wraps it as untrusted. What this server enforces itself, whoever calls:
//   - a message id belongs to one account and works on no other (an added account's ids start with its id, `outlook-1~…`);
//   - with several accounts, a draft and a send say which one;
//   - sending needs an APPROVED approval whose title/details name the draft id, every recipient and the subject, and the
//     sending account (its "From:" line; not needed for the Gmail that was the only account when it was asked), and each
//     approval sends once (state/mail-sent.json, written before the message is handed over: handOver); the app cannot send at all;
//   - a draft's id stands for its content: Gmail gives a new one with every save, Outlook's get a fingerprint (msgraph.ts);
//   - "trash" moves to the Bin (Deleted Items); nothing is ever expunged or deleted;
//   - a draft is From the account itself.

export { MailError };

const ROWS_HEADERS = 'FROM TO CC SUBJECT DATE CONTENT-TYPE MESSAGE-ID';
const MAX_MESSAGE = 30 * 1024 * 1024;
const THREAD_PART = 64 * 1024;
const IDLE_MS = 5 * 60_000;
const ROLES: Record<string, string> = { '\\ALL': 'all', '\\DRAFTS': 'drafts', '\\SENT': 'sent', '\\FLAGGED': 'starred', '\\IMPORTANT': 'important', '\\TRASH': 'trash', '\\JUNK': 'spam' };
const ROLE_ALIASES: Record<string, string> = { inbox: 'inbox', starred: 'starred', sent: 'sent', 'sent mail': 'sent', drafts: 'drafts', draft: 'drafts', trash: 'trash', bin: 'trash', spam: 'spam', junk: 'spam', all: 'all', 'all mail': 'all', important: 'important' };

// ---------------------------------------------------------------- settings and the credential

const hostPort = (v: string | undefined, host: string, port: number) => {
  const m = v?.match(/^([\w.-]+):(\d+)$/); // tests: a stand-in, without TLS
  return m ? { host: m[1]!, port: Number(m[2]), tls: false } : { host, port, tls: true };
};
/** The servers of a Gmail added in Settings; the first one's may be another mail server's (UPA_IMAP_HOST …). */
function serversOf(a: Pick<Account, 'first'>) {
  if (a.first) return mailSettings();
  const i = hostPort(process.env.KRIYA_GMAIL_IMAP, 'imap.gmail.com', 993);
  const o = hostPort(process.env.KRIYA_GMAIL_SMTP, 'smtp.gmail.com', 465);
  return { host: i.host, port: i.port, tls: i.tls, smtpHost: o.host, smtpPort: o.port, smtpTls: o.tls, entry: '' };
}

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

/** The first Gmail (set up before there were several accounts, or in the vault or the secrets by hand), or null. */
export async function firstAccount(even = false): Promise<(Account & { first: true }) | null> {
  if (!even && accs.firstOff()) return null;
  let entry: string | undefined;
  try {
    entry = (await vaultEntry())?.name;
  } catch {
    return null;
  }
  const user = platformSecret('UPA_IMAP_USER').trim();
  if (!entry && !user) return null;
  return { id: FIRST, provider: 'gmail', address: entry ? accs.firstAddress() : user, addedAt: null, first: true, ...(entry ? { entry } : {}) };
}

/** Every account, the first Gmail first. */
export async function accounts(): Promise<Account[]> {
  const f = await firstAccount();
  return [...(f ? [f] : []), ...accs.added()];
}
/** How many there are, for Settings → Sign-ins (Q1) and what the assistant is told. */
export const accountCount = async () => (await accounts()).length;

const called = (a: Account) => (a.address ? `${a.id} (${a.address})` : a.id);
const listed = (l: Account[]) => l.map(called).join(', ');
const PREFIX = /^((?:gmail|outlook|m365)-\d+)~(.*)$/s;
type Picked = { a: Account; all: Account[]; ids: string[] };

/**
 * The account of a call: the one its message ids belong to, and the one named (an id, an address, or "outlook" while there is
 * one Outlook); both must agree. Neither: the only account, or the first for a read; a draft or a send must say.
 */
async function pick(o: { account?: string; ids?: (string | undefined)[]; must?: boolean }): Promise<Picked> {
  const all = await accounts();
  const given = (o.ids ?? []).filter((x): x is string => !!x);
  const owners = [...new Set(given.map((x) => x.match(PREFIX)?.[1] ?? FIRST))];
  if (owners.length > 1) throw new MailError(`these messages are in ${owners.join(' and ')}: act on one account at a time`, 400);
  const byId = (id: string) => all.find((x) => x.id === id);
  const none = (id: string) => new MailError(`no mail account ${id}${all.length ? ` (there are: ${listed(all)})` : ''}`, 404);
  let a: Account | undefined;
  if (o.account?.trim()) {
    const want = o.account.trim().toLowerCase();
    const same = all.filter((x) => x.provider === want);
    a = byId(want) ?? all.find((x) => x.address.toLowerCase() === want) ?? (same.length === 1 ? same[0] : undefined);
    if (!a) throw none(o.account.trim());
  }
  if (owners.length) {
    const own = byId(owners[0]!);
    // (With no account at all, the first Gmail's own message says how to set one up.)
    if (!own && (all.length || owners[0] !== FIRST)) throw none(owners[0]!);
    if (a && own && a.id !== own.id) throw new MailError(`${given[0]} belongs to ${called(own)}, not to ${called(a)}`, 400);
    if (o.must && !a && all.length > 1) throw new MailError(`say from which account: account: "${own!.id}" (there are: ${listed(all)})`, 400);
    a = own;
  } else if (!a && o.must && all.length > 1) throw new MailError(`say from which account (there are: ${listed(all)})`, 400);
  a ??= all[0] ?? { id: FIRST, provider: 'gmail', address: '', addedAt: null, first: true };
  return { a, all, ids: given.map((x) => x.replace(PREFIX, '$2')) };
}
const full = (a: Account, id: string) => (a.first || !id ? id : `${a.id}~${id}`);
/** What every answer says: whose mailbox, and with several which there are. `say_account`: an approval has to name it. */
const about = (p: Picked, address = p.a.address) => ({
  account: address,
  account_id: p.a.id,
  ...(p.all.length > 1 ? { accounts: p.all.map((x) => ({ id: x.id, provider: x.provider, address: x.address })) } : {}),
  ...(p.all.length > 1 || !p.a.first ? { say_account: true } : {}),
});
const withIds = <R extends { id: string }>(a: Account, rows: R[]) => rows.map((r) => ({ ...r, id: full(a, r.id) }));

/** The vault's entries (names, sites, fields), or null without a vault. */
export async function vaultEntries(): Promise<any[] | null> {
  if (!vaultEnabled()) return null;
  try {
    return (await workApi('GET', '/vault')).entries ?? [];
  } catch {
    return null;
  }
}

/** The vault entry of the first Gmail, or of one added in Settings (its `id`): names, sites and fields only; or null. */
async function vaultEntry(id?: string) {
  const all = await vaultEntries();
  if (!all) return null;
  // Those that belong to an added account are not the first one's, whatever they are called.
  const taken = new Set(accs.added().map((x) => x.entry).filter(Boolean));
  const entries = id ? all.filter((x) => x.id === id) : all.filter((x) => !taken.has(x.id));
  const s = mailSettings();
  const want = s.entry.trim().toLowerCase();
  const hosts = [s.host, 'mail.google.com', 'gmail.com'];
  const e = id ? entries[0] : entries.find((x) => (want ? x.name.toLowerCase() === want : /gmail|e-?mail|mail/i.test(x.name) && (x.domains ?? []).some((d: string) => hosts.some((h) => hostMatches(h, d)))));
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
  const was = typeof got === 'string' ? canvas.getApproval(got).status : null;
  if (was === 'approved') return consent.set(k, true), null; // approved after we stopped waiting
  const pending = was === 'pending' ? (got as string) : null;
  const id =
    pending ??
    canvas.requestApproval({
      title: `Use ${entry} for Gmail`,
      details: `The assistant wants to use the vault entry “${entry}” to read and organise your Gmail and save drafts (the mail tool). The app password is used by the server and never shown to the assistant. Sending an email still asks you every time. Approving allows it until the assistant restarts.`,
    }).approval_id;
  consent.set(k, id);
  const status = await waitApproval(id);
  if (status === 'approved') return consent.set(k, true), null;
  if (status === 'pending') throw new MailError(`waiting for the user to approve "Use ${entry} for Gmail" (approval ${id}); call again once it is approved`, 409);
  consent.delete(k);
  throw new MailError(`the user did not approve using ${entry} for Gmail (${status})`, 403);
}

async function credential(a: Account, who: Who, purpose: string): Promise<Cred> {
  const e = await vaultEntry(a.first ? undefined : a.entry);
  if (e) {
    await allowed(who, e.name);
    const base = { entry: e.name, host: e.host, session: who === 'panel' ? 'panel' : who.session, browser_session: 'gmail', purpose: 'mail' };
    const user = (await workApi('POST', '/vault/reveal', { ...base, field: e.userField })).value as string;
    const password = (await workApi('POST', '/vault/reveal', { ...base, field: e.passField })).value as string;
    await workApi('POST', '/vault/outcome', { entry: e.name, field: e.passField, session: base.session, host: e.host, result: `used for ${purpose}` }).catch(() => {});
    return { user: user.trim(), password: password.replace(/\s+/g, ''), source: 'vault', entry: e.name };
  }
  if (!a.first) throw new MailError(`the app password of ${a.address} is not in the vault any more: the user signs in again in ${accs.WHERE}`, 409);
  const user = platformSecret('UPA_IMAP_USER');
  const password = platformSecret('UPA_IMAP_PASSWORD');
  if (user && password) return { user: user.trim(), password: /gmail\.com$/i.test(mailSettings().host) ? password.replace(/\s+/g, '') : password, source: 'secrets' };
  throw new MailError(
    `no mail account is set up: the user adds one in ${accs.WHERE} (Gmail with an app password${accs.clientId() ? ', or Outlook' : ''})`,
    409,
  );
}

// ---------------------------------------------------------------- the connection

type Folder = { path: string; name: string; role: string | null; selectable: boolean };
type Conn = { imap: ImapClient; account: string; folders: Folder[] | null; selected: string | null; writable: boolean; idle: NodeJS.Timeout | null };
const conns = new Map<string, Conn>();
const connecting = new Map<string, Promise<Conn>>();

async function open(a: Account, who: Who): Promise<Conn> {
  const had = conns.get(a.id);
  if (had && !had.imap.closed) return touch(a.id, had);
  let p = connecting.get(a.id);
  if (!p) {
    p = (async () => {
      const s = serversOf(a);
      let cred: Cred | null = await credential(a, who, 'IMAP');
      const imap = await login(s, cred.user, cred.password);
      const account = cred.user;
      cred = null;
      if (a.first) accs.noteFirstAddress(account);
      const c: Conn = { imap, account, folders: null, selected: null, writable: false, idle: null };
      conns.set(a.id, c);
      return touch(a.id, c);
    })().finally(() => connecting.delete(a.id));
    connecting.set(a.id, p);
  }
  return p;
}

async function login(s: { host: string; port: number; tls: boolean }, user: string, password: string) {
  const imap = await ImapClient.connect({ host: s.host, port: s.port, tls: s.tls });
  try {
    await imap.login(user, password);
  } catch (e) {
    imap.close();
    if (e instanceof ImapError && e.status === 409) throw new MailError(`Gmail refused the login for ${user}: check the app password (${e.message.replace(/^IMAP login failed: /, '')})`, 401);
    throw e;
  }
  return imap;
}

/** Settings: does Gmail take this app password? (before it is saved) */
export async function checkGmail(user: string, password: string) {
  try {
    (await login(serversOf({}), user, password)).close();
  } catch (e) {
    if (e instanceof ImapError) throw new MailError(e.message, e.status);
    throw e;
  }
}

function touch(id: string, c: Conn) {
  if (c.idle) clearTimeout(c.idle);
  c.idle = setTimeout(() => closeMailbox(id), IDLE_MS);
  c.idle.unref();
  return c;
}

/** Close an account's connection, or all. */
export function closeMailbox(id?: string) {
  for (const [k, c] of conns) {
    if (id !== undefined && k !== id) continue;
    if (c.idle) clearTimeout(c.idle);
    c.imap.close();
    conns.delete(k);
  }
}

/** Run `fn` on the account's connection; a dropped connection is opened again once. */
async function withImap<T>(a: Account, who: Who, fn: (c: Conn) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const c = await open(a, who);
    try {
      return await fn(c);
    } catch (e) {
      if (attempt === 0 && c.imap.closed) {
        conns.delete(a.id);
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

type Of = { account?: string };
export async function mailFolders(o: Of, who: Who) {
  const p = await pick(o);
  if (isMs(p.a.provider)) return { ...about(p), gmail: false, folders: (await graph.folders(p.a)).map(({ path: q, name, role }) => ({ path: q, name, role })) };
  return withImap(p.a, who, async (c) => ({ ...about(p, c.account), gmail: c.imap.gmail, folders: (await folders(c)).filter((f) => f.selectable).map(({ path: p, name, role }) => ({ path: p, name, role })) }));
}

export async function mailRows(a: { folder?: string; query?: string; page?: number; size?: number; ids?: string[] } & Of, who: Who) {
  const p = await pick(a);
  const size = Math.max(1, Math.min(50, a.size ?? 10));
  if (isMs(p.a.provider)) {
    const r = await graph.rows(p.a, { ...a, size, ids: p.ids.length ? p.ids : undefined });
    return { ...about(p), ...r, rows: withIds(p.a, r.rows) };
  }
  return withImap(p.a, who, async (c) => {
    if (a.ids?.length) {
      const rows: Row[] = [];
      for (const id of p.ids.slice(0, 50)) {
        const at = await locate(c, id);
        if (!at) continue;
        await select(c, at.folder);
        rows.push(...(await fetchRows(c, at.folder, [at.uid])));
      }
      return { ...about(p, c.account), folder: null, total: rows.length, page: 1, pages: 1, rows: withIds(p.a, rows) };
    }
    const f = await folderOf(c, a.folder);
    await select(c, f);
    const uids = (a.query?.trim() ? await uidSearch(c, gmailRaw(c, a.query.trim())) : await uidSearch(c, ['ALL'])).sort((x, y) => y - x);
    const pages = Math.max(1, Math.ceil(uids.length / size));
    const page = Math.max(1, Math.min(pages, a.page ?? 1));
    const want = uids.slice((page - 1) * size, page * size);
    const rows = (await fetchRows(c, f, want)).sort((x, y) => y.uid - x.uid);
    return { ...about(p, c.account), folder: { path: f.path, name: f.name, role: f.role }, total: uids.length, page, pages, rows: withIds(p.a, rows) };
  });
}

export async function mailMessage(a: { id: string; max_bytes?: number } & Of, who: Who) {
  const p = await pick({ account: a.account, ids: [a.id] });
  if (isMs(p.a.provider)) {
    const r = await graph.message(p.a, p.ids[0]!, a.max_bytes);
    return { ...about(p), ...r, id: full(p.a, r.id) };
  }
  return withImap(p.a, who, async (c) => {
    const at = await locate(c, p.ids[0]!);
    if (!at) throw new MailError(`no message ${a.id} (moved or deleted?)`, 404);
    await select(c, at.folder);
    const head = (await fetchRows(c, at.folder, [at.uid]))[0];
    if (!head) throw new MailError(`no message ${a.id}`, 404);
    if (head.size > MAX_MESSAGE) throw new MailError(`message ${a.id} is too large (${Math.round(head.size / 1048576)} MB)`, 413);
    const part = a.max_bytes ? `<0.${Math.max(1024, Math.min(MAX_MESSAGE, a.max_bytes))}>` : '';
    const [row] = await fetchRows(c, at.folder, [at.uid], ` BODY.PEEK[]${part}`);
    return { ...about(p, c.account), ...row!, id: full(p.a, row!.id) };
  });
}

export async function mailThread(a: { id: string; limit?: number } & Of, who: Who) {
  const p = await pick({ account: a.account, ids: [a.id] });
  const limit = Math.max(1, Math.min(30, a.limit ?? 15));
  if (isMs(p.a.provider)) {
    const r = await graph.thread(p.a, p.ids[0]!, limit, THREAD_PART);
    return { ...about(p), ...r, messages: withIds(p.a, r.messages) };
  }
  return withImap(p.a, who, async (c) => {
    const at = await locate(c, p.ids[0]!);
    if (!at) throw new MailError(`no message ${a.id}`, 404);
    await select(c, at.folder);
    const [head] = await fetchRows(c, at.folder, [at.uid]);
    if (!head?.thread) {
      const [one] = await fetchRows(c, at.folder, [at.uid], ` BODY.PEEK[]<0.${THREAD_PART}>`);
      return { ...about(p, c.account), thread: '', total: 1, messages: withIds(p.a, one ? [one] : []) };
    }
    const all = (await folders(c)).find((f) => f.role === 'all') ?? at.folder;
    await select(c, all);
    const uids = (await uidSearch(c, ['X-GM-THRID', head.thread])).sort((x, y) => x - y);
    const keep = uids.slice(-limit);
    const messages = (await fetchRows(c, all, keep, ` BODY.PEEK[]<0.${THREAD_PART}>`)).sort((x, y) => x.uid - y.uid);
    return { ...about(p, c.account), thread: head.thread, total: uids.length, messages: withIds(p.a, messages) };
  });
}

const ACTIONS = ['archive', 'inbox', 'read', 'unread', 'star', 'unstar', 'label', 'unlabel', 'trash'] as const;
type Action = (typeof ACTIONS)[number];

export async function mailAct(a: { ids: string[]; action: Action; label?: string } & Of, who: Who) {
  if ((a.action === 'label' || a.action === 'unlabel') && !a.label?.trim()) throw new MailError(`${a.action} needs a label name`, 400);
  const p = await pick(a);
  const said = { action: a.action, ...(a.label ? { label: a.label } : {}) };
  if (isMs(p.a.provider)) {
    const r = await graph.act(p.a, p.ids.slice(0, 100), a.action, a.label?.trim());
    return { ...said, done: r.done.map((x) => full(p.a, x)), missing: r.missing.map((x) => full(p.a, x)) };
  }
  return withImap(p.a, who, async (c) => {
    const fs_ = await folders(c);
    const trash = fs_.find((f) => f.role === 'trash');
    const done: string[] = [];
    const missing: string[] = [];
    for (const id of p.ids.slice(0, 100)) {
      const at = await locate(c, id);
      if (!at) {
        missing.push(full(p.a, id));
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
      done.push(full(p.a, id));
    }
    return { ...said, done, missing };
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

export async function mailAppendDraft(a: { raw: string; replace_id?: string } & Of, who: Who) {
  const raw0 = Buffer.from(a.raw, 'base64');
  if (!raw0.length || raw0.length > 25 * 1024 * 1024) throw new MailError('a draft must be between 1 byte and 25 MB', 400);
  const p = await pick({ account: a.account, ids: [a.replace_id], must: !a.replace_id });
  if (isMs(p.a.provider)) {
    const r = await graph.appendDraft(p.a, fromAccount(raw0, p.a.address), p.ids[0]);
    return { ...r, id: full(p.a, r.id), ...about(p) };
  }
  const replace = p.ids[0];
  return withImap(p.a, who, async (c) => {
    const raw = fromAccount(raw0, c.account);
    const drafts = (await folders(c)).find((f) => f.role === 'drafts');
    if (!drafts) throw new MailError('this mailbox has no Drafts folder', 409);
    const r = await c.imap.command(['APPEND', mailboxArg(drafts.path), '(\\Draft \\Seen)', { literal: raw }], 'APPEND');
    const uid = Number(r.text.match(/APPENDUID \d+ (\d+)/i)?.[1]);
    c.selected = null;
    await select(c, drafts);
    const [row] = uid ? await fetchRows(c, drafts, [uid]) : [];
    if (replace && replace !== row?.id) {
      const old = await locate(c, replace, ['drafts']);
      if (old) {
        await select(c, old.folder, true);
        const trash = (await folders(c)).find((f) => f.role === 'trash');
        if (trash) await c.imap.command(['UID', c.imap.caps.has('MOVE') ? 'MOVE' : 'COPY', String(old.uid), mailboxArg(trash.path)], 'MOVE');
      }
    }
    return { id: full(p.a, row?.id ?? ''), thread: row?.thread ?? '', ...about(p, c.account) };
  });
}

// ---------------------------------------------------------------- sending (approval enforced here)

const ledgerFile = () => path.join(paths.state, 'mail-sent.json');
/** One per approval: "sending" from before the message is handed over, "sent" after it (an older entry has no state: sent). */
type Entry = { state?: 'sending' | 'sent'; draft_id: string; account?: string; to: string[]; subject: string; at: string };
function ledger(): Record<string, Entry> {
  try {
    return JSON.parse(fs.readFileSync(ledgerFile(), 'utf8'));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new MailError(`the list of sent mails (${ledgerFile()}) can’t be read: ${(e as Error).message}. Nothing was sent`, 500);
  }
}
function note(approvalId: string, e: Entry | null) {
  const all = ledger();
  if (e) all[approvalId] = e;
  else delete all[approvalId];
  atomicWrite(ledgerFile(), JSON.stringify(all, null, 2), 0o600);
}
const maybeSent = (approvalId: string, e: Pick<Entry, 'draft_id' | 'to'>) => `draft ${e.draft_id} to ${e.to.join(', ')} may have been sent: the connection or Kriya stopped before the answer came. Look in Sent first; if it is not there, ask for a new approval (${approvalId} is used up)`;

/**
 * Hand a message over, once: the ledger has it before, and nothing here repeats it. Only an error that says nothing was
 * accepted (`refused`: smtp.ts, msgraph.ts) frees the approval again; after any other it may have been sent.
 */
async function handOver(approvalId: string, e: Entry, send: () => Promise<unknown>) {
  try {
    note(approvalId, { ...e, state: 'sending' });
  } catch (err) {
    throw err instanceof MailError ? err : new MailError(`the list of sent mails can’t be saved (${(err as Error).message}). Nothing was sent`, 500);
  }
  const later = (x: Entry | null) => {
    try {
      note(approvalId, x);
    } catch (err) {
      console.error(`mail: approval ${approvalId} stays at "sending" (used): ${(err as Error).message}`);
    }
  };
  try {
    await send();
  } catch (err) {
    if (!(err as { refused?: boolean }).refused) throw new MailError(maybeSent(approvalId, e), 502);
    later(null);
    throw err instanceof SmtpError ? new MailError(err.message, err.status) : err;
  }
  later({ ...e, state: 'sent' });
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
  // (Drafts:12 is not named by Drafts:123.)
  const id = squash(draftId);
  if (!text.split(id).slice(1).some((rest) => !/^[\p{L}\p{N}~]/u.test(rest))) return `it does not name draft ${draftId}`;
  const missing = to.filter((t) => !text.includes(t));
  if (missing.length) return `it does not name the recipient${missing.length > 1 ? 's' : ''} ${missing.join(', ')}`;
  if (squash(subject) && !text.includes(squash(subject))) return `it does not name the subject "${subject}"`;
  return null;
}

/**
 * The sender an approval names: the "From:" line of its details, above the subject (what comes after is the mail's own text).
 * Null when it names exactly this address; else what is wrong. `needed`: a line must be there.
 */
export function senderMismatch(details: string, address: string, needed: boolean): string | null {
  const lines = details.split(/\r?\n/);
  const end = lines.findIndex((l) => /^\s*(subject\s*:|$)/i.test(l));
  const from = lines.slice(0, end < 0 ? undefined : end).filter((l) => /^\s*from\s*:/i.test(l));
  const named = [...new Set(from.flatMap(addresses))];
  if (!from.length) return needed ? `it does not say it is sent from ${address} (a line "From: ${address}" above the subject)` : null;
  return named.length === 1 && named[0] === address.toLowerCase() ? null : `it is for a mail from ${named.join(', ') || 'nobody'}, and this one goes from ${address}`;
}

type Approved = ReturnType<typeof canvas.getApproval>;
/** The approvals a send is under way for: two calls at the same moment are still one send. */
const underWay = new Set<string>();

export async function mailSend(a: { draft_id: string; approval_id: string } & Of, who: Who) {
  if (who === 'panel') throw new MailError('the app cannot send: ask the assistant, which asks for your approval', 403);
  let approval: Approved;
  try {
    approval = canvas.getApproval(a.approval_id);
  } catch {
    throw new MailError(`no approval ${a.approval_id}: ask the user first (request_approval)`, 403);
  }
  if (approval.status !== 'approved') throw new MailError(`approval ${a.approval_id} is "${approval.status}", not approved: nothing was sent`, 403);
  if (underWay.has(a.approval_id)) throw new MailError(`approval ${a.approval_id} is being used for a send right now`, 409);
  const used = ledger()[a.approval_id];
  if (used?.state === 'sending') throw new MailError(maybeSent(a.approval_id, used), 409);
  if (used) throw new MailError(`approval ${a.approval_id} was already used to send draft ${used.draft_id} at ${used.at}: ask again to send another`, 409);
  underWay.add(a.approval_id);
  try {
    const p = await pick({ account: a.account, ids: [a.draft_id], must: true });
    const local = p.ids[0]!;
    const sent = isMs(p.a.provider) ? await sendGraph(p, local, a, approval, who) : await sendImap(p, local, a, approval, who);
    return { sent: true, to: sent.to, subject: sent.subject, approval_id: a.approval_id, ...(p.all.length > 1 || !p.a.first ? { account: sent.account } : {}) };
  } finally {
    underWay.delete(a.approval_id);
  }
}

/** The last word before a mail goes out, for every kind of account: the approval is for this sender, draft, people and subject. */
function mayGo(p: Picked, address: string, approval: Approved, a: { draft_id: string; approval_id: string }, who: { session: string }, to: string[], subject: string) {
  if (!to.length) throw new MailError('the draft has no recipients', 400);
  // The first Gmail needs no From line in an approval that was asked for while it was the only account.
  const alone = !!p.a.first && !p.all.some((x) => x.id !== p.a.id && (!x.addedAt || x.addedAt <= approval.createdAt));
  const why = approvalMismatch(approval, a.draft_id, to, subject) ?? senderMismatch(approval.details, address, !alone);
  if (why) throw new MailError(`approval ${a.approval_id} does not match this draft: ${why}. Nothing was sent; ask for an approval that names the draft id, ${alone ? '' : 'the account it is sent from, '}every recipient and the subject`, 403);
  // The guard (guard.ts) as for every outward tool: never from an untrusted worker; the approval's recorded action,
  // target and recipients must match; new recipients named; the per-hour limit; the audit.
  try {
    guard.outwardCheck(who.session, { approval_id: a.approval_id, action: 'mail.send', tool: 'mail', recipients: to, target: a.draft_id, account: address });
  } catch (e) {
    if (e instanceof guard.GuardError) throw new MailError(`${e.message}. Nothing was sent`, e.status);
    throw e;
  }
}

async function sendGraph(p: Picked, local: string, a: { draft_id: string; approval_id: string }, approval: Approved, who: { session: string }) {
  const d = await graph.draftToSend(p.a, local);
  // The people in the message itself (what is delivered) are among those checked.
  const block = headerBlock(d.raw);
  const extra = ['to', 'cc', 'bcc'].flatMap((h) => addresses(header(block, h))).filter((x) => !d.to.includes(x));
  if (extra.length) throw new MailError(`the draft’s message names ${extra.join(', ')}, Outlook’s list of recipients does not. Nothing was sent`, 409);
  mayGo(p, p.a.address, approval, a, who, d.to, d.subject);
  // Graph delivers to the Bcc line and takes it out itself: it has to be there.
  const lost = d.bcc.length && !/^bcc:/im.test(block);
  // (X-Unsent marks a draft file: not for the people who get it.)
  const raw = Buffer.from(d.raw.toString('latin1').replace(/^((?:[^\r\n]+\r?\n)*?)X-Unsent:[^\r\n]*\r?\n/i, '$1'), 'latin1');
  const sent = { to: d.to, subject: d.subject, account: p.a.address };
  await handOver(a.approval_id, { draft_id: a.draft_id, ...sent, at: new Date().toISOString() }, () => d.send(lost ? Buffer.concat([Buffer.from(`Bcc: ${d.bcc.join(', ')}\r\n`), raw]) : raw));
  await d.after();
  return sent;
}

async function sendImap(p: Picked, local: string, a: { draft_id: string; approval_id: string }, approval: Approved, who: { session: string }) {
  // withImap runs its function again after a lost connection: the draft is read in it, the send is outside.
  const { raw, account } = await withImap(p.a, who, async (c) => {
    const at = await locate(c, local, ['drafts']);
    const [row] = at?.folder.role === 'drafts' ? (await select(c, at.folder), await fetchRows(c, at.folder, [at.uid], ' BODY.PEEK[]')) : [];
    if (!row) throw new MailError(`no draft ${a.draft_id} in Drafts (edited since? its id changes with every save)`, 404);
    return { raw: Buffer.from(row.body ?? '', 'base64'), account: c.account };
  });
  const block = headerBlock(raw);
  const to = [...new Set(['to', 'cc', 'bcc'].flatMap((h) => addresses(header(block, h))))];
  const sent = { to, subject: header(block, 'subject'), account };
  mayGo(p, account, approval, a, who, to, sent.subject);
  // Without Bcc (the recipients get it from RCPT TO).
  const out = Buffer.from(raw.toString('latin1').replace(/^Bcc:.*(\r?\n[ \t].*)*\r?\n/im, ''), 'latin1');
  const s = serversOf(p.a);
  let cred: Cred | null = await credential(p.a, who, 'sending');
  try {
    await handOver(a.approval_id, { draft_id: a.draft_id, ...sent, at: new Date().toISOString() }, () => sendMail({ host: s.smtpHost, port: s.smtpPort, tls: s.smtpTls, user: cred!.user, password: cred!.password, from: account, to, raw: out }));
  } finally {
    cred = null;
  }
  // It is sent. The rest is tidying, each once: Gmail files what it sends in Sent by itself, another server gets a copy.
  const tidy = async (fn: (c: Conn) => Promise<unknown>) => {
    try {
      await fn(await open(p.a, who));
    } catch {}
  };
  await tidy(async (c) => {
    const box = c.imap.gmail ? null : (await folders(c)).find((f) => f.role === 'sent');
    if (box) await c.imap.command(['APPEND', mailboxArg(box.path), '(\\Seen)', { literal: out }], 'APPEND');
  });
  await tidy(async (c) => {
    const trash = (await folders(c)).find((f) => f.role === 'trash');
    const at = trash ? await locate(c, local, ['drafts']) : null;
    if (!at) return;
    await select(c, at.folder, true);
    await c.imap.command(['UID', c.imap.caps.has('MOVE') ? 'MOVE' : 'COPY', String(at.uid), mailboxArg(trash!.path)], 'MOVE');
  });
  return sent;
}

// ---------------------------------------------------------------- verbs (tools only) and the app's routes

const run = <A>(fn: (a: A, who: Who) => Promise<unknown>) => (a: A, c: Caller) => fn(a, { session: c.session });
/** One that changes the mailbox: an open mail app hears of it. */
const told = <A>(fn: (a: A, who: Who) => Promise<unknown>) => (a: A, c: Caller) => run(fn)(a, c).then((r) => (dataChanged({ tool: canonicalSlug('gmail') }), r));
const id = z.string().min(1).max(200);
const account = z.string().max(254).optional();

export const MAIL_VERBS = {
  mailbox_folders: { description: 'Mail tool: the account and its folders and labels.', input: { account }, roles: [] as Caller['role'][], forTools: true, run: run(mailFolders) },
  mailbox_rows: {
    description: 'Mail tool: a page of header rows of a folder or label (optionally a search), or rows by id.',
    input: { account, folder: z.string().max(200).optional(), query: z.string().max(1000).optional(), page: z.number().int().min(1).max(100000).optional(), size: z.number().int().min(1).max(50).optional(), ids: z.array(id).max(50).optional() },
    roles: [] as Caller['role'][],
    forTools: true,
    run: run(mailRows),
  },
  mailbox_message: { description: 'Mail tool: one message, raw (base64).', input: { account, id, max_bytes: z.number().int().optional() }, roles: [] as Caller['role'][], forTools: true, run: run(mailMessage) },
  mailbox_thread: { description: 'Mail tool: the messages of a thread (the start of each, raw).', input: { account, id, limit: z.number().int().min(1).max(30).optional() }, roles: [] as Caller['role'][], forTools: true, run: run(mailThread) },
  mailbox_act: {
    description: 'Mail tool: archive, inbox, read, unread, star, unstar, label, unlabel or trash (to the Bin) messages.',
    input: { account, ids: z.array(id).min(1).max(100), action: z.enum(ACTIONS), label: z.string().max(200).optional() },
    roles: [] as Caller['role'][],
    forTools: true,
    run: told(mailAct),
  },
  mailbox_append_draft: { description: 'Mail tool: save a draft (raw RFC 822, base64) in Drafts, replacing an older one.', input: { account, raw: z.string().max(36_000_000), replace_id: id.optional() }, roles: [] as Caller['role'][], forTools: true, run: told(mailAppendDraft) },
  mailbox_send: {
    description: 'Mail tool: send a draft, only with an APPROVED approval that names the draft id, the sending account, every recipient and the subject (each approval sends once).',
    input: { account, draft_id: id, approval_id: z.string().min(1).max(64) },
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

/** POST /api/mail/<op> for the mail app, as the signed-in owner (not a shared viewer). No send. */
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

/** Tests: forget the connections and the consent. */
export const _resetMailbox = () => (closeMailbox(), consent.clear(), graph._resetGraph());
