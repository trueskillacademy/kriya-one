// Headless Chromium, end to end: the pop-ups the web browser handles by itself (item N18, lib/popups.mjs), over stdio
// as a session calls the tool, on the fixture pages of popups-site.mjs (each button reports its clicks to site.log):
//   - cookie banners declined: OneTrust ("Reject All"), Cookiebot ("Deny"), Usercentrics (shadow DOM, "Deny"),
//     Sourcepoint (a cross-origin iframe, "Reject all"), a banner with only Accept + Manage (its settings, "Confirm my
//     choices" with nothing switched on), a "Got it"-only notice (accepted: the only option); never "Accept all";
//   - the choice remembered per site (state/popups.json): a banner that comes late is waited for on the next visit;
//   - overlays closed by their ×/"No thanks"/"Minimize"/"Dismiss" or Escape (newsletter, promo, chat, app banner, AI
//     toast), their call-to-action never clicked; the result line says what was closed;
//   - a click covered by a chat bubble: the bubble closed, the click retried; a click covered by the page's own dialog
//     (opened by the agent's click): refused, saying what covers it;
//   - pop-up windows (window.open) and target=_blank tabs: followed (the session moves there), and back on the opener
//     when they close, in the same call or the next; browser_tabs still lists them;
//   - the setting off (KRIYA_BROWSER_POPUPS=0): banners left alone.
// Usage: node test/popups.browser.mjs
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { startPopupsSite } from './popups-site.mjs';

const DIR = path.resolve(import.meta.dirname, '..');
const REPO = path.resolve(DIR, '../..');
const SDK = process.env.UPA_NODE_MODULES || path.join(REPO, 'node_modules');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wb-popups-')));
process.env.WEB_BROWSER_STATE = path.join(TMP, 'state');
const { chromePath, getSession, stopBrowser } = await import('../lib/browser.mjs');
if (!chromePath()) { console.log('skip: no Chromium'); process.exit(0); }

let failed = 0;
const check = (ok, what, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${what}${ok || !detail ? '' : `\n     ${detail}`}`); if (!ok) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const site = startPopupsSite();
const base = `http://127.0.0.1:${await site.listen()}`;
const fakeAgent = http.createServer((req, res) => { req.resume(); res.writeHead(200, { 'content-type': 'application/json' }).end(req.url.endsWith('playbook_hint') ? '{"line":""}' : '{}'); });
await new Promise((r) => fakeAgent.listen(0, '127.0.0.1', r));

const { Client } = await import(`${SDK}/@modelcontextprotocol/sdk/dist/esm/client/index.js`);
const { StdioClientTransport } = await import(`${SDK}/@modelcontextprotocol/sdk/dist/esm/client/stdio.js`);
const env = { ...process.env, UPA_NODE_MODULES: SDK, UPA_SHARED_DIR: path.join(TMP, 'shared'), DOWNLOAD_DIR: path.join(TMP, 'downloads'), UPA_API: `http://127.0.0.1:${fakeAgent.address().port}`, UPA_TOKEN: 'tool-token' };
for (const k of ['LOCATE_URL', 'UPA_SERVICE_VISION_URL', 'UPA_SERVICE_VISION_LIST', 'UPA_HOME', 'WEB_BROWSER_FILE_ROOTS', 'KRIYA_BROWSER_POPUPS']) delete env[k];
const connect = async (extra = {}) => {
  const c = new Client({ name: 'popups-browser-test', version: '1' });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(DIR, 'mcp.mjs')], env: { ...env, ...extra }, stderr: 'inherit' }));
  return c;
};
const client = await connect();
const call = async (name, args = {}, c = client) => (await c.callTool({ name, arguments: args })).content.map((x) => x.text).join('\n');
const open = (p, more = {}) => call('browser_open', { url: `${base}${p}`, ...more });
const act = (instruction, more = {}) => call('browser_act', { instruction, grounding: 'dom', ...more });
const MEM = path.join(TMP, 'state', 'popups.json');
const forget = () => fs.rmSync(MEM, { force: true });
const since = () => { const n = site.log.length; return () => site.log.slice(n); };
const CTAS = ['ot-accept', 'cb-accept', 'cb-selection', 'uc-accept', 'mg-accept', 'mg-accept2', 'late-accept', 'sp-accept', 'nl-subscribe', 'esc-shop', 'chat-start', 'app-open', 'ai-try', 'terms-agree', 'nt-policy'];

