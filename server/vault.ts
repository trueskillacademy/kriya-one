import fs from 'node:fs';
import path from 'node:path';
import * as canvas from './canvas.ts';
import { WorkError, workApi } from './localwork.ts';
import { paths } from './config.ts';
import { store } from './store.ts';
import type { Caller } from './verbs.ts';
import { connectUrl, jsonRequest, placement } from '../tools/web-browser/lib/sockcdp.mjs';

// The browser secrets vault, agent side (docs/VAULT-SECURITY.md). The web-browser tool asks this server to type a
// vault value into the field focused in its tab (vault_fill, with the session's token); the session and the tool
// never hold the value:
//
//   1. the page's host comes from the browser itself (CDP), and the launchpad checks it against the entry's sites
//      (check_only: a refusal is audited there, nothing is released);
//   2. the first use of an entry in a Claude session asks the user (an approval card "Use <entry> <field>"); later
//      uses in that session don't;
//   3. this server fetches the value from the launchpad with its own token (a platform secret no session or tool has),
//      types it into the focused field over CDP (Input.insertText), masks it on screen (-webkit-text-security) and
//      marks the field (data-kriya-vault, so the tool's results never quote it), then forgets it;
//   4. the result is one line, "filled <field> of <entry>"; the outcome is audited in the launchpad.
//
// vault_check (browser_check_secret) compares a vault field with what the page shows at a point (read here over CDP)
// or a text the session gives, ignoring case and all whitespace, with the same site check, first-use approval and
// audit; the answer is only "matches" / "doesn't match", never the value nor the page's text. A session may check an
// entry only CHECKS_PER_SESSION times, so the yes/no can't be used to guess a value.

export class VaultError extends WorkError {}

/** Where the web-browser tool keeps its state and Chromium profile: lib/browser.mjs STATE. */
export const browserState = () => process.env.WEB_BROWSER_STATE || path.join(paths.home, 'tool-data', 'web-browser');
const approvalWaitMs = () => Number(process.env.UPA_VAULT_APPROVAL_WAIT_MS ?? 60_000);

/** Approvals per Claude session and entry: the id while it waits, `true` once approved. */
const approvals = new Map<string, string | true>();
const keyOf = (c: Caller, entry: string) => `${c.session}\u0000${entry.toLowerCase()}`;
/** Checks per Claude session and entry (vault_check). */
const checks = new Map<string, number>();
const CHECKS_PER_SESSION = 8;

/** The browser broker's socket (tools/web-browser/lib/sockcdp.mjs): Chromium has no debugging port (SEC1). With the
 *  browser isolated it is in kriya-browser's own folder, so the session user can't stand up a fake browser there. */
export const browserSocket = () => placement(browserState()).socket;

// ---------------------------------------------------------------- a small CDP client (the broker's socket)

export type Cdp = { send: (method: string, params?: Record<string, unknown>) => Promise<any>; on: (method: string, fn: (p: any) => void) => void; close: () => void };

export function cdp(url: string): Promise<Cdp> {
  return new Promise((resolve, reject) => {
    const ws: any = url.startsWith('kriya-browser:') ? connectUrl(browserSocket(), url) : new WebSocket(url);
    let n = 0;
    const pending = new Map<number, { ok: (v: any) => void; bad: (e: Error) => void }>();
    const handlers = new Map<string, ((p: any) => void)[]>();
    const t = setTimeout(() => (ws.close(), reject(new VaultError('the browser did not answer', 502))), 5000);
    ws.onmessage = (e: { data: any }) => {
      const m = JSON.parse(typeof e.data === 'string' ? e.data : Buffer.from(e.data as ArrayBuffer).toString());
      if (!m.id && m.method) for (const f of handlers.get(m.method) ?? []) f(m.params);
      const p = m.id ? pending.get(m.id) : null;
      if (!p) return;
      pending.delete(m.id);
      m.error ? p.bad(new VaultError(`the browser refused: ${m.error.message}`, 502)) : p.ok(m.result ?? {});
    };
    ws.onclose = () => {
      for (const p of pending.values()) p.bad(new VaultError('lost the connection to the browser', 502));
      pending.clear();
    };
    ws.onerror = () => (clearTimeout(t), reject(new VaultError('the browser is not reachable', 502)));
    ws.onopen = () => {
      clearTimeout(t);
      resolve({
        send: (method: string, params: Record<string, unknown> = {}) =>
          new Promise((ok, bad) => {
            const id = ++n;
            // (The timer ends with the answer: left running, each command kept the process from exiting for 15 s.)
            const t = setTimeout(() => pending.delete(id) && bad(new VaultError(`${method} timed out`, 504)), 15_000);
            pending.set(id, { ok: (v) => (clearTimeout(t), ok(v)), bad: (e) => (clearTimeout(t), bad(e)) });
            ws.send(JSON.stringify({ id, method, params }));
          }),
        on: (method: string, fn: (p: any) => void) => void handlers.set(method, [...(handlers.get(method) ?? []), fn]),
        close: () => ws.close(),
      });
    };
  });
}

