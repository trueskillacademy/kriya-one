import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { paths } from './config.ts';
import { type Account, accessToken, GRAPH, MailError } from './mailaccounts.ts';
import { atomicWrite } from './store.ts';

// MAIL1 · An Outlook or Microsoft 365 mailbox for the mail tool, through Microsoft Graph with the account's own sign-in
// (mailaccounts.ts). It answers in the shape mailbox.ts gives for Gmail (header blocks, the message as base64), so the
// tool and its app parse, trim and wrap both the same way. What differs from Gmail, and what is done about it:
//
//   ids      Graph's are long: the tool gets a short one (16 hex), kept in state/mail-ids.json with its account, so it
//            can't be used on another account's mailbox. Graph is asked for ids that stay when a message moves.
//   drafts   Outlook keeps a draft's id when it is edited (Gmail gives a new one with every save), so a draft's id here ends
//            in a fingerprint of its sender, recipients, reply address, subject, body and attachments. An approval names
//            that id: whatever is changed after it was asked for, the send is refused.
//   sending  the message is read, checked and sent as those bytes (sendMail with MIME); never "send that draft", which would
//            send what the draft is a moment later.
//   Bin      Deleted Items. Nothing is ever deleted: there is no DELETE in this file.
//   labels   Outlook's categories.

const SELECT = 'id,conversationId,internetMessageId,parentFolderId,isDraft,isRead,hasAttachments,receivedDateTime,from,toRecipients,ccRecipients,bccRecipients,subject,flag,categories';
const IDS_MAX = 3000;
const SEARCH_MAX = 250;
const FOLDERS_MS = 5 * 60_000;
type Addr = { emailAddress?: { name?: string; address?: string } };
type Msg = Record<string, any> & { id: string; from?: Addr; toRecipients?: Addr[]; ccRecipients?: Addr[]; bccRecipients?: Addr[]; replyTo?: Addr[]; categories?: string[] };
export type Folder = { id: string; path: string; name: string; role: string | null };

// ---------------------------------------------------------------- one request

// `once` (sendMail): never repeated unless Microsoft said it took nothing (429, 401). An error with `refused` says that too;
// any other may have been sent.
type Req = { method?: string; body?: string; type?: string; raw?: boolean; once?: boolean };
const refused = <E>(e: E) => Object.assign(e as object, { refused: true }) as E;
async function graph(a: Account, p: string, o: Req = {}): Promise<any> {
  for (let attempt = 0, fresh = false; ; attempt++) {
    const token = await accessToken(a.id, fresh).catch((e) => Promise.reject(refused(e)));
    let r: Response;
    try {
      r = await fetch(GRAPH() + p, {
        method: o.method ?? 'GET',
        redirect: 'error', // the token goes nowhere else
        headers: { authorization: `Bearer ${token}`, prefer: 'IdType="ImmutableId"', ...(o.body !== undefined ? { 'content-type': o.type ?? 'application/json' } : {}) },
        body: o.body,
        signal: AbortSignal.timeout(60_000),
      });
    } catch {
      throw new MailError('can’t reach Microsoft (Outlook): check the internet connection and try again', 502);
    }
    if (r.ok) return o.raw ? Buffer.from(await r.arrayBuffer()) : ((await r.json().catch(() => null)) as any);
    if (r.status === 401 && attempt === 0) {
      fresh = true;
      continue;
    }
    // Busy: once more after the pause it asks for. (A 429 took nothing; a 503 doesn't say.)
    const pause = Number(r.headers.get('retry-after') ?? 2);
    if ((r.status === 429 || (r.status === 503 && !o.once)) && attempt < 2 && pause <= 10) {
      await new Promise((d) => setTimeout(d, pause * 1000));
      fresh = false;
      continue;
    }
    const code = String(((await r.json().catch(() => null)) as any)?.error?.code ?? r.status).replace(/[^\w.-]/g, '').slice(0, 60);
    const no = (text: string, status: number) => (r.status < 500 ? refused(new MailError(text, status)) : new MailError(text, status));
    if (r.status === 404) throw no('not found in Outlook (moved or deleted?)', 404);
    if (r.status === 429 || r.status === 503) throw no('Outlook is busy: try again in a minute', 503);
    if (r.status === 401 || r.status === 403) throw no(`Microsoft doesn’t allow this for ${a.address} (${code})`, 403);
    throw no(`Outlook refused the request (${code})`, 502);
  }
}
const qs = (q: Record<string, string | number | undefined>) => Object.entries(q).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join('&');
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;

