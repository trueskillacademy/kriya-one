// Fixture pages for the pop-ups the tool handles by itself (item N18; popups.browser.mjs; `node test/popups-site.mjs`
// to look at them on a free port). Every button a page has reports its click to /log?e=<name> (site.log), so a test
// can tell what was clicked, and that a call-to-action never was.
//   /onetrust      a OneTrust-like banner (#onetrust-banner-sdk) that appears 600 ms after the load: "Accept All
//                  Cookies", "Reject All", "Cookies Settings"; the choice sets a cookie, so it shows once
//   /cookiebot     a Cookiebot-like dialog: "Allow all", "Allow selection", "Deny"
//   /usercentrics  a Usercentrics-like banner inside an open shadow root: "Accept All", "Deny", "More information"
//   /manage        a generic banner with only "Accept all" + "Manage preferences"; its settings: "Confirm my choices"
//   /notice        a "We use cookies" bar whose only button is "Got it" (accepting is the only option)
//   /late          a generic bar ("Decline" / "Accept") that comes 1.5 s after the load, no consent manager script
//   /sp            a Sourcepoint-like banner in a cross-origin iframe (served from localhost: another site)
//   /promo         a newsletter modal after 400 ms: email field, "Subscribe" (CTA), "No thanks", ×; "Buy now" behind
//   /escape        a promo modal ("20% off") with no close control: Escape closes it
//   /chat          an open chat panel (bottom right): "Start a conversation" (CTA), a "Minimize" button
//   /app           an app-install banner at the top: "Open in app" (CTA), ×
//   /toast         a "Start with AI" toast: "Try it now" (CTA), "Dismiss"
//   /covered       a "Help" button under a small chat bubble (a launcher with a ×): the click closes it, then clicks;
//                  "Show terms" opens the page's own dialog, which then covers "Buy now": the click is refused
//   /shop          "Pay with card" opens a payment pop-up (window.open /pay, "Confirm" closes it and tells the
//                  opener), "Sign in with Google" a target=_blank link to /signin
import http from 'node:http';