/** The tool's browser (through its broker's socket) and the target (tab) the session drives. */
export async function page(targetId: string) {
  let list: any[];
  try {
    list = (await jsonRequest(browserSocket(), '/json/list', 3000)) as any[];
  } catch (e) {
    throw new VaultError(/not running/.test((e as Error).message) ? 'the web browser is not running: open the page first (browser_open)' : 'the web browser is not reachable: open the page first (browser_open)', 409);
  }
  const t = list.find((x) => x.id === targetId && x.type === 'page');
  if (!t) throw new VaultError('that browser tab is gone: open the page again', 409);
  let host = '';
  try {
    host = new URL(t.url).hostname;
  } catch {}
  return { host, url: String(t.url), ws: `kriya-browser:page/${encodeURIComponent(targetId)}` };
}

// In the page: the focused editable field (through same-origin frames), selected so the typing replaces it.
export const JS_FOCUSED = `(() => {
  let el = document.activeElement, doc = document;
  while (el && el.tagName === 'IFRAME') { let d = null; try { d = el.contentDocument; } catch {} if (!d) return { ok: false, why: 'the focused field is inside a frame from another site' }; doc = d; el = d.activeElement; }
  if (!el || el === doc.body) return { ok: false, why: 'no field is focused: say which field (target), e.g. "the password box"' };
  const input = el.tagName === 'INPUT' && !/^(button|submit|checkbox|radio|image|reset|file|hidden|range|color)$/i.test(el.type);
  const editable = input || el.tagName === 'TEXTAREA' || el.isContentEditable;
  if (!editable) return { ok: false, why: 'the focused element is not a text field' };
  if (el.disabled || el.readOnly) return { ok: false, why: 'that field is read-only' };
  if (input || el.tagName === 'TEXTAREA') el.select(); else { const r = doc.createRange(); r.selectNodeContents(el); const s = doc.getSelection(); s.removeAllRanges(); s.addRange(r); }
  return { ok: true, password: el.type === 'password' };
})()`;

// After typing: mask it on screen (the live view, screenshots, vision grounding), mark it, check the length only.
export const JS_AFTER = `((n) => {
  let el = document.activeElement;
  while (el && el.tagName === 'IFRAME') { try { el = el.contentDocument.activeElement; } catch { return false; } }
  if (!el) return false;
  el.dataset.kriyaVault = 'filled';
  if (el.type !== 'password') el.style.setProperty('-webkit-text-security', 'disc', 'important');
  const v = el.isContentEditable ? el.textContent : el.value;
  return (v || '').length === n;
})`;

// ---------------------------------------------------------------- the verbs (tools only, with the session's token)

export async function vaultList() {
  const r = await workApi('GET', '/vault');
  return { entries: (r.entries ?? []).map((e: any) => ({ name: e.name, fields: e.fields, sites: e.domains, scope: e.scope, ...(e.totp?.length ? { totp: e.totp } : {}) })) };
}

export async function waitApproval(id: string) {
  const until = Date.now() + approvalWaitMs();
  for (;;) {
    const a = store.state.approvals.find((x) => x.id === id);
    if (!a || a.status !== 'pending' || Date.now() >= until) return a?.status ?? 'cancelled';
    await new Promise((r) => setTimeout(r, 300));
  }
}