// ---------------------------------------------------------------- short ids

let ids: Map<string, [string, string]> | null = null;
const idsFile = () => path.join(paths.state, 'mail-ids.json');
function known() {
  if (!ids) {
    try {
      ids = new Map(Object.entries(JSON.parse(fs.readFileSync(idsFile(), 'utf8'))));
    } catch {
      ids = new Map();
    }
  }
  return ids;
}
const hash = (s: string, n: number) => crypto.createHash('sha256').update(s).digest('hex').slice(0, n);
function shorten(a: Account, long: string[]): string[] {
  const k = known();
  let made = false;
  const out = long.map((id) => {
    const s = hash(`${a.id}\n${id}`, 16);
    if (!k.has(s)) k.set(s, [a.id, id]), (made = true);
    return s;
  });
  if (made) {
    for (const old of k.keys()) if (k.size > IDS_MAX) k.delete(old);
      else break;
    atomicWrite(idsFile(), JSON.stringify(Object.fromEntries(k)), 0o600);
  }
  return out;
}
/** An id of the tool's: Graph's id, and the fingerprint when it is a draft's. */
function longOf(a: Account, id: string): { id: string; print: string | null } | null {
  const m = id.match(/^([0-9a-f]{16})(?:~([0-9a-f]{20}))?$/);
  const hit = m ? known().get(m[1]!) : undefined;
  return hit && hit[0] === a.id ? { id: hit[1], print: m![2] ?? null } : null;
}
const gone = (id: string) => new MailError(`no message ${id} (moved, deleted, or listed long ago: list it again)`, 404);
export const _resetGraph = () => ((ids = null), folderCache.clear());

// ---------------------------------------------------------------- a message, in the shape of mailbox.ts

const line = (s: unknown) => String(s ?? '').replace(/[\r\n\0]+/g, ' ').trim();
const word = (s: string) => (/^[\x20-\x7e]*$/.test(s) && !s.includes('=?') ? s : `=?UTF-8?B?${Buffer.from(s).toString('base64')}?=`);
const who = (x: Addr | undefined) => {
  const e = x?.emailAddress ?? {};
  const name = line(e.name);
  const address = line(e.address);
  return !name || name === address ? address : `${/^[\x20-\x7e]*$/.test(name) && !name.includes('=?') ? `"${name.replace(/["\\]/g, '')}"` : word(name)} <${address}>`;
};
const whos = (l: Addr[] | undefined) => (l ?? []).map(who).filter(Boolean).join(', ');
const mails = (l: Addr[] | undefined) => (l ?? []).map((x) => line(x.emailAddress?.address).toLowerCase()).filter(Boolean);
function headersOf(m: Msg) {
  const h = [
    `From: ${who(m.from)}`,
    `To: ${whos(m.toRecipients)}`,
    ...(m.ccRecipients?.length ? [`Cc: ${whos(m.ccRecipients)}`] : []),
    `Subject: ${word(line(m.subject))}`,
    `Date: ${new Date(m.receivedDateTime ?? Date.now()).toUTCString()}`,
    ...(m.internetMessageId ? [`Message-ID: ${line(m.internetMessageId)}`] : []),
    ...(m.hasAttachments ? ['Content-Type: multipart/mixed'] : []),
  ];
  return `${h.join('\r\n')}\r\n\r\n`;
}
const rowsOf = (a: Account, l: Msg[], folders: Folder[]) => {
  const short = shorten(a, l.map((m) => m.id));
  return l.map((m, i) => ({
    id: short[i]!,
    thread: m.conversationId ? hash(m.conversationId, 12) : '',
    uid: 0,
    folder: folders.find((f) => f.id === m.parentFolderId)?.path ?? '',
    flags: [m.isRead ? '\\Seen' : '', m.flag?.flagStatus === 'flagged' ? '\\Flagged' : '', m.isDraft ? '\\Draft' : ''].filter(Boolean),
    labels: (m.categories ?? []).map(String),
    date: String(m.receivedDateTime ?? ''),
    size: 0,
    headers: headersOf(m),
  }));
};

