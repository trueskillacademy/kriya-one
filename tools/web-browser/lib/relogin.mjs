// (lib/relogin.mjs; lib/guard.mjs is the identity and audio process of the browser engine.)
// After a page load: an HTTP login (401 + WWW-Authenticate Basic/Digest) is answered from the vault entry for the site
// by the agent server (vault_http_auth: the value never reaches this tool), and an expired session (sent to the site's
// login page, or a 401, in the middle of a task) is logged in again from the vault entry (vault_fill, the same approval
// and audit as browser_fill_secret) and the task resumes on the page it was on. Without an entry it says so plainly.
import { sleep } from './browser.mjs';

const LOGIN = /(^|[/._=-])(log-?in|sign-?in|signon|sso|auth|authenticate|session-?(expired|timeout|timed-?out)|timeout|relogin|reauth)([/._?&#=-]|$)/i;
/** Does a URL look like a login page? */
export function looksLogin(url) {
  try { const u = new URL(url); return LOGIN.test(u.pathname + u.search + u.hash); } catch { return false; }
}
const host = (u) => { try { return new URL(u).hostname.toLowerCase(); } catch { return ''; } };
/** Same site: the same host, or the same last two labels (www.example.test / login.example.test). */
export const sameSite = (a, b) => { const x = host(a), y = host(b); return !!x && !!y && (x === y || x.split('.').slice(-2).join('.') === y.split('.').slice(-2).join('.')); };
const matches = (h, domains) => (domains ?? []).some((d) => { d = String(d).toLowerCase().replace(/^\*\./, ''); return h === d || h.endsWith(`.${d}`); });

/** The vault entry for a host (the first whose sites cover it), or null. */
async function entryFor(upa, h) {
  try { return (await upa('vault_list', {})).entries.find((e) => matches(h, e.sites)) ?? null; } catch { return null; }
}
async function playbookLine(upa, url) {
  try { return (await upa('playbook_hint', { url })).line ?? ''; } catch { return ''; }
}

// In the page: focus the login form's username or password field.
const JS_FOCUS = `((which) => {
  const vis = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none' && !e.disabled && !e.readOnly; };
  const pw = [...document.querySelectorAll('input[type=password]')].filter(vis)[0];
  if (which === 'password') { if (!pw) return false; pw.focus(); return true; }
  const scope = pw?.form || pw?.closest('div,section,main') || document;
  const users = [...scope.querySelectorAll('input:not([type]),input[type=text],input[type=email],input[type=tel],input[type=number]')].filter(vis);
  const u = users.find((e) => /user|login|email|mail|id|pan|account|customer|phone|mobile/i.test([e.name, e.id, e.autocomplete, e.placeholder, e.getAttribute('aria-label'), e.labels?.[0]?.innerText].join(' '))) || users[0];
  if (!u) return false; u.focus(); return true; })`;
const JS_SUBMIT = `(() => { const a = document.activeElement; const f = a?.form; const b = f?.querySelector('button[type=submit],input[type=submit],button:not([type])'); if (b) { b.click(); return true; } return false; })()`;

/**
 * Check the page after a verb. `from`: the URL the task was on (or meant to open). Returns a line for the result
 * ('' when nothing happened).
 */
export async function guard(tab, { upa, from, intent = '', session }) {
  const info = await tab.info();
  const doc = tab.doc;
  // 1. HTTP login
  if (doc && doc.status === 401 && /^\s*(basic|digest)\b/i.test(doc.auth ?? '') && (host(doc.url) === host(info.url) || /^chrome-error:/.test(info.url))) {
    const h = host(doc.url);
    const e = await entryFor(upa, h);
    if (!e) return `This site asks for a username and password (HTTP login) and the vault has no entry for ${h}: ask the user (they add one in Settings → Vault).`;
    try {
      const r = await upa('vault_http_auth', { entry: e.name, target_id: tab.id, url: doc.url, browser_session: session });
      await tab.settle(400);
      return r.text;
    } catch (err) {
      return `This site asks for a username and password (HTTP login); the vault entry “${e.name}” could not be used: ${err.message}`;
    }
  }
  // 2. an expired session: sent to the login page of the same site, or a 401, while the task was elsewhere on it
  if (/\b(log ?out|sign ?out|log ?in|sign ?in)\b/i.test(intent) || !from || looksLogin(from) || !/^https?:/i.test(from)) return '';
  const toLogin = looksLogin(info.url) && sameSite(from, info.url);
  const unauthorized = doc && doc.status === 401 && host(doc.url) === host(from);
  if (!toLogin && !unauthorized) return '';
  const h = host(info.url);
  const e = await entryFor(upa, h);
  const pb = await playbookLine(upa, info.url);
  if (!e) return `Your session on ${h} has expired (it ${toLogin ? 'sent you to its login page' : 'answered 401 Unauthorized'}). There is no vault entry for ${h}: log in with the user (browser_show, they can take control) or ask them.${pb ? `\n${pb}` : ''}`;
  return relogin(tab, { upa, entry: e, resume: from, session, pb });
}

/** Log in again with a vault entry (username, then password, possibly on a second page) and go back to `resume`. */
async function relogin(tab, { upa, entry, resume, session, pb }) {
  const userField = entry.fields.find((f) => /user|login|e-?mail|id\b|pan|account|customer|phone|mobile/i.test(f));
  const passField = entry.fields.find((f) => /pass|pin\b|secret/i.test(f));
  const h = host((await tab.info()).url);
  const say = (s) => `Your session on ${h} had expired: ${s}${pb ? `\n${pb}` : ''}`;
  if (!passField) return say(`the vault entry “${entry.name}” has no password field (it has ${entry.fields.join(', ')}); log in by hand or ask the user.`);
  const fill = async (field) => (await upa('vault_fill', { entry: entry.name, field, target_id: tab.id, browser_session: session })).text ?? '';
  try {
    if (userField && (await tab.js(JS_FOCUS, 'user'))) {
      const r = await fill(userField);
      if (!/^filled/.test(r)) return say(`logging in again with “${entry.name}”: ${r}`);
      if (!(await tab.js(JS_FOCUS, 'password'))) {
        // a two-step login: the username first, then Continue
        if (!(await tab.js(JS_SUBMIT))) await tab.key('Enter');
        await tab.settle(800);
      }
    }
    if (!(await tab.js(JS_FOCUS, 'password'))) return say(`logging in again with “${entry.name}”: no password box on the login page; look at it (browser_read).`);
    const r = await fill(passField);
    if (!/^filled/.test(r)) return say(`logging in again with “${entry.name}”: ${r}`);
    if (!(await tab.js(JS_SUBMIT))) await tab.key('Enter');
    await tab.settle(900);
  } catch (err) {
    return say(`logging in again with “${entry.name}” failed: ${err.message}`);
  }
  const now = (await tab.info()).url;
  if (looksLogin(now)) return say(`logged in again with “${entry.name}” but the site is still on its login page (a captcha, an OTP or a wrong password?): look at it.`);
  // The site may take you on by itself (a ?next= on its login page); else back to where the task was.
  if (now !== resume && new URL(now).pathname === '/') {
    await tab.cmd('Page.navigate', { url: resume });
    await tab.settle(600);
    await sleep(100);
  }
  const back = await tab.info();
  return say(`logged in again with the vault entry “${entry.name}” and ${back.url === resume ? 'went back to' : 'the site took you on to'} ${back.url}${looksLogin(back.url) ? ' (but it is a login page again: look at it)' : ''}. Do the last step again if it did not happen.`);
}
