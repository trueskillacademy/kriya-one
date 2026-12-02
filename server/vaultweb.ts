import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { workApi } from './localwork.ts';
import { config, paths } from './config.ts';
import { VaultError, approved, asker, browserState, cdp, page, vaultList } from './vault.ts';
import type { Caller } from './verbs.ts';

// More of the browser vault, agent side (docs/VAULT-SECURITY.md), for the web-browser tool:
//
// vault_http_auth: a site that asks for a username and password at the HTTP level (401 + WWW-Authenticate Basic or
//   Digest; the browser has no login dialog headless). This server opens its own CDP connection to the tab, turns on
//   Fetch auth handling, loads the page again and answers the site's challenge (only for the page's own host, never a
//   proxy, once) with the entry's username and password fields, then turns it off. Chromium keeps the login for the
//   site for the rest of the browser's life. Same site check, first-use approval and audit as vault_fill.
// vault_unlock_pdf: a password-protected PDF (a statement, Form 16) opened with a vault field as its password (e.g. the
//   date of birth): qpdf reads the password on its stdin (never a command line), the unlocked copy goes back to the
//   tool as base64. The site check uses the site the PDF was downloaded from (the tool's download log), else the page
//   the session is on. A session may try an entry only a few times (UNLOCKS_PER_SESSION).

const userRe = /user|login|e-?mail|\bid\b|account|customer/i;
const passRe = /pass|\bpin\b|secret/i;
const unlocks = new Map<string, number>();
const UNLOCKS_PER_SESSION = 6;
const MAX_PDF = 50 * 1024 * 1024;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function entryFields(name: string) {
  const e = (await vaultList()).entries.find((x: any) => x.name.toLowerCase() === name.trim().toLowerCase());
  if (!e) throw new VaultError(`no vault entry “${name}” for this agent`, 404);
  return e as { name: string; fields: string[]; sites: string[] };
}

export async function vaultHttpAuth(a: { entry: string; target_id: string; url: string; browser_session?: string }, caller: Caller) {
  const pg = await page(a.target_id);
  let host = '';
  try {
    host = new URL(a.url).hostname;
  } catch {}
  if (!host || host !== pg.host) throw new VaultError('the HTTP login must be for the page the tab is on', 400);
  const who = { session: caller.session, browser_session: a.browser_session ?? 'main', host };
  const e = await entryFields(a.entry);
  const userField = e.fields.find((f) => userRe.test(f));
  const passField = e.fields.find((f) => passRe.test(f));
  if (!userField || !passField) return { ok: false, text: `“${e.name}” needs a username and a password field for an HTTP login (it has ${e.fields.join(', ')})` };
  for (const field of [userField, passField]) await workApi('POST', '/vault/reveal', { entry: e.name, field, ...who, check_only: true });
  const no = await approved(caller, e.name, passField, who, 'http', `Use ${e.name} to log in`, `${asker(caller)} wants to answer the HTTP login (username and password prompt) of ${host} with “${e.name}” (browser session ${who.browser_session}). The values are sent by the server and never shown to the assistant.`);
  if (no) return no;
  const c = await cdp(pg.ws);
  let tries = 0;
  let refused = false;
  let status = 0;
  try {
    let user: string | null = (await workApi('POST', '/vault/reveal', { entry: e.name, field: userField, ...who, purpose: 'http' })).value;
    let pass: string | null = (await workApi('POST', '/vault/reveal', { entry: e.name, field: passField, ...who, purpose: 'http' })).value;
    c.on('Fetch.requestPaused', (p) => void c.send('Fetch.continueRequest', { requestId: p.requestId }).catch(() => {}));
    c.on('Fetch.authRequired', (p) => {
      let origin = '';
      try {
        origin = new URL(p.authChallenge?.origin ?? '').hostname;
      } catch {}
      const ok = p.authChallenge?.source !== 'Proxy' && origin === host && tries++ === 0 && user !== null;
      if (!ok) refused = true;
      const response = ok ? { response: 'ProvideCredentials', username: user, password: pass } : { response: 'CancelAuth' };
      void c.send('Fetch.continueWithAuth', { requestId: p.requestId, authChallengeResponse: response }).catch(() => {});
    });
    let loaded = false;
    c.on('Page.loadEventFired', () => (loaded = true));
    await c.send('Page.enable');
    await c.send('Fetch.enable', { handleAuthRequests: true, patterns: [{ urlPattern: '*' }] });
    await c.send('Page.navigate', { url: a.url });
    for (let i = 0; i < 150 && !loaded; i++) await sleep(100);
    user = pass = null;
    await c.send('Fetch.disable').catch(() => {});
    status = Number((await c.send('Runtime.evaluate', { expression: "performance.getEntriesByType('navigation')[0]?.responseStatus ?? 0", returnByValue: true })).result?.value ?? 0);
  } finally {
    c.close();
  }
  const ok = !refused && tries > 0 && status !== 401;
  const result = tries === 0 ? 'not asked' : ok ? 'logged in' : 'refused by the site';
  await workApi('POST', '/vault/outcome', { entry: e.name, field: passField, ...who, result: `HTTP login: ${result}` }).catch(() => {});
  if (tries === 0) return { ok: true, text: `${host} did not ask for the HTTP login again (already logged in)` };
  return ok ? { ok: true, text: `logged in to ${host} (HTTP login) with “${e.name}”` } : { ok: false, text: `${host} refused the username and password of “${e.name}” (HTTP login): check the entry with the user` };
}