// ---------------------------------------------------------------- folders

const WELL: [string, string][] = [['inbox', 'inbox'], ['drafts', 'drafts'], ['sentitems', 'sent'], ['deleteditems', 'trash'], ['junkemail', 'spam'], ['archive', 'archive']];
const ALIAS: Record<string, string> = { inbox: 'inbox', starred: 'starred', flagged: 'starred', sent: 'sent', 'sent mail': 'sent', 'sent items': 'sent', drafts: 'drafts', draft: 'drafts', trash: 'trash', bin: 'trash', 'deleted items': 'trash', spam: 'spam', junk: 'spam', all: 'all', 'all mail': 'all', archive: 'archive' };
const folderCache = new Map<string, { at: number; list: Folder[] }>();
export async function folders(a: Account): Promise<Folder[]> {
  const c = folderCache.get(a.id);
  if (c && Date.now() - c.at < FOLDERS_MS) return c.list;
  const [top, ...well] = await Promise.all([
    graph(a, `/me/mailFolders?${qs({ $top: 100, $expand: 'childFolders' })}`),
    ...WELL.map(([w, role]) => graph(a, `/me/mailFolders/${w}`).then((f) => [String(f.id), role] as const, (e) => (e instanceof MailError && e.status === 404 ? null : Promise.reject(e)))),
  ]);
  const roles = new Map(well.filter((x): x is readonly [string, string] => !!x));
  const out: Folder[] = [];
  for (const f of top.value ?? []) {
    const name = line(f.displayName);
    out.push({ id: f.id, path: name, name, role: roles.get(f.id) ?? null });
    for (const k of f.childFolders ?? []) out.push({ id: k.id, path: `${name}/${line(k.displayName)}`, name: line(k.displayName), role: roles.get(k.id) ?? null });
  }
  folderCache.set(a.id, { at: Date.now(), list: out });
  return out;
}

// ---------------------------------------------------------------- lists and searches

const ONLY = 'Outlook knows from:, to:, cc:, subject:, filename:, label:, is:unread, is:read, is:starred, has:attachment, newer_than:, older_than:, after:, before: and words';
type Find = { search: string[]; filter: string[]; keep: ((m: Msg) => boolean)[] };
/** Gmail's search words, as the mail tool speaks them, for Graph: a full-text search ($search), else filters. */
function find(q: string): Find {
  const f: Find = { search: [], filter: [], keep: [] };
  const both = (filter: string, keep: (m: Msg) => boolean) => (f.filter.push(filter), f.keep.push(keep));
  const kql = (s: string) => (/^[\p{L}\p{N}@._+-]+$/u.test(s) ? s : `"${s.replace(/["\\]/g, ' ').trim()}"`);
  const day = (k: string, v: string) => {
    const rel = v.match(/^(\d{1,4})([dmy])$/i);
    const t = rel ? Date.now() - Number(rel[1]) * { d: 1, m: 30, y: 365 }[rel[2]!.toLowerCase() as 'd' | 'm' | 'y'] * 86_400_000 : Date.parse(`${v.replace(/\//g, '-').replace(/\b(\d)\b/g, '0$1')}T00:00:00Z`);
    if (!Number.isFinite(t) || !!rel !== /_than$/.test(k)) throw new MailError(`${k}:${v} is not a date the search understands`, 400);
    return new Date(t).toISOString();
  };
  for (const t of q.matchAll(/(-?)(?:([a-z_]+):)?("[^"]*"|\([^)]*\)|[^\s"]+)/gi)) {
    const [, not, key0, val0] = t as unknown as [string, string, string | undefined, string];
    const key = key0?.toLowerCase();
    const v = val0.replace(/^"|"$/g, '').trim();
    if (!v) continue;
    const no = not ? 'NOT ' : '';
    const unsupported = () => new MailError(`${not}${key}: doesn’t work in Outlook. ${ONLY}`, 400);
    if (!key) f.search.push(v === 'OR' || v === 'AND' ? v : `${no}${kql(v)}`);
    else if (['from', 'to', 'cc', 'subject'].includes(key)) f.search.push(`${no}${key}:${kql(v)}`);
    else if (key === 'filename') f.search.push(`${no}attachment:${kql(v)}`);
    else if (not) throw unsupported();
    else if (key === 'is' && /^(unread|read)$/i.test(v)) both(`isRead eq ${/^read$/i.test(v)}`, (m) => !!m.isRead === /^read$/i.test(v));
    else if (key === 'is' && /^(starred|flagged)$/i.test(v)) both("flag/flagStatus eq 'flagged'", (m) => m.flag?.flagStatus === 'flagged');
    else if (key === 'has' && /^attachments?$/i.test(v)) both('hasAttachments eq true', (m) => !!m.hasAttachments);
    else if (key === 'label') both(`categories/any(c:c eq ${lit(v)})`, (m) => (m.categories ?? []).some((c) => c.toLowerCase() === v.toLowerCase()));
    else if (key === 'newer_than' || key === 'after') {
      const d = day(key, v);
      both(`receivedDateTime ge ${d}`, (m) => m.receivedDateTime >= d);
    } else if (key === 'older_than' || key === 'before') {
      const d = day(key, v);
      both(`receivedDateTime lt ${d}`, (m) => m.receivedDateTime < d);
    } else if (['is', 'has', 'in', 'larger', 'smaller', 'size', 'category', 'list', 'deliveredto', 'rfc822msgid', 'bcc'].includes(key)) throw unsupported();
    else f.search.push(`${no}${kql(`${key} ${v}`)}`);
  }
  return f;
}
/** "a b OR c" → "a AND b OR c". */
const joined = (w: string[]) => w.reduce((s, x, i) => (i === 0 ? x : `${s}${/^(OR|AND)$/.test(x) || /^(OR|AND)$/.test(w[i - 1]!) ? ' ' : ' AND '}${x}`), '');

