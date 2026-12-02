import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import * as canvas from './canvas.ts';
import { WorkError, workApi, vaultEnabled } from './localwork.ts';
import { paths } from './config.ts';
import { cdp, JS_AFTER, JS_FOCUSED, page, vaultFill, waitApproval, type Cdp } from './vault.ts';

// One-time codes (docs/OTP.md), agent side: the web-browser tool's browser_fill_otp calls otp_fill here with its tab's
// id. Like the vault's typing, the code goes from page to page through this server and never into the session: the
// result is one line ("filled the code from the email from <sender>"), never the code, the mail or the link.
//
//   email  the launchpad says which sender the user allowed for this page's site (otp/allow; off by default). This
//          server opens a background tab in the agent's browser (signed in to the user's Gmail), searches the mailbox
//          for that sender, opens the newest fresh message, takes the code (or, for a "link" rule, the verification
//          link on that site), closes the tab and types the code into the field focused in the session's tab (or
//          opens the link there)
//   sms    the code the Kriya phone app forwarded to the launchpad from an allowed sender (otp/sms; memory only there)
//   totp   a vault field of type "totp": the launchpad computes the current code (vault_fill does the typing)
//
// The first use of email or SMS codes for a site in a Claude session asks the user (an approval card). Codes typed once
// are remembered (hashed, in memory) so an old mail is never typed twice.

export class OtpError extends WorkError {}

/** Gmail's search, in the agent's browser; tests point it at a fake mailbox. `{q}` is the search, URI-encoded. */
const mailboxUrl = () => process.env.UPA_OTP_MAILBOX_URL || 'https://mail.google.com/mail/u/0/#search/{q}';
const browserState = () => process.env.WEB_BROWSER_STATE || path.join(paths.home, 'tool-data', 'web-browser');
const POLL_MS = Number(process.env.UPA_OTP_POLL_MS ?? 3000);

const approvals = new Map<string, string | true>();
const used = new Set<string>();
const hash = (host: string, code: string) => crypto.createHash('sha256').update(`${host}\u0000${code}`).digest('hex');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The one-time code in a message: the number (4 to 8 digits, possibly "123 456" / "123-456") after a word like code,
 * OTP, passcode or verification; else the only such number. Kept the same as launchpad/server/otp.ts extractCode.
 */
export function extractCode(text: string): string | null {
  const t = text.replace(/\s+/g, ' ');
  const num = /(?<![\w-])(\d{3,4}[ -]\d{3,4}|\d{4,8})(?![\w-])/g;
  const kw = /\b(code|otp|passcode|pass code|password|pin|verification|verify|one[- ]time|security|token)\b/gi;
  let m: RegExpExecArray | null;
  while ((m = kw.exec(t))) {
    num.lastIndex = m.index;
    const n = num.exec(t);
    if (n && n.index - m.index < 80) return n[1]!.replace(/[ -]/g, '');
  }
  const all = [...t.matchAll(num)].map((x) => x[1]!.replace(/[ -]/g, ''));
  return all.length === 1 ? all[0]! : null;
}

/** A verification link in a message, on the rule's site only. */
export function extractLink(links: { href: string; text: string }[], site: string): string | null {
  const onSite = links.filter((l) => {
    try {
      const u = new URL(l.href);
      const h = u.hostname.toLowerCase();
      return /^https?:$/.test(u.protocol) && (h === site || h.endsWith(`.${site}`));
    } catch {
      return false;
    }
  });
  const word = /verif|confirm|activate|sign[ -]?in|log[ -]?in|magic|validate|approve|token|auth/i;
  return (onSite.find((l) => word.test(l.text) || word.test(l.href)) ?? (onSite.length === 1 ? onSite[0] : null))?.href ?? null;
}

/** A mail sender ("Bank <otp@bank.example>") against a rule (an address, or "@bank.example" / "bank.example"). */
export function senderMatches(from: string, rule: string) {
  const addr = (from.match(/<([^>]+)>/)?.[1] ?? from).trim().toLowerCase();
  const r = rule.toLowerCase();
  if (r.includes('@') && !r.startsWith('@')) return addr === r;
  const dom = r.replace(/^@/, '');
  const at = addr.split('@')[1] ?? '';
  return at === dom || at.endsWith(`.${dom}`);
}