/**
 * The first use of `entry` in this Claude session asks the user (later uses, typing or checking, don't). Null once
 * approved, else the verb's answer (still pending, or not approved: audited).
 */
export async function approved(caller: Caller, entry: string, field: string, who: Who, verb: 'fill' | 'check' | 'http' | 'pdf', title: string, details: string) {
  const key = keyOf(caller, entry);
  const ok = approvals.get(key);
  if (ok === true) return null;
  const pendingId = typeof ok === 'string' && store.state.approvals.find((x) => x.id === ok && x.status === 'pending') ? ok : null;
  const id = pendingId ?? canvas.requestApproval({ title, details: `${details} Approving allows “${entry}” for the rest of this session.` }).approval_id;
  approvals.set(key, id);
  const status = await waitApproval(id);
  const again = { fill: 'browser_fill_secret', check: 'browser_check_secret', http: 'browser_open (the same page)', pdf: 'browser_unlock_pdf' }[verb];
  if (status === 'pending') return { ok: false, pending: true, approval_id: id, text: `waiting for the user to approve "${title}" (approval ${id}); call ${again} again once it is approved` };
  if (status !== 'approved') {
    approvals.delete(key);
    await workApi('POST', '/vault/outcome', { entry, field, ...who, result: `not approved (${status})` }).catch(() => {});
    return { ok: false, text: `the user did not approve using ${entry} (${status}); nothing was ${{ fill: 'typed', check: 'checked', http: 'sent', pdf: 'unlocked' }[verb]}` };
  }
  approvals.set(key, true);
  return null;
}

export type Who = { session: string; browser_session: string; host: string };
export const asker = (caller: Caller) => (caller.role === 'master' ? 'The assistant' : `Worker session ${caller.session}`);

export async function vaultFill(a: { entry: string; field: string; target_id: string; browser_session?: string }, caller: Caller) {
  const pg = await page(a.target_id);
  const who = { session: caller.session, browser_session: a.browser_session ?? 'main', host: pg.host };
  // 1. the site: the launchpad checks it (and logs a refusal); nothing is released yet.
  const check = await workApi('POST', '/vault/reveal', { entry: a.entry, field: a.field, ...who, check_only: true });
  const entry = String(check.entry);
  const field = String(check.field);
  // 2. the first use in this Claude session: the user's approval.
  const no = await approved(caller, entry, field, who, 'fill', `Use ${entry} ${field.toLowerCase()}`, `${asker(caller)} wants to type the ${field} of “${entry}” into ${pg.host} (browser session ${who.browser_session}). The value is typed by the server and never shown to the assistant.`);
  if (no) return no;
  // 3. the value: fetched, typed, forgotten.
  const c = await cdp(pg.ws);
  try {
    const focused = (await c.send('Runtime.evaluate', { expression: JS_FOCUSED, returnByValue: true })).result?.value;
    if (!focused?.ok) {
      await workApi('POST', '/vault/outcome', { entry, field, ...who, result: `not typed: ${focused?.why ?? 'no field'}` }).catch(() => {});
      return { ok: false, text: `nothing typed: ${focused?.why ?? 'no field is focused'}` };
    }
    // The page may have moved on while we waited for the approval: the site is checked again on release.
    const now = await page(a.target_id);
    let got = await workApi('POST', '/vault/reveal', { entry, field, ...who, host: now.host });
    // An authenticator code about to expire: wait for the next one.
    if (got.type === 'totp' && Number(got.valid_for) < 3) {
      got = null;
      await new Promise((r) => setTimeout(r, 3500));
      got = await workApi('POST', '/vault/reveal', { entry, field, ...who, host: now.host });
    }
    let value: string | null = got.value;
    const totp = got.type === 'totp';
    got = null;
    const length = value!.length;
    await c.send('Input.insertText', { text: value });
    value = null;
    const typed = (await c.send('Runtime.evaluate', { expression: `${JS_AFTER}(${length})`, returnByValue: true })).result?.value === true;
    await workApi('POST', '/vault/outcome', { entry, field, ...who, result: typed ? 'typed' : 'typed (length not confirmed)' }).catch(() => {});
    return { ok: true, text: `filled ${totp ? `the authenticator code of ${entry}` : `${field} of ${entry}`}${focused.password ? '' : ' (masked on screen)'}${typed ? '' : '; the field may have changed it: check the page'}` };
  } finally {
    c.close();
  }
}