export async function rows(a: Account, o: { folder?: string; query?: string; page?: number; size: number; ids?: string[] }) {
  const all = await folders(a);
  if (o.ids?.length) {
    const got = await Promise.all(o.ids.slice(0, 50).map((id) => { const l = longOf(a, id); return l ? get(a, l.id).catch((e) => (e.status === 404 ? null : Promise.reject(e))) : null; }));
    const r = rowsOf(a, got.filter((m): m is Msg => !!m), all);
    return { folder: null, total: r.length, page: 1, pages: 1, rows: r };
  }
  const want = (o.folder ?? 'inbox').trim();
  const role = ALIAS[want.toLowerCase()];
  const low = want.toLowerCase();
  const f = (role && all.find((x) => x.role === role)) || all.find((x) => x.path.toLowerCase() === low) || all.find((x) => x.name.toLowerCase() === low) || null;
  const q = find(o.query?.trim() ?? '');
  let shown = f ? { path: f.path, name: f.name, role: f.role } : { path: want, name: want, role: role ?? null };
  if (!f && role === 'starred') q.filter.push("flag/flagStatus eq 'flagged'"), q.keep.push((m) => m.flag?.flagStatus === 'flagged');
  else if (!f && role !== 'all') {
    // Not a folder: a category of that name, if anything has it.
    const has = (await graph(a, `/me/messages?${qs({ $top: 1, $select: 'id,categories', $filter: `categories/any(c:c eq ${lit(want)})` })}`)).value?.[0];
    if (!has) throw new MailError(`no folder or label "${want}" (see the folders: ${all.map((x) => x.role ?? x.path).join(', ')}, starred, all)`, 404);
    q.filter.push(`categories/any(c:c eq ${lit(want)})`), q.keep.push((m) => (m.categories ?? []).some((c) => c.toLowerCase() === low));
    shown = { path: want, name: want, role: null };
  }
  const base = `/me${f ? `/mailFolders/${encodeURIComponent(f.id)}` : ''}/messages`;
  const pagesOf = (n: number) => Math.max(1, Math.ceil(n / o.size));
  if (q.search.length) {
    // $search goes with no filter, order or skip: the newest SEARCH_MAX hits, the rest of the question asked here.
    const r = await graph(a, `${base}?${qs({ $search: `"${joined(q.search).replace(/"/g, '\\"')}"`, $top: SEARCH_MAX, $select: SELECT })}`);
    const hits = ((r.value ?? []) as Msg[]).filter((m) => q.keep.every((k) => k(m))).sort((x, y) => (x.receivedDateTime < y.receivedDateTime ? 1 : -1));
    const page = Math.min(pagesOf(hits.length), o.page ?? 1);
    return { folder: shown, total: hits.length, page, pages: pagesOf(hits.length), rows: rowsOf(a, hits.slice((page - 1) * o.size, page * o.size), all), ...((r.value ?? []).length >= SEARCH_MAX ? { more: true } : {}) };
  }
  // (Graph wants the property it orders by first in the filter.)
  const filter = q.filter.length ? [...(q.filter[0]!.startsWith('receivedDateTime') ? [] : ['receivedDateTime ge 1900-01-01T00:00:00Z']), ...q.filter].join(' and ') : undefined;
  const list = (page: number) => graph(a, `${base}?${qs({ $filter: filter, $orderby: 'receivedDateTime desc', $top: o.size, $skip: (page - 1) * o.size, $count: 'true', $select: SELECT })}`);
  let page = o.page ?? 1;
  let r = await list(page);
  const total = Number(r['@odata.count'] ?? r.value?.length ?? 0);
  if (page > pagesOf(total)) r = await list((page = pagesOf(total)));
  return { folder: shown, total, page, pages: pagesOf(total), rows: rowsOf(a, r.value ?? [], all) };
}