try {
  // ================================================================ cookie banners
  console.log('— cookie banners');
  let got = since();
  let r = await open('/onetrust');
  check(/closed cookie banner \(OneTrust\) \(declined: "Reject All"\)/.test(r), 'OneTrust (comes 600 ms after the load): declined in the browser_open line', r);
  check(got().includes('ot-reject') && !got().includes('ot-accept'), 'OneTrust: "Reject All" clicked, never "Accept All Cookies"', got().join(','));
  const mem = JSON.parse(fs.readFileSync(MEM, 'utf8')).sites['127.0.0.1']?.consent;
  check(mem?.label === 'Reject All' && mem.cmp === 'OneTrust' && mem.cookies.includes('OptanonAlertBoxClosed'), 'the choice is remembered for the site, with the cookie it set', JSON.stringify(mem));
  r = await open('/onetrust');
  check(!/cookie banner/.test(r), 'the next visit: no banner (the site kept the choice), nothing to say', r);

  forget(); got = since();
  r = await open('/cookiebot');
  check(/closed cookie banner \(Cookiebot\) \(declined: "Deny"\)/.test(r) && got().includes('cb-deny') && !got().includes('cb-accept') && !got().includes('cb-selection'), 'Cookiebot: "Deny"', `${r} | ${got()}`);

  forget(); got = since();
  r = await open('/usercentrics');
  check(/closed cookie banner \(Usercentrics\) \(declined: "Deny"\)/.test(r) && got().includes('uc-deny'), 'Usercentrics in a shadow root: "Deny"', `${r} | ${got()}`);

  forget(); got = since();
  r = await open('/sp');
  check(/closed cookie banner \(Sourcepoint\) \(declined: "Reject all"\)/.test(r) && got().includes('sp-reject') && !got().includes('sp-accept'), 'Sourcepoint in a cross-origin iframe: "Reject all"', `${r} | ${got()}`);

  forget(); got = since();
  r = await open('/manage');
  check(/closed cookie banner \(only essential, via its settings: "Manage preferences" → "Confirm my choices"\)/.test(r), 'only Accept + Manage: through its settings, nothing switched on', r);
  check(got().join(',') === 'mg-manage,mg-confirm', 'manage: "Manage preferences" then "Confirm my choices" (no advertising), never "Accept all"', got().join(','));

  forget(); got = since();
  r = await open('/notice');
  check(/closed cookie banner \(CookieConsent\) \(accepted: the only option: "Got it"\)/.test(r) && got().join(',') === 'nt-ok', 'a "Got it"-only notice: accepted, as the only option ("Learn more" not followed)', `${r} | ${got()}`);

  // memory: a bar that comes 1.5 s after the load (no consent manager script)
  forget(); got = since();
  r = await open('/late');
  check(!/cookie banner/.test(r), 'late bar, first visit: not there yet when the page is open', r);
  await sleep(1800);
  r = await act('click Buy now');
  check(/^closed cookie banner \(declined: "Decline"\); clicked button "Buy now"/.test(r) && got().join(',') === 'late-decline,buy', 'late bar: declined before the next action, then the click; the line says so', `${r} | ${got()}`);
  got = since();
  const t0 = Date.now();
  r = await open('/late', { session: 'fresh', private: true });
  check(/closed cookie banner \(declined: "Decline"\)/.test(r) && got().join(',') === 'late-decline', 'late bar, next visit (fresh cookies): remembered, so waited for and declined in the open', `${r} | ${got()}`);
  console.log(`     (open took ${Date.now() - t0} ms)`);
  await call('browser_close', { session: 'fresh' });
  r = await open('/onetrust', { session: 'fresh2', private: true });
  check(/closed cookie banner \(OneTrust\)/.test(r), 'a remembered site in a new private session: declined again', r);
  await call('browser_close', { session: 'fresh2' });

  // ================================================================ overlays
  console.log('— overlays');
  got = since();
  r = await open('/promo');
  await sleep(300);
  const r2 = await act('click Buy now');
  check(/closed newsletter pop-up \((?:"×"|"No thanks"|×)\)/.test(r + r2) && /clicked button "Buy now"/.test(r2), 'newsletter modal: closed by its ×, then "Buy now" clicked; the line says so', `${r} | ${r2}`);
  check(got().includes('buy') && (got().includes('nl-x') || got().includes('nl-nothanks')) && !got().includes('nl-subscribe'), 'newsletter: "Subscribe" never clicked', got().join(','));

  for (const [p, name, closer, cta] of [['/escape', 'promo dialog', 'esc-escape', 'esc-shop'], ['/chat', 'chat widget', 'chat-min', 'chat-start'], ['/app', 'app-install banner', 'app-x', 'app-open'], ['/toast', 'AI promo panel', 'ai-dismiss', 'ai-try']]) {
    got = since();
    r = await open(p);
    const a = await act('click Buy now');
    check(new RegExp(`closed ${name}`).test(r + a) && got().includes(closer) && !got().includes(cta) && got().includes('buy'), `${p}: ${name} closed (${closer}), its CTA (${cta}) never clicked, then the click`, `${r} | ${a} | ${got()}`);
  }

  // ================================================================ covered clicks
  console.log('— covered clicks');
  got = since();
  await open('/covered');
  r = await act('click Help');
  check(/closed chat widget \("×"\); clicked button "Help"/.test(r) && got().join(',') === 'bubble-x,help', 'a chat bubble over "Help": closed, the click retried', `${r} | ${got()}`);
  got = since();
  r = await act('click Show terms');
  check(/dialog opened/.test(r), 'the agent opens the page\'s own dialog', r);
  r = await act('click Buy now');
  check(/not clicked: "Buy now" is covered by/.test(r) && !got().includes('buy') && !got().includes('terms-agree'), 'its own dialog over "Buy now": not closed, the click refused, saying what covers it', `${r} | ${got()}`);

  // ================================================================ pop-up windows and new tabs
  console.log('— pop-up windows');
  got = since();
  await open('/shop');
  const opener = getSession('main').id;
  r = await act('click Pay with card');
  check(/→ opened pop-up "Payment"/.test(r) && /Payment/.test(r.split(' → ').at(-1)), 'window.open: followed, the line says "→ opened pop-up "Payment""', r);
  check(getSession('main').id !== opener, 'the session (and its live view) is on the pop-up');
  const tabs = await call('browser_tabs');
  check(/\*\d+ \[main\] Payment/.test(tabs) && /Shop/.test(tabs), 'browser_tabs lists the pop-up as the session\'s tab and the opener', tabs);
  r = await act('click Confirm');
  check(/→ pop-up closed, back on "Shop"/.test(r) && getSession('main').id === opener, 'the pop-up closes itself: back on the opener in the same line', r);
  check(got().join(',') === 'pay,confirm,paid', 'acted in the pop-up, the opener got its answer', got().join(','));
  r = await act('click Sign in with Google and click Next');
  check(/→ opened pop-up "Sign in - Google Accounts".*clicked button "Next".*→ pop-up closed, back on "Shop"/.test(r) && getSession('main').id === opener, 'target=_blank, two steps in one call: the second runs in the pop-up, then back', r);
  // ================================================================ the setting off
  console.log('— setting off');
  forget();
  const off = await connect({ KRIYA_BROWSER_POPUPS: '0' });
  got = since();
  r = await call('browser_open', { url: `${base}/cookiebot`, session: 'off', private: true }, off);
  await sleep(300);
  check(!/cookie banner/.test(r) && !got().some((e) => e.startsWith('cb-')), 'KRIYA_BROWSER_POPUPS=0: the banner is left alone', `${r} | ${got()}`);
  await call('browser_close', { session: 'off' }, off);
  await off.close().catch(() => {});

  check(!site.log.some((e) => CTAS.includes(e)), 'no call-to-action or "Accept all" was ever clicked', site.log.filter((e) => CTAS.includes(e)).join(','));
} catch (e) {
  check(false, `threw: ${e.stack}`);
}

await client.close().catch(() => {});
await stopBrowser().catch(() => {});
site.server.close();
fakeAgent.close();
if (!process.env.KEEP) fs.rmSync(TMP, { recursive: true, force: true });
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