/** Gmail's date in a row ("Fri, Oct 30, 2026, 2:41 PM", or "2:41 PM" today); NaN when unknown. */
export function mailDate(title: string, today = new Date()): number {
  const t = title.replace(/^[A-Za-z]{3},\s*/, '').replace(/\s+/g, ' ').trim();
  if (/^\d{1,2}:\d{2}\s*(AM|PM)?$/i.test(t)) {
    const [, hh, mm, ap] = t.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i)!;
    const d = new Date(today);
    let h = Number(hh) % (ap ? 12 : 24);
    if (ap?.toUpperCase() === 'PM') h += 12;
    d.setHours(h, Number(mm), 0, 0);
    return d.getTime();
  }
  return Date.parse(t.replace(/,(\s*\d{1,2}:\d{2})/, '$1'));
}

// ---------------------------------------------------------------- reading the mailbox (a background tab)

// In the mailbox (Gmail's search results, or a page shaped like them): the rows, newest first.
const JS_ROWS = `(() => {
  const rows = [...document.querySelectorAll('tr.zA')];
  if (!rows.length) return { ready: !!document.querySelector('[role=main], .ae4, #mailbox') && document.readyState === 'complete', rows: [] };
  return { ready: true, rows: rows.slice(0, 20).map((r, i) => {
    const s = r.querySelector('.yW [email], .zF[email], .yP[email], [email]');
    const d = r.querySelector('td.xW span[title], .xW [title], [title][data-date]');
    return { i, from: s ? (s.getAttribute('name') || '') + ' <' + s.getAttribute('email') + '>' : '', date: d ? d.getAttribute('title') : '' };
  }) };
})()`;
const JS_OPEN = `((i) => { const r = document.querySelectorAll('tr.zA')[i]; if (!r) return false; r.scrollIntoView(); r.click(); return true; })`;
// The open message: the last body in the thread (the newest), its text and its links.
const JS_BODY = `(() => {
  const b = [...document.querySelectorAll('div.a3s, .ii.gt')].filter((x) => x.offsetParent !== null).pop();
  if (!b) return null;
  return { text: b.innerText.slice(0, 20000), links: [...b.querySelectorAll('a[href]')].slice(0, 100).map((a) => ({ href: a.href, text: (a.innerText || '').slice(0, 200) })) };
})()`;

async function browserPort() {
  let port: number;
  try {
    port = Number(fs.readFileSync(path.join(browserState(), 'profile', 'DevToolsActivePort'), 'utf8').split('\n')[0]);
  } catch {
    throw new OtpError('the web browser is not running: open the page first (browser_open)', 409);
  }
  return port;
}

const evaluate = async (c: Cdp, expression: string) => (await c.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.value;

type Found = { from: string; code?: string; link?: string } | { none: string };

/** Look once: the newest fresh message from the sender, and its code or link. */
async function lookOnce(c: Cdp, rule: { sender: string; kind: 'code' | 'link'; site: string }, host: string, since: number): Promise<Found> {
  const q = encodeURIComponent(`from:(${rule.sender}) newer_than:1d`);
  await c.send('Page.navigate', { url: mailboxUrl().replace('{q}', q) });
  let list: { ready: boolean; rows: { i: number; from: string; date: string }[] } = { ready: false, rows: [] };
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    list = (await evaluate(c, JS_ROWS).catch(() => null)) ?? list;
    if (list.rows.length || (list.ready && i > 8)) break;
  }
  const row = list.rows.find((r) => senderMatches(r.from, rule.sender));
  if (!row) return { none: list.ready ? `no mail from ${rule.sender} yet` : 'the mailbox did not load: is the browser signed in to the mailbox?' };
  const when = mailDate(row.date ?? '');
  if (Number.isFinite(when) && when < since) return { none: `the newest mail from ${rule.sender} is older than the request` };
  if (!(await evaluate(c, `${JS_OPEN}(${row.i})`))) return { none: 'could not open the mail' };
  let body: { text: string; links: { href: string; text: string }[] } | null = null;
  for (let i = 0; i < 40 && !body; i++) {
    await sleep(250);
    body = await evaluate(c, JS_BODY).catch(() => null);
  }
  if (!body) return { none: 'could not read the mail' };
  const from = (row.from.match(/<([^>]+)>/)?.[1] ?? row.from).trim();
  if (rule.kind === 'link') {
    const link = extractLink(body.links, rule.site);
    return link && !used.has(hash(host, link)) ? { from, link } : { none: `no new verification link on ${rule.site} in the newest mail from ${from}` };
  }
  const code = extractCode(body.text);
  return code && !used.has(hash(host, code)) ? { from, code } : { none: `no new code in the newest mail from ${from}` };
}