/** The host a downloaded file came from (the tool's download log), or ''. */
function downloadHost(file: string) {
  try {
    const rows = fs.readFileSync(path.join(browserState(), 'downloads.jsonl'), 'utf8').split('\n').filter(Boolean);
    for (const l of rows.reverse()) {
      const r = JSON.parse(l);
      let p = String(r.path ?? '');
      try {
        p = fs.realpathSync(p);
      } catch {}
      if (p === file) return new URL(r.url).hostname;
    }
  } catch {}
  return '';
}

const qpdfBin = () => process.env.UPA_QPDF || 'qpdf';

/** Run qpdf with `input` on stdin; resolves {code, err}. */
function qpdf(args: string[], input = ''): Promise<{ code: number; err: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(qpdfBin(), args, { stdio: ['pipe', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('error', (e: NodeJS.ErrnoException) => reject(e.code === 'ENOENT' ? new VaultError('qpdf is not installed in this agent (needed to open protected PDFs)', 501) : e));
    p.on('close', (code) => resolve({ code: code ?? 1, err: err.slice(0, 500) }));
    p.stdin.end(input);
  });
}

export async function vaultUnlockPdf(a: { entry: string; field: string; path: string; target_id?: string; browser_session?: string }, caller: Caller) {
  let file: string;
  try {
    file = fs.realpathSync(a.path);
  } catch {
    throw new VaultError(`no such file: ${a.path}`, 404);
  }
  const roots = [config.sharedDir, paths.home].filter(Boolean).map((r) => (fs.existsSync(r) ? fs.realpathSync(r) : r));
  if (!roots.some((r) => file.startsWith(r + path.sep))) throw new VaultError('that file is outside the shared folder and the agent\'s folders', 403);
  const st = fs.statSync(file);
  if (!st.isFile() || !/\.pdf$/i.test(file)) throw new VaultError('not a PDF file', 400);
  if (st.size > MAX_PDF) throw new VaultError('that PDF is too big (50 MB at most)', 413);
  let host = downloadHost(file);
  if (!host && a.target_id) host = (await page(a.target_id).catch(() => null))?.host ?? '';
  const who = { session: caller.session, browser_session: a.browser_session ?? 'main', host };
  const need = await qpdf(['--requires-password', file]);
  if (need.code === 2) return { ok: false, text: 'this PDF has no password: open it as it is' };
  const check = await workApi('POST', '/vault/reveal', { entry: a.entry, field: a.field, ...who, check_only: true });
  const entry = String(check.entry);
  const field = String(check.field);
  const key = `${caller.session}\u0000${entry.toLowerCase()}\u0000${field.toLowerCase()}`;
  if ((unlocks.get(key) ?? 0) >= UNLOCKS_PER_SESSION) throw new VaultError(`too many tries with ${field} of ${entry} in this session: ask the user`, 429);
  const no = await approved(caller, entry, field, who, 'pdf', `Use ${entry} ${field.toLowerCase()}`, `${asker(caller)} wants to open the protected PDF “${path.basename(file)}”${host ? ` (from ${host})` : ''} with the ${field} of “${entry}” as its password. The password is used by the server and never shown to the assistant.`);
  if (no) return no;
  unlocks.set(key, (unlocks.get(key) ?? 0) + 1);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-pdf-'));
  try {
    const out = path.join(tmp, 'unlocked.pdf');
    let value: string | null = (await workApi('POST', '/vault/reveal', { entry, field, ...who, purpose: 'pdf' })).value;
    const r = await qpdf(['--password-file=-', '--decrypt', file, out], value!);
    value = null;
    // qpdf: 0 = done, 3 = done with warnings, 2 = an error (a wrong password among them)
    const ok = (r.code === 0 || r.code === 3) && fs.existsSync(out);
    await workApi('POST', '/vault/outcome', { entry, field, ...who, result: ok ? 'unlocked a PDF' : /password/i.test(r.err) ? 'PDF: wrong password' : 'PDF: failed' }).catch(() => {});
    if (!ok) return { ok: false, text: /password/i.test(r.err) ? `the ${field} of “${entry}” is not this PDF's password` : 'qpdf could not open this PDF' };
    return { ok: true, text: `unlocked “${path.basename(file)}” with the ${field} of “${entry}”`, data: fs.readFileSync(out).toString('base64') };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Tests: forget the unlock counts. */
export const _resetVaultWeb = () => unlocks.clear();