const log = [];
const L = (e) => `fetch('/log?e=${e}')`;
const page = (title, body, script = '', css = '') => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
<style>body{font:16px system-ui,sans-serif;margin:0;padding:16px}.row{height:90px;border-bottom:1px solid #ccd}button{font:inherit;padding:8px 14px}${css}</style></head>
<body>${body}<script>${script}</script></body></html>`;
const rows = (n) => Array.from({ length: n }, (_, i) => `<div class="row">Product ${i + 1}</div>`).join('');
const MAIN = `<h1>Store</h1><p><button id="buy" onclick="${L('buy')}">Buy now</button> <button onclick="${L('help')}" id="help2">Contact</button></p>${rows(12)}`;
const BAR = 'position:fixed;left:0;right:0;bottom:0;background:#223;color:#fff;padding:16px;z-index:9999';

const onetrust = page('OneTrust shop', MAIN, `
window.OneTrust = {};
if (!document.cookie.includes('OptanonAlertBoxClosed')) setTimeout(() => {
  const d = document.createElement('div'); d.id = 'onetrust-consent-sdk';
  d.innerHTML = '<div id="onetrust-banner-sdk" role="dialog" aria-label="Cookie banner" style="${BAR}"><p>We use cookies to improve your experience and for personalised ads.</p>' +
    '<button id="onetrust-pc-btn-handler">Cookies Settings</button> <button id="onetrust-reject-all-handler">Reject All</button> <button id="onetrust-accept-btn-handler">Accept All Cookies</button></div>';
  document.body.appendChild(d);
  const done = (e) => { document.cookie = 'OptanonAlertBoxClosed=' + e + ';path=/'; fetch('/log?e=' + e); d.remove(); };
  d.querySelector('#onetrust-reject-all-handler').onclick = () => done('ot-reject');
  d.querySelector('#onetrust-accept-btn-handler').onclick = () => done('ot-accept');
  d.querySelector('#onetrust-pc-btn-handler').onclick = () => ${L('ot-settings')};
}, 600);`);

const cookiebot = page('Cookiebot shop', `${MAIN}<div id="CybotCookiebotDialog" style="position:fixed;left:50%;top:40%;transform:translate(-50%,-50%);width:520px;background:#fff;border:1px solid #888;padding:16px;z-index:1000">
<h2>This website uses cookies</h2><p>We use cookies to personalise content and ads.</p>
<button id="CybotCookiebotDialogBodyButtonDecline" onclick="${L('cb-deny')};this.parentNode.remove()">Deny</button>
<button id="CybotCookiebotDialogBodyLevelButtonLevelOptinAllowallSelection" onclick="${L('cb-selection')};this.parentNode.remove()">Allow selection</button>
<button id="CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll" onclick="${L('cb-accept')};this.parentNode.remove()">Allow all</button></div>`, 'window.Cookiebot = {};');

const usercentrics = page('Usercentrics shop', `${MAIN}<div id="usercentrics-root"></div>`, `
const root = document.getElementById('usercentrics-root').attachShadow({ mode: 'open' });
root.innerHTML = '<div data-testid="uc-banner" style="${BAR}"><p>We use cookies and similar technologies. Your privacy matters.</p>' +
  '<button data-testid="uc-more-button">More information</button> <button data-testid="uc-deny-all-button">Deny</button> <button data-testid="uc-accept-all-button">Accept All</button></div>';
root.querySelector('[data-testid=uc-deny-all-button]').onclick = () => { ${L('uc-deny')}; root.innerHTML = ''; };
root.querySelector('[data-testid=uc-accept-all-button]').onclick = () => { ${L('uc-accept')}; root.innerHTML = ''; };
window.UC_UI = {};`);

const manage = page('Manage shop', `${MAIN}<div id="cookie-banner" class="cookie-banner" style="${BAR}"><p>We and our partners use cookies to store and access information.</p>
<button onclick="${L('mg-accept')};this.parentNode.remove()">Accept all</button> <button onclick="${L('mg-manage')};this.parentNode.remove();document.getElementById('prefs').style.display='block'">Manage preferences</button></div>
<div id="prefs" class="consent-modal" role="dialog" aria-modal="true" style="display:none;position:fixed;inset:10% 25%;background:#fff;border:2px solid #333;padding:16px;z-index:10000">
<h2>Privacy preferences</h2><label><input type="checkbox" checked disabled> Strictly necessary</label><br><label><input type="checkbox" id="ads"> Advertising</label><br>
<button onclick="${L('mg-accept2')};this.parentNode.remove()">Accept all</button> <button onclick="${L('mg-confirm')}+(document.getElementById('ads').checked?'-ads':'');this.parentNode.remove()">Confirm my choices</button></div>`);

const notice = page('Notice shop', `${MAIN}<div class="cc-window" style="${BAR}">This site uses cookies to make it work. <a href="/privacy" onclick="${L('nt-policy')}">Learn more</a> <button onclick="${L('nt-ok')};this.parentNode.remove()">Got it</button></div>`);

const late = page('Late shop', MAIN, `
if (!document.cookie.includes('late_consent')) setTimeout(() => {
  const d = document.createElement('div'); d.style.cssText = '${BAR}';
  d.innerHTML = '<p>We use cookies for analytics.</p><button id="ld">Decline</button> <button id="la">Accept</button>';
  document.body.appendChild(d);
  d.querySelector('#ld').onclick = () => { document.cookie = 'late_consent=no;path=/'; ${L('late-decline')}; d.remove(); };
  d.querySelector('#la').onclick = () => { document.cookie = 'late_consent=yes;path=/'; ${L('late-accept')}; d.remove(); };
}, 1500);`);

const sp = (other) => page('Sourcepoint shop', `${MAIN}<div id="sp_message_container_1" style="position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:2147483647">
<iframe id="sp_message_iframe_1" title="SP Consent Message" src="${other}/sp-frame" style="position:absolute;left:340px;top:200px;width:600px;height:300px;border:0;background:#fff"></iframe></div>`,
`addEventListener('message', (e) => { if (e.data === 'sp-done') document.getElementById('sp_message_container_1').remove(); }); window._sp_ = {};`);
const spFrame = page('Consent', `<h2>We value your privacy</h2><p>We and our partners store and access information on your device (cookies).</p>
<button onclick="fetch('/log?e=sp-reject');parent.postMessage('sp-done','*')">Reject all</button> <button onclick="fetch('/log?e=sp-accept');parent.postMessage('sp-done','*')">Accept all</button> <button onclick="fetch('/log?e=sp-options')">Options</button>`, '', 'body{padding:12px}');

const MODAL = (inner, attrs = '') => `<div class="modal-backdrop" style="position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:500"></div>
<div ${attrs} style="position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:460px;background:#fff;padding:20px;z-index:501">${inner}</div>`;
const showLater = (id, ms) => `setTimeout(() => { document.getElementById('${id}').style.display = 'block'; }, ${ms});`;
const promo = page('Promo shop', `${MAIN}<div id="nl" style="display:none">${MODAL(`<button class="modal-close" aria-label="Close" onclick="${L('nl-x')};document.getElementById('nl').remove()" style="position:absolute;right:8px;top:8px">×</button>
<h2>Join our newsletter</h2><p>Get 10% off your first order. Enter your email:</p><input type="email" placeholder="you@example.com">
<button onclick="${L('nl-subscribe')}">Subscribe</button> <a href="#" onclick="${L('nl-nothanks')};document.getElementById('nl').remove();return false">No thanks</a>`, 'role="dialog" aria-modal="true" aria-label="Newsletter"')}</div>`, showLater('nl', 400));

const escape = page('Escape shop', `${MAIN}<div id="esc">${MODAL(`<h2>Flash sale: 20% off everything</h2><p>Limited time offer on all products.</p><button onclick="${L('esc-shop')}">Shop the sale</button>`, 'role="dialog" aria-modal="true"')}</div>`,
`addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.getElementById('esc')) { ${L('esc-escape')}; document.getElementById('esc').remove(); } });`);

const chat = page('Chat shop', `${MAIN}<div id="intercom-container" class="intercom-messenger" style="position:fixed;right:20px;bottom:20px;width:360px;height:480px;background:#fff;border:1px solid #999;box-shadow:0 4px 16px #0004;z-index:2147483000">
<div style="background:#36c;color:#fff;padding:12px">Hi there 👋 How can we help? <button aria-label="Minimize" onclick="${L('chat-min')};document.getElementById('intercom-container').remove()" style="float:right">–</button></div>
<p style="padding:12px">Ask us anything.</p><button onclick="${L('chat-start')}" style="margin:12px">Start a conversation</button></div>`);

const app = page('App shop', `<div id="smart-banner" class="app-banner" style="position:sticky;top:0;background:#eef;padding:10px;z-index:900;border-bottom:1px solid #99a">
<button class="close" aria-label="Close banner" onclick="${L('app-x')};this.parentNode.remove()">✕</button> Our app is better: get the app for faster checkout. <button onclick="${L('app-open')}">Open in app</button></div>${MAIN}`, '', 'body{padding:0}');

const toast = page('Toast shop', `${MAIN}<div id="ai-toast" role="status" class="toast" style="position:fixed;right:20px;top:20px;width:320px;background:#fffbe6;border:1px solid #cc9;padding:14px;z-index:800">
<b>New: Start with AI</b><p>Let our AI assistant plan your order.</p><button onclick="${L('ai-try')}">Try it now</button> <button onclick="${L('ai-dismiss')};this.parentNode.remove()">Dismiss</button></div>`);

const covered = page('Covered shop', `<h1>Support</h1><p><button id="buy" onclick="${L('buy')}">Buy now</button> <button onclick="${L('terms')};document.getElementById('terms').style.display='block'">Show terms</button></p>${rows(3)}
<button id="help" onclick="${L('help')}" style="position:fixed;right:20px;bottom:24px;width:120px;height:50px">Help</button>
<div id="bubble" class="intercom-launcher" style="position:fixed;right:40px;bottom:10px;width:80px;height:80px;border-radius:40px;background:#36c;z-index:9000">
<button aria-label="Close" onclick="${L('bubble-x')};document.getElementById('bubble').remove()" style="position:absolute;top:-6px;right:-6px;width:22px;height:22px;padding:0;font-size:12px">×</button></div>
<div id="terms" style="display:none">${MODAL(`<h2>Terms of sale</h2><p>All sales are final.</p><button onclick="${L('terms-agree')}">I agree</button>`, 'role="dialog" aria-modal="true" aria-label="Terms of sale"')}</div>`);

const shop = page('Shop', `<h1>Checkout</h1><p id="paid">not paid</p><button onclick="${L('pay')};window.open('/pay', 'pay', 'width=500,height=600')">Pay with card</button>
<a href="/signin" target="_blank" onclick="${L('google')}">Sign in with Google</a>`,
`addEventListener('message', (e) => { if (e.data === 'paid') { document.getElementById('paid').textContent = 'paid'; ${L('paid')}; } });`);
const pay = page('Payment', `<h1>Payment</h1><p>Enter the OTP</p><input aria-label="OTP"> <button onclick="${L('confirm')};opener && opener.postMessage('paid', '*');setTimeout(() => window.close(), 50)">Confirm</button>`);
const signin = page('Sign in - Google Accounts', `<h1>Sign in</h1><input aria-label="Email or phone"> <button onclick="${L('next')};setTimeout(() => window.close(), 50)">Next</button>`);

/** The site: { server, log, listen() → port }. The cross-origin frame of /sp is served from localhost:<port>. */
export function startPopupsSite() {
  let port = 0;
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const html = (s) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(s);
    if (u.pathname === '/log') { log.push(u.searchParams.get('e')); return res.writeHead(204).end(); }
    const pages = { '/onetrust': onetrust, '/cookiebot': cookiebot, '/usercentrics': usercentrics, '/manage': manage, '/notice': notice, '/late': late, '/sp': sp(`http://localhost:${port}`), '/sp-frame': spFrame,
      '/promo': promo, '/escape': escape, '/chat': chat, '/app': app, '/toast': toast, '/covered': covered, '/shop': shop, '/pay': pay, '/signin': signin, '/privacy': page('Privacy', '<h1>Privacy</h1>') };
    if (pages[u.pathname]) return html(pages[u.pathname]);
    if (u.pathname === '/') return html(page('Pop-up fixtures', Object.keys(pages).map((p) => `<a href="${p}">${p}</a>`).join(' · ')));
    res.writeHead(404).end();
  });
  return { server, log, listen: () => new Promise((r) => server.listen(0, '127.0.0.1', () => r((port = server.address().port)))) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const s = startPopupsSite();
  console.log(`pop-up fixtures on http://127.0.0.1:${await s.listen()}/`);
}