const at = (id: string) => `/me/messages/${encodeURIComponent(id)}`;
const get = (a: Account, id: string, more = ''): Promise<Msg> => graph(a, `${at(id)}?${qs({ $select: SELECT + more })}`);

// ---------------------------------------------------------------- a draft's fingerprint

/** What an approval is for, in 20 hex: anything of it changed, and it is another one. */
async function print(a: Account, id: string): Promise<{ m: Msg; print: string }> {
  const [m, att] = await Promise.all([get(a, id, ',replyTo,body'), graph(a, `${at(id)}/attachments?${qs({ $select: 'id,name,size,contentType,isInline' })}`)]);
  const parts = [mails(m.from ? [m.from] : []), mails(m.toRecipients), mails(m.ccRecipients), mails(m.bccRecipients), mails(m.replyTo), String(m.subject ?? ''), String(m.body?.contentType ?? ''), String(m.body?.content ?? ''), (att?.value ?? []).map((x: any) => [x.id, x.name, x.size, x.contentType, !!x.isInline])];
  return { m, print: hash(JSON.stringify(parts), 20) };
}

export async function message(a: Account, id: string, max?: number) {
  const l = longOf(a, id);
  if (!l) throw gone(id);
  const [first, raw, all] = await Promise.all([get(a, l.id), graph(a, `${at(l.id)}/$value`, { raw: true }) as Promise<Buffer>, folders(a)]);
  const row = rowsOf(a, [first], all)[0]!;
  // A draft's id says what it holds now (the approval for a send names it).
  if (first.isDraft) row.id = `${row.id}~${(await print(a, l.id)).print}`;
  const body = max ? raw.subarray(0, max) : raw;
  // The message as it is stored; Microsoft may leave a draft's Bcc line out, and a person has to see it.
  const bcc = mails(first.bccRecipients);
  const full = first.isDraft && bcc.length && !/^bcc:/im.test(raw.toString('latin1').split(/\r?\n\r?\n/)[0]!) ? Buffer.concat([Buffer.from(`Bcc: ${bcc.join(', ')}\r\n`), body]) : body;
  return { ...row, size: raw.length, body: full.toString('base64'), truncated: body.length < raw.length };
}

export async function thread(a: Account, id: string, limit: number, part: number) {
  const l = longOf(a, id);
  if (!l) throw gone(id);
  const m = await get(a, l.id);
  const [r, all] = await Promise.all([graph(a, `/me/messages?${qs({ $filter: `conversationId eq ${lit(String(m.conversationId))}`, $top: 100, $select: `${SELECT},body` })}`), folders(a)]);
  const list = ((r.value ?? []) as Msg[]).sort((x, y) => (x.receivedDateTime < y.receivedDateTime ? -1 : 1));
  const last = list.slice(-limit);
  const out = rowsOf(a, last, all).map((row, i) => {
    const b = last[i]!.body ?? {};
    // HTML stays HTML: the tool strips what is hidden in it, as in every mail.
    const head = row.headers.replace(/^Content-Type:.*\r\n/im, '').replace(/\r\n\r\n$/, '\r\n');
    const text = Buffer.from(String(b.content ?? ''));
    return { ...row, body: Buffer.from(`${head}MIME-Version: 1.0\r\nContent-Type: text/${b.contentType === 'html' ? 'html' : 'plain'}; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${text.subarray(0, part).toString('base64')}`).toString('base64'), truncated: text.length > part };
  });
  return { thread: hash(String(m.conversationId ?? ''), 12), total: list.length, messages: out };
}