// In the page: the visible text of the element at a point (through same-origin frames).
const JS_TEXT_AT = `(([x, y]) => {
  let doc = document, el = doc.elementFromPoint(x, y);
  while (el && el.tagName === 'IFRAME') { let d = null; try { d = el.contentDocument; } catch {} if (!d) return null; const r = el.getBoundingClientRect(); x -= r.left; y -= r.top; doc = d; el = d.elementFromPoint(x, y); }
  if (!el || el === doc.body || el === doc.documentElement) return '';
  const v = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' ? (el.type === 'password' || el.dataset.kriyaVault ? '' : el.value) : el.innerText;
  return String(v || '');
})`;

/** For comparing: Unicode-normalised, lower case, without any whitespace (spaces, line breaks, NBSP, zero-width). */
export const squash = (s: string) => s.normalize('NFKC').replace(/[\s\u200b-\u200d\u2060\ufeff]+/gu, '').toLowerCase();

export async function vaultCheck(a: { entry: string; field: string; target_id: string; at?: number[]; text?: string; browser_session?: string }, caller: Caller) {
  if (!a.at && a.text === undefined) throw new VaultError('say what to compare: a target or text (a place on the page, or the text you see there)', 400);
  const pg = await page(a.target_id);
  const who = { session: caller.session, browser_session: a.browser_session ?? 'main', host: pg.host };
  const check = await workApi('POST', '/vault/reveal', { entry: a.entry, field: a.field, ...who, check_only: true });
  const entry = String(check.entry);
  const field = String(check.field);
  const key = `${keyOf(caller, entry)}\u0000${field.toLowerCase()}`;
  if ((checks.get(key) ?? 0) >= CHECKS_PER_SESSION) {
    await workApi('POST', '/vault/outcome', { entry, field, ...who, result: 'refused: too many checks' }).catch(() => {});
    throw new VaultError(`too many checks of ${field} of ${entry} in this session (${CHECKS_PER_SESSION}): ask the user`, 429);
  }
  const no = await approved(caller, entry, field, who, 'check', `Check ${entry} ${field.toLowerCase()}`, `${asker(caller)} wants to compare the ${field} of “${entry}” with ${a.at ? 'what' : 'a text it read on'} ${pg.host} shows (browser session ${who.browser_session}). It is told only whether they match, never the value.`);
  if (no) return no;
  let seen: string | null = a.text ?? null;
  if (a.at) {
    const c = await cdp(pg.ws);
    try {
      seen = (await c.send('Runtime.evaluate', { expression: `${JS_TEXT_AT}(${JSON.stringify(a.at.slice(0, 2).map(Number))})`, returnByValue: true })).result?.value ?? null;
    } finally {
      c.close();
    }
    if (seen === null) return { ok: false, text: 'nothing checked: that place is inside a frame from another site' };
  }
  if (!squash(seen!)) return { ok: false, text: 'nothing checked: no text there (point at the text itself, or pass the text you see)' };
  checks.set(key, (checks.get(key) ?? 0) + 1);
  // The page may have moved on while we waited for the approval: the site is checked again on release.
  const now = await page(a.target_id);
  let value: string | null = (await workApi('POST', '/vault/reveal', { entry, field, ...who, host: now.host, purpose: 'check' })).value;
  const matches = squash(value!) === squash(seen!);
  value = seen = null;
  const text = matches ? 'matches' : "doesn't match";
  await workApi('POST', '/vault/outcome', { entry, field, ...who, result: `checked: ${text}` }).catch(() => {});
  return { ok: true, matches, text };
}

/** Tests: forget approvals. */
export const _resetVault = () => (approvals.clear(), checks.clear());