async function readMail(rule: { sender: string; kind: 'code' | 'link'; site: string }, host: string, waitMs: number, maxAgeMs: number): Promise<Found> {
  const port = await browserPort();
  const since = Date.now() - maxAgeMs;
  let t: { id: string };
  try {
    t = (await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT', signal: AbortSignal.timeout(5000) })).json()) as { id: string };
  } catch {
    throw new OtpError('the web browser is not reachable', 409);
  }
  const c = await cdp(`ws://127.0.0.1:${port}/devtools/page/${encodeURIComponent(t.id)}`);
  const until = Date.now() + waitMs;
  try {
    for (;;) {
      const r = await lookOnce(c, rule, host, since);
      if (!('none' in r) || Date.now() + POLL_MS > until) return r;
      await sleep(POLL_MS);
    }
  } finally {
    c.close();
    await fetch(`http://127.0.0.1:${port}/json/close/${t.id}`, { signal: AbortSignal.timeout(3000) }).catch(() => {});
  }
}

// ---------------------------------------------------------------- typing into the session's tab

async function typeInto(targetId: string, value: string) {
  const pg = await page(targetId);
  const c = await cdp(pg.ws);
  try {
    await c.send('Page.bringToFront').catch(() => {});
    const focused = await evaluate(c, JS_FOCUSED);
    if (!focused?.ok) return { ok: false, why: String(focused?.why ?? 'no field is focused') };
    await c.send('Input.insertText', { text: value });
    const typed = (await evaluate(c, `${JS_AFTER}(${value.length})`)) === true;
    return { ok: true, typed };
  } finally {
    c.close();
  }
}

async function openIn(targetId: string, url: string) {
  const pg = await page(targetId);
  const c = await cdp(pg.ws);
  try {
    await c.send('Page.navigate', { url });
  } finally {
    c.close();
  }
}

// ---------------------------------------------------------------- the verb

type Caller = { session: string; role: 'master' | 'worker'; workerId: string | null };

async function approved(caller: Caller, source: 'email' | 'sms', site: string, sender: string) {
  const key = `${caller.session}\u0000${source}\u0000${site}`;
  if (approvals.get(key) === true) return null;
  const prev = approvals.get(key);
  const what = source === 'email' ? `Read the code from your email for ${site}` : `Use your SMS codes for ${site}`;
  const id = typeof prev === 'string' ? prev : canvas.requestApproval({ title: what, details: `${caller.role === 'master' ? 'The assistant' : `Worker session ${caller.session}`} wants a one-time code ${source === 'email' ? `from the newest mail from ${sender} in the mailbox its browser is signed in to` : `from an SMS your phone forwarded from ${sender}`}, typed into ${site} by the server. The assistant never sees the code. Approving allows it for ${site} for the rest of this session.` }).approval_id;
  approvals.set(key, id);
  const status = await waitApproval(id);
  if (status === 'pending') return { ok: false, pending: true, approval_id: id, text: `waiting for the user to approve "${what}" (approval ${id}); call browser_fill_otp again once it is approved` };
  if (status !== 'approved') {
    approvals.delete(key);
    return { ok: false, text: `the user did not approve "${what}" (${status}); nothing was typed` };
  }
  approvals.set(key, true);
  return null;
}

export async function otpFill(a: { source: 'email' | 'sms' | 'totp'; target_id: string; browser_session?: string; entry?: string; wait_s?: number; max_age_min?: number }, caller: Caller) {
  if (a.source === 'totp') {
    if (!a.entry) throw new OtpError('name the vault entry that holds the authenticator secret (entry)');
    const v = await workApi('GET', '/vault');
    const e = (v.entries ?? []).find((x: any) => x.name.toLowerCase() === a.entry!.trim().toLowerCase() || x.id === a.entry);
    const field = e?.totp?.[0];
    if (!field) throw new OtpError(`“${a.entry}” has no authenticator (TOTP) field: the user adds one in ${process.env.KRIYA_MODE === 'one' ? 'Kriya One settings → Vault' : 'the launchpad (Settings → Vault)'}`, 404);
    return vaultFill({ entry: e.name, field, target_id: a.target_id, browser_session: a.browser_session }, caller);
  }
  const pg = await page(a.target_id);
  const who = { session: caller.session, browser_session: a.browser_session ?? 'main', host: pg.host };
  const outcome = (sender: string, result: string) => workApi('POST', '/otp/outcome', { source: a.source, sender, result, ...who }).catch(() => {});
  const waitMs = Math.round((a.wait_s ?? 60) * 1000);

  if (a.source === 'sms') {
    const first = await workApi('POST', '/otp/sms', { ...who, check_only: true, since: Date.now() + 1 }).catch((e) => {
      if (e.status === 403) throw new OtpError(e.message, 403);
      throw e;
    });
    const no = await approved(caller, 'sms', pg.host, (first.senders ?? []).join(', ') || 'an allowed sender');
    if (no) return no;
    const since = Date.now() - Math.round((a.max_age_min ?? 10) * 60_000);
    const until = Date.now() + waitMs;
    let r: any;
    for (;;) {
      r = await workApi('POST', '/otp/sms', { ...who, since });
      if (r.ok || Date.now() + POLL_MS > until) break;
      await sleep(POLL_MS);
    }
    if (!r.ok) return await outcome('', 'no SMS code arrived'), { ok: false, text: `no SMS code arrived within ${Math.round(waitMs / 1000)} s: is SMS forwarding on in the Kriya app?` };
    let code: string | null = r.code;
    const t = await typeInto(a.target_id, code!);
    if (t.ok) used.add(hash(pg.host, code!));
    code = null;
    r.code = null;
    if (!t.ok) return await outcome(r.sender, `not typed: ${t.why}`), { ok: false, text: `nothing typed: ${t.why}` };
    await outcome(r.sender, 'typed');
    return { ok: true, text: `filled the code from the SMS from ${r.sender}` };
  }

  // email
  const rule = await workApi('POST', '/otp/allow', { source: 'email', ...who }).catch((e) => {
    if (e.status === 403) throw new OtpError(e.message, 403);
    throw e;
  });
  const no = await approved(caller, 'email', pg.host, rule.sender);
  if (no) return no;
  const found = await readMail({ sender: rule.sender, kind: rule.kind, site: rule.site }, pg.host, waitMs, Math.round((a.max_age_min ?? 15) * 60_000));
  if ('none' in found) return await outcome(rule.sender, `not found: ${found.none}`), { ok: false, text: `nothing typed: ${found.none} (waited ${Math.round(waitMs / 1000)} s)` };
  if (found.link) {
    used.add(hash(pg.host, found.link));
    await openIn(a.target_id, found.link);
    found.link = undefined;
    await outcome(found.from, 'opened the link');
    return { ok: true, text: `opened the verification link from the email from ${found.from}` };
  }
  const t = await typeInto(a.target_id, found.code!);
  if (t.ok) used.add(hash(pg.host, found.code!));
  found.code = undefined;
  if (!t.ok) return await outcome(found.from, `not typed: ${t.why}`), { ok: false, text: `nothing typed: ${t.why}` };
  await outcome(found.from, 'typed');
  return { ok: true, text: `filled the code from the email from ${found.from}` };
}

/** Tests. */
export const _resetOtp = () => (approvals.clear(), used.clear());

export const VERBS = {
  otp_fill: {
    description: 'Type a one-time code into the focused field of a browser tab, from the user\'s email (Gmail in the browser), an SMS their phone forwarded, or an authenticator secret in the vault, as the user allowed in the launchpad; the result never contains the code.',
    input: {
      source: z.enum(['email', 'sms', 'totp']),
      target_id: z.string().regex(/^[A-Za-z0-9]{8,64}$/),
      browser_session: z.string().max(64).optional(),
      entry: z.string().min(1).max(80).optional(),
      wait_s: z.number().min(0).max(180).optional(),
      max_age_min: z.number().min(1).max(120).optional(),
    },
    roles: [] as ('master' | 'worker')[],
    forTools: true,
    enabled: vaultEnabled,
    run: (a: any, c: any) => otpFill(a, c),
  },
};