export async function act(a: Account, list: string[], action: string, label?: string) {
  const done: string[] = [];
  const missing: string[] = [];
  const patch = (id: string, b: unknown) => graph(a, at(id), { method: 'PATCH', body: JSON.stringify(b) });
  const move = (id: string, destinationId: string) => graph(a, `${at(id)}/move`, { method: 'POST', body: JSON.stringify({ destinationId }) });
  for (const id of list) {
    const l = longOf(a, id);
    if (!l) {
      missing.push(id);
      continue;
    }
    try {
      if (action === 'read' || action === 'unread') await patch(l.id, { isRead: action === 'read' });
      else if (action === 'star' || action === 'unstar') await patch(l.id, { flag: { flagStatus: action === 'star' ? 'flagged' : 'notFlagged' } });
      else if (action === 'archive') await move(l.id, 'archive');
      else if (action === 'inbox') await move(l.id, 'inbox');
      else if (action === 'trash') await move(l.id, 'deleteditems');
      else {
        const now = (await get(a, l.id)).categories ?? [];
        const rest = now.filter((c) => c.toLowerCase() !== label!.toLowerCase());
        await patch(l.id, { categories: action === 'label' ? [...rest, label!] : rest });
      }
      done.push(id);
    } catch (e) {
      if (!(e instanceof MailError) || e.status !== 404) throw e;
      missing.push(id);
    }
  }
  return { done, missing };
}

export async function appendDraft(a: Account, raw: Buffer, replace?: string) {
  const made = (await graph(a, '/me/messages', { method: 'POST', type: 'text/plain', body: raw.toString('base64') })) as Msg;
  const p = await print(a, made.id);
  const old = replace ? longOf(a, replace) : null;
  if (old && old.id !== made.id && (await get(a, old.id).catch(() => null))?.isDraft) await graph(a, `${at(old.id)}/move`, { method: 'POST', body: JSON.stringify({ destinationId: 'deleteditems' }) }).catch(() => {});
  return { id: `${shorten(a, [made.id])[0]}~${p.print}`, thread: made.conversationId ? hash(made.conversationId, 12) : '' };
}

/** A draft as it is now, for a send: refused when it is not the one its id says. `send` sends those very bytes. */
export async function draftToSend(a: Account, id: string) {
  const l = longOf(a, id);
  if (!l) throw new MailError(`no draft ${id} in Drafts`, 404);
  if (!l.print) throw new MailError(`read the draft first (mail_read ${a.id}~${id}): its id there says what it holds, and the approval names that id. Nothing was sent`, 409);
  const raw = (await graph(a, `${at(l.id)}/$value`, { raw: true })) as Buffer; // before the check: what is checked last is what counts
  const now = await print(a, l.id);
  if (!now.m.isDraft) throw new MailError(`${id} is not a draft (any more)`, 404);
  if (now.print !== l.print) throw new MailError('the draft was changed after the approval was asked for: read it again and ask for a new approval. Nothing was sent', 409);
  const from = mails(now.m.from ? [now.m.from] : [])[0];
  if (from && from !== a.address.toLowerCase()) throw new MailError(`drafts are sent from ${a.address}, not ${from}`, 400);
  const bcc = mails(now.m.bccRecipients);
  const to = [...new Set([...mails(now.m.toRecipients), ...mails(now.m.ccRecipients), ...bcc])];
  return {
    raw,
    to,
    bcc,
    subject: String(now.m.subject ?? ''),
    send: (bytes: Buffer) => graph(a, '/me/sendMail', { method: 'POST', type: 'text/plain', body: bytes.toString('base64'), once: true }),
    /** After it: the draft to Deleted Items, if that works. */
    after: async () => {
      await graph(a, `${at(l.id)}/move`, { method: 'POST', body: JSON.stringify({ destinationId: 'deleteditems' }) }).catch(() => {});
    },
  };
}
