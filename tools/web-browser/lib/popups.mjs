// Pop-ups the tool handles by itself (item N18), so an agent never spends steps on them:
//   - cookie/consent banners (OneTrust, Cookiebot, Didomi, Quantcast, TrustArc, Usercentrics, Sourcepoint, …, and any
//     "We use cookies" bar): declined ("Reject all", "Decline", "Only essential", else through its settings with
//     nothing switched on); "Accept" only when it is the only choice. The button that worked is remembered per site
//     (state/popups.json), so the next visit clicks it at once;
//   - overlays that are not part of the task (newsletter/promo modals, app-install banners, open chat widgets,
//     "try our AI" panels and toasts): closed with their × / "No thanks" / "Not now", else Escape; their
//     call-to-action is never clicked. An overlay the agent's own click opened is left alone;
//   - a click whose target is covered (elementFromPoint is something else, in a fixed/sticky layer): the covering
//     pop-up is closed and the click tried once more, else the click is refused and the result says what covers it;
//   - pop-up windows and new tabs the page opens (window.open, target=_blank): the session follows them (its live
//     view too), and when one closes it goes back to the tab that opened it.
// Settings: on by default; off with the browser setting `popups: false` (state/settings.json, KRIYA_BROWSER_POPUPS=0).
import fs from 'node:fs';
import path from 'node:path';
import { STATE, browserCdp, getSession, saveSession, sleep, writeState } from './browser.mjs';
import { readSettings } from './settings.mjs';

// ---------------------------------------------------------------- words (pure: unit-tested, and run in the page)
/** A consent banner's button by its label: { kind: reject | essential | close | save | manage | accept, score } or null. */
export function consentRank(label) {
  const t = String(label || '').toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').replace(/^[\s✓✔]+|[\s.!:]+$/g, '').trim();
  if (!t || t.length > 60) return null;
  if (/^(?:reject|decline|deny|refuse|disagree)(?: (?:all|everything))?(?: (?:optional|non-?essential|additional|unnecessary|other|all))?(?: cookies| tracking)?(?: and close)?$/.test(t) ||
      /^(?:i )?(?:do not|don't) (?:agree|accept|consent)$|^i (?:disagree|decline|refuse|reject)(?: all)?$|^disagree and close$|^no,? i (?:do not|don't) (?:agree|accept)$|^no,? (?:reject|decline|thanks|thank you)$|^continue without (?:accepting|agreeing|consent(?:ing)?|cookies)$|^(?:disagree|refuse|deny) (?:to )?all$|^(?:reject|decline) and close$|^(?:alle )?ablehnen$|^(?:tout )?refuser$|^rechazar(?: todo)?$|^rifiuta(?: tutto)?$/.test(t))
    return { kind: 'reject', score: 100 };
  if ((/\b(?:necessary|essential|required|functional|needed)\b/.test(t) && /\b(?:only|just|accept|allow|use|save|continue with)\b|^(?:strictly )?(?:necessary|essential|required)(?: cookies)?$/.test(t) && !/\ball\b(?!.*\bonly\b)|\band\b/.test(t)))
    return { kind: 'essential', score: 90 };
  if (/^(?:close|dismiss|×|✕|✖|x|close (?:the )?(?:banner|notice|cookie banner|cookie notice|dialog|message|this (?:banner|notice|dialog|message)))$/.test(t)) return { kind: 'close', score: 60 };
  if (/^(?:save|confirm|submit)(?: my| your)? (?:choices|preferences|settings|selection|consent choices)$|^save(?: (?:and|&) (?:exit|close))?$|^allow (?:my )?selection$|^confirm$/.test(t)) return { kind: 'save', score: 50 };
  if (/\b(?:manage|customi[sz]e|settings|preferences|options|let me choose|choices|configure|more info|privacy settings|cookie settings|learn more|show purposes|details)\b/.test(t)) return { kind: 'manage', score: 30 };
  if (/^(?:accept|allow|agree|ok|okay|got it|understood|i understand|continue|yes|fine|sounds good|i agree|i accept|that's ok|alright|accept all|allow all|agree to all|accept (?:all )?cookies|allow (?:all )?cookies|accept and (?:close|continue)|agree and (?:close|continue)|i'?m ok with that|yes,? i agree|accept all & close|allow cookies|consent|i consent|enable all)$/.test(t)) return { kind: 'accept', score: 10 };
  return null;
}

/** An overlay's way out by its label/attributes (never its call-to-action): a score, or 0. */
export function closeRank(label, attrs = '') {
  const t = String(label || '').toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').replace(/[\s.!]+$/, '').trim();
  const a = String(attrs || '').toLowerCase();
  if (/^(?:×|✕|✖|╳|x|close|dismiss)$/.test(t)) return 100;
  if (/^(?:minimi[sz]e|collapse|[–—−_])$/.test(t)) return 60;
  if (/^(?:close|dismiss|hide|minimi[sz]e) (?:the )?(?:dialog|modal|pop-?up|banner|window|panel|chat|messenger|this|offer|message|notification|toast|ad|promo|newsletter|sign-?up|form)(?: window| dialog)?$/.test(t)) return 95;
  if (/^(?:no,? thanks?|no thank you|not now|maybe later|not interested|skip|skip for now|remind me later|later|i'?ll pass|no,? i'?m good|no,? i'?ll pay full price|hide|minimi[sz]e|continue (?:on|in|to|with|using) (?:the )?(?:mobile )?(?:web|site|browser|website)|stay on (?:the )?(?:web|site|website|browser|mobile site)|use (?:the )?(?:mobile )?(?:web|website|browser)(?: instead)?|go to (?:the )?website)$/.test(t)) return 80;
  if (!t && /(?:^|[\s_-])(?:close|dismiss)(?:[\s_-]|$)|close-?(?:button|btn|icon)|btn-?close|modal-?close|icon-?close|aria:close|aria:dismiss/.test(a)) return 70;
  return 0;
}

/** What kind of pop-up a layer is, by its words and attributes: consent | app | newsletter | promo | chat | ai | toast | null. */
export function classify(text, attrs = '') {
  const t = String(text || '').toLowerCase().replace(/\s+/g, ' ');
  const a = String(attrs || '').toLowerCase();
  if (/intercom|drift-?(?:widget|frame)|zendesk|hubspot-messages|conversations-visitor|tawk|crisp-client|livechat|tidio|freshchat|fc_frame|chat-?widget|chatbot|messenger-?frame|olark|gorgias|kustomer|helpscout|beacon-container/.test(a)) return 'chat';
  if (/onetrust|cookiebot|cybotcookiebot|didomi|qc-cmp|truste|usercentrics|sp_message|privacy-mgmt|cookie-?(?:banner|consent|notice|law|bar)|consent-?(?:banner|manager|modal|dialog)|cmp-?(?:container|banner)|gdpr|cky-consent|cmplz|osano|klaro|iubenda|termly|axeptio|cc-window|cookieconsent/.test(a)) return 'consent';
  if (t.length < 3000 && /\bcookies?\b|\bconsent\b|\bgdpr\b|\bccpa\b|your privacy|privacy (?:choices|preferences|settings)|tracking technolog|we (?:and our partners )?(?:use|store|access)|personali[sz]ed ads|we value your privacy/.test(t)) return 'consent';
  if (/intercom|drift-?(?:widget|frame)|zendesk|launcher|hubspot-messages|tawk|crisp-client|livechat|tidio|freshchat|fc_frame|chat-?widget|chatbot|messenger-?frame|olark|gorgias|kustomer|helpscout|beacon-container/.test(a)) return 'chat';
  if (t.length > 2500) return null;
  if (/\bopen (?:in|the) (?:the )?app\b|\bget the app\b|\bdownload (?:our|the) app\b|\binstall (?:our |the )?app\b|\buse the app\b|\bcontinue in (?:the )?app\b|\bbetter (?:in|on) the app\b|\bapp store\b|\bgoogle play\b|app-?banner|smart-?banner/.test(t + ' ' + a)) return 'app';
  if (/\bnewsletter\b|\bsubscribe\b|\bsign up for (?:our )?(?:emails?|updates|the newsletter)\b|\bjoin (?:our )?(?:mailing )?list\b|\bget (?:\d+% off|exclusive|our latest)\b.*\bemail\b|\benter your email\b/.test(t)) return 'newsletter';
  if (/\b\d{1,2} ?% off\b|\bdiscount\b|\bcoupon\b|\bpromo(?:tion)?\b|\bspecial offer\b|\blimited[- ]time\b|\bfree shipping\b|\bunlock\b.*\boff\b|\bflash sale\b|\bdeal of the day\b|\bspin (?:the|to) win\b/.test(t)) return 'promo';
  if (/\bchat with us\b|\bhow can (?:we|i) help\b|\bask (?:me|us) anything\b|\bmessage us\b|\blive chat\b|\bneed help\? ?chat\b/.test(t)) return 'chat';
  if (/\bstart with ai\b|\btry (?:our |the )?(?:new )?ai\b|\bask ai\b|\bai assistant\b|\bmeet (?:our |the )?(?:new )?(?:ai|assistant|copilot)\b|\bwhat'?s new\b|\bnew feature\b/.test(t)) return 'ai';
  if (/toast|snackbar|notification-?(?:bar|banner)|announcement-?bar|promo-?bar/.test(a)) return 'toast';
  return null;
}

// ---------------------------------------------------------------- the page side
// One scan of what covers the page: a grid of hit-tests (through open shadow roots), each hit's outermost
// fixed/sticky/modal ancestor is a layer; plus the consent managers' own containers. For each layer: its kind, its
// controls (label, centre, how a consent banner or an overlay would rank it, whether a real click at the centre
// reaches it), the cross-origin frame inside it (Sourcepoint, TrustArc, chat widgets). With o.at = {x, y, box}: only
// whether the point is covered by a layer that does not hold the target, and that layer.
function pageScan(o, consentRank, closeRank, classify) {
  const W = innerWidth, H = innerHeight;
  const deadline = performance.now() + 450;
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const up = (e) => e.parentElement || (e.parentNode && e.parentNode.host) || null;
  const deepAt = (x, y) => { let r = document, e = null; for (let i = 0; i < 12; i++) { const n = r.elementFromPoint(x, y); if (!n || n === e) break; e = n; if (n.shadowRoot) r = n.shadowRoot; else break; } return e; };
  const shown = (e) => { const r = e.getBoundingClientRect(); if (r.width < 2 || r.height < 2) return false; const cs = getComputedStyle(e); return cs.visibility !== 'hidden' && cs.display !== 'none' && +cs.opacity > 0.05 && r.bottom > 0 && r.right > 0 && r.top < H && r.left < W; };
  const deepAll = (root, max = 2500) => {
    const out = [];
    let stop = false;
    const walk = (r) => {
      if (stop) return;
      const tw = (r.ownerDocument || document).createTreeWalker(r, 1);
      for (let e = tw.nextNode(); e; e = tw.nextNode()) {
        if (out.length >= max || ((out.length & 127) === 0 && performance.now() > deadline)) { stop = true; return; }
        out.push(e);
        if (e.shadowRoot) walk(e.shadowRoot);
        if (stop) return;
      }
    };
    if (root.shadowRoot) walk(root.shadowRoot);
    walk(root);
    return out;
  };
  const textOf = (e, all) => norm([e.innerText || '', ...all.filter((x) => x.shadowRoot).map((x) => [...x.shadowRoot.children].map((c) => c.innerText || '').join(' '))].join(' '));
  const attrsOf = (e) => norm([e.id, typeof e.className === 'string' ? e.className : '', e.getAttribute('role'), e.getAttribute('aria-label'), e.getAttribute('data-testid'), e.tagName === 'IFRAME' ? `${e.src} ${e.title} ${e.name}` : ''].join(' '));
  const CMPS = [['OneTrust', '#onetrust-banner-sdk, #onetrust-pc-sdk'], ['Cookiebot', '#CybotCookiebotDialog'], ['Didomi', '#didomi-notice, #didomi-popup .didomi-popup-container, .didomi-popup-container'],
    ['Quantcast', '#qc-cmp2-ui, .qc-cmp2-container'], ['TrustArc', '#truste-consent-track, #truste-consent-content, .truste_overlay + .truste_box_overlay'], ['Usercentrics', '#usercentrics-root, #usercentrics-cmp-ui, #uc-center-container'],
    ['Sourcepoint', '[id^="sp_message_container"]'], ['CookieYes', '.cky-consent-container, .cky-modal.cky-modal-open'], ['Complianz', '#cmplz-cookiebanner-container .cmplz-cookiebanner'], ['Osano', '.osano-cm-window .osano-cm-dialog'],
    ['Klaro', '.klaro .cookie-notice, .klaro .cookie-modal'], ['iubenda', '#iubenda-cs-banner'], ['Termly', '#termly-code-snippet-support [class*="termly-styles-root"]'], ['Axeptio', '#axeptio_overlay'], ['CookieConsent', '.cc-window, #cc-main .cm, #cc--main #cm'],
    ['Shopify', '#shopify-pc__banner'], ['Borlabs', '#BorlabsCookieBox'], ['Ketch', '#lanyard_root']];
  const layerOf = (e) => {
    let outer = null, inner = null;
    for (let n = e; n && n !== document.body && n !== document.documentElement; n = up(n)) {
      if (n.nodeType !== 1) continue;
      const cs = getComputedStyle(n);
      if (cs.position === 'fixed' || cs.position === 'sticky' || (n.tagName === 'DIALOG' && n.open) || n.getAttribute('aria-modal') === 'true') { outer = n; inner = inner || n; }
    }
    if (outer && outer !== inner && (outer.textContent || '').length > 4000) return inner; // an app shell that is fixed: the layer inside it
    return outer;
  };
  const CTRL = 'button,a[href],a[role],[role=button],[role=link],input[type=button],input[type=submit],[onclick],[aria-label][tabindex],[class*="close" i][tabindex],span[class*="close" i],div[class*="close" i]';
  const reg = [];
  const describe = (layer, cmp) => {
    const r = layer.getBoundingClientRect();
    const all = deepAll(layer);
    const text = textOf(layer, all);
    const attrs = attrsOf(layer) + ' ' + all.filter((x) => x.tagName === 'IFRAME').map(attrsOf).join(' ');
    const kind = cmp ? 'consent' : classify(text, attrs);
    const controls = [];
    for (const e of [layer, ...all]) {
      if (controls.length >= 40 || performance.now() > deadline) break;
      if (!e.matches || !e.matches(CTRL) || !shown(e)) continue;
      if (e.parentElement && e.parentElement.closest && e.parentElement.closest('button,[role=button]') && layer.contains(e.parentElement.closest('button,[role=button]'))) continue; // a part of a button
      const cr = e.getBoundingClientRect();
      const svgTitle = e.querySelector && e.querySelector('svg title') ? e.querySelector('svg title').textContent : '';
      const label = norm(e.innerText || (e.tagName === 'INPUT' ? e.value : '') || e.getAttribute('aria-label') || e.getAttribute('title') || svgTitle).slice(0, 80);
      const at = norm(`${typeof e.className === 'string' ? e.className : (e.className && e.className.baseVal) || ''} ${e.id} aria:${(e.getAttribute('aria-label') || '').toLowerCase()} ${e.getAttribute('title') || ''} ${e.getAttribute('data-testid') || ''}`);
      const x = cr.left + cr.width / 2, y = cr.top + cr.height / 2;
      const hit = deepAt(x, y);
      const c = consentRank(label) || consentRank(e.getAttribute('aria-label')) || (/close|dismiss/i.test(at) && !label ? { kind: 'close', score: 55 } : null);
      // A small unlabelled button in the layer's top-right corner (an icon ×).
      const corner = !label && cr.width <= 64 && cr.height <= 64 && cr.right >= r.right - 80 && cr.top <= r.top + 80;
      controls.push({ j: reg.push(e) - 1, label, x, y, w: cr.width, h: cr.height, direct: !!hit && (hit === e || e.contains(hit)),
        consent: c ? c.kind : null, cscore: c ? c.score : 0, close: Math.max(closeRank(label, at), closeRank(e.getAttribute('aria-label'), at), closeRank(e.getAttribute('title'), at)) || (corner ? 40 : 0), id: e.id || '', cls: typeof e.className === 'string' ? e.className.slice(0, 80) : '' });
    }
    const fr = all.filter((x) => x.tagName === 'IFRAME' && shown(x)).map((x) => ({ x, r: x.getBoundingClientRect() })).sort((p, q) => q.r.width * q.r.height - p.r.width * p.r.height)[0] || (layer.tagName === 'IFRAME' ? { x: layer, r } : null);
    const frame = fr && (fr.r.width * fr.r.height >= 0.4 * Math.max(1, r.width * r.height) || (!controls.length && fr.r.width * fr.r.height >= 0.05 * W * H)) ? { src: fr.x.src, x: fr.r.left + fr.x.clientLeft, y: fr.r.top + fr.x.clientTop, w: fr.r.width, h: fr.r.height } : null;
    const cls = typeof layer.className === 'string' ? layer.className.trim().split(/\s+/)[0] || '' : '';
    return { kind, cmp: cmp || null, key: `${layer.tagName.toLowerCase()}#${layer.id}.${cls}|${text.slice(0, 40)}`, text: text.slice(0, 120),
      modal: layer.tagName === 'DIALOG' || layer.getAttribute('aria-modal') === 'true' || /dialog/.test(layer.getAttribute('role') || '') || (r.width >= W * 0.9 && r.height >= H * 0.9),
      area: Math.round((Math.max(0, Math.min(W, r.right) - Math.max(0, r.left)) * Math.max(0, Math.min(H, r.bottom) - Math.max(0, r.top))) / (W * H) * 100) / 100,
      box: [r.left, r.top, r.right, r.bottom].map(Math.round), name: norm(layer.getAttribute('aria-label') || (layer.querySelector && layer.querySelector('h1,h2,h3,[role=heading]') && layer.querySelector('h1,h2,h3,[role=heading]').innerText) || text).slice(0, 60),
      controls, frame, textLen: text.length };
  };
  try { Object.defineProperty(window, '__kriyaPopups', { value: reg, configurable: true, writable: true }); } catch {}
  const cmpOf = (layer) => { for (const [name, sel] of CMPS) { try { if (layer.matches(sel) || layer.querySelector(sel) || (layer.closest && layer.closest(sel))) return name; } catch {} } return null; };
  if (o && o.at) {
    const { x, y, box } = o.at;
    const top = deepAt(x, y);
    if (!top) return { covered: false };
    const layer = layerOf(top);
    if (!layer) return { covered: false };
    let target = null;
    if (box) for (const e of document.elementsFromPoint(x, y)) { const q = e.getBoundingClientRect(); if (Math.abs(q.left - box[0]) <= 4 && Math.abs(q.top - box[1]) <= 4 && Math.abs(q.right - box[2]) <= 4 && Math.abs(q.bottom - box[3]) <= 4) { target = e; break; } }
    if (target && (layer.contains(target) || target === top || target.contains(top) || top.contains(target) || (top.tagName === 'LABEL' && top.control === target))) return { covered: false };
    if (!target && box && top.getBoundingClientRect) { const q = top.getBoundingClientRect(); if (q.left >= box[0] - 4 && q.top >= box[1] - 4 && q.right <= box[2] + 4 && q.bottom <= box[3] + 4) return { covered: false }; }
    return { covered: target ? 'yes' : 'maybe', layer: describe(layer, cmpOf(layer)), top: `${top.tagName.toLowerCase()}${norm(top.innerText || top.getAttribute('aria-label') || '') ? ` "${norm(top.innerText || top.getAttribute('aria-label')).slice(0, 40)}"` : ''}` };
  }
  const layers = new Map();
  for (const [name, sel] of CMPS) {
    for (const e of document.querySelectorAll(sel)) {
      let v = e;
      if (e.id === 'usercentrics-root' && e.shadowRoot) v = [...e.shadowRoot.querySelectorAll('*')].find((x) => shown(x) && /fixed/.test(getComputedStyle(x).position)) || e;
      if (shown(v) && !layers.has(v)) layers.set(v, name);
    }
  }
  const xs = [0.02, 0.15, 0.3, 0.5, 0.7, 0.85, 0.98].map((f) => f * W), ys = [0.01, 0.04, 0.12, 0.3, 0.5, 0.7, 0.88, 0.96, 0.99].map((f) => f * H);
  for (const x of xs) for (const y of ys) {
    const e = deepAt(x, y);
    const l = e && layerOf(e);
    if (!l || layers.has(l) || [...layers.keys()].some((k) => k.contains(l) || l.contains(k))) continue;
    layers.set(l, cmpOf(l));
  }
  const out = [...layers].map(([l, cmp]) => describe(l, cmp)).filter((d) => d.kind || d.modal || d.area >= 0.15);
  const scripts = [...document.scripts].map((s) => s.src).join(' ');
  return { host: location.hostname, url: location.href, layers: out,
    cmpScript: !!(window.OneTrust || window.Optanon || window.Cookiebot || window.Didomi || window.__tcfapi || window.UC_UI || window.truste || window.__cmp || window._sp_) || /cookielaw|onetrust|cookiebot|didomi|quantcast|trustarc|usercentrics|privacy-mgmt|cookieyes|cmp\./i.test(scripts),
    cookies: document.cookie.split(';').map((c) => c.split('=')[0].trim()).filter(Boolean) };
}

export const JS_SCAN = `((o) => (${pageScan.toString()})(o, ${consentRank.toString()}, ${closeRank.toString()}, ${classify.toString()}))`;

// Inside a cross-origin frame (Sourcepoint, TrustArc, a chat widget): its controls, ranked the same way.
function frameControls(consentRank, closeRank) {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const out = [];
  const all = []; const walk = (r) => { for (const e of r.querySelectorAll('*')) { all.push(e); if (e.shadowRoot) walk(e.shadowRoot); } }; walk(document);
  window.__kriyaPopups = [];
  for (const e of all) {
    if (!e.matches('button,a,[role=button],input[type=button],input[type=submit],[aria-label][tabindex]')) continue;
    const r = e.getBoundingClientRect(); const cs = getComputedStyle(e);
    if (r.width < 2 || r.height < 2 || cs.visibility === 'hidden' || cs.display === 'none') continue;
    const label = norm(e.innerText || e.value || e.getAttribute('aria-label') || e.getAttribute('title')).slice(0, 80);
    const at = `${typeof e.className === 'string' ? e.className : ''} ${e.id} aria:${(e.getAttribute('aria-label') || '').toLowerCase()}`;
    const c = consentRank(label) || consentRank(e.getAttribute('aria-label'));
    out.push({ j: window.__kriyaPopups.push(e) - 1, label, x: r.left + r.width / 2, y: r.top + r.height / 2, direct: true, consent: c ? c.kind : null, cscore: c ? c.score : 0, close: Math.max(closeRank(label, at), closeRank(e.getAttribute('aria-label'), at), closeRank(e.getAttribute('title'), at)) });
  }
  return { controls: out, text: norm(document.body ? document.body.innerText : '').slice(0, 2000) };
}
const JS_FRAME = `(${frameControls.toString()})(${consentRank.toString()}, ${closeRank.toString()})`;

// ---------------------------------------------------------------- memory and settings
const FILE = () => path.join(STATE, 'popups.json');
const site = (host) => String(host || '').toLowerCase().replace(/^www\./, '');
export function memory() {
  try { return JSON.parse(fs.readFileSync(FILE(), 'utf8')); } catch { return { sites: {} }; }
}
export function remember(host, patch) {
  const m = memory();
  m.sites ??= {};
  m.sites[site(host)] = { ...(m.sites[site(host)] ?? {}), ...patch, at: Date.now() };
  const keys = Object.keys(m.sites);
  if (keys.length > 2000) for (const k of keys.sort((a, b) => m.sites[a].at - m.sites[b].at).slice(0, keys.length - 2000)) delete m.sites[k];
  writeState(FILE(), m);
}
export const recall = (host) => memory().sites?.[site(host)] ?? null;
/** On unless the browser settings say popups: false (KRIYA_BROWSER_POPUPS=0, Settings). */
export const enabled = () => readSettings(STATE).popups !== false;

// ---------------------------------------------------------------- acting on them
const NAMES = { consent: 'cookie banner', newsletter: 'newsletter pop-up', promo: 'promo dialog', app: 'app-install banner', chat: 'chat widget', ai: 'AI promo panel', toast: 'notification toast' };
/** Overlays closed without being asked (when not opened by the agent's own click): everything but an unknown modal. */
export const AUTO = new Set(['newsletter', 'promo', 'app', 'chat', 'ai', 'toast']);
const quoted = (s) => `"${String(s).slice(0, 40)}"`;

export async function scan(tab, o = {}) {
  const t0 = Date.now();
  try {
    const r = await tab.js(JS_SCAN, o, 5000);
    if (Date.now() - t0 > 1500) tab.heavyUntil = Date.now() + 15_000;
    return r;
  } catch {
    tab.heavyUntil = Date.now() + 15_000;
    return null;
  }
}

/** Click a control a scan returned: a real click at its centre, or the element's click() when something is over it. */
async function press(tab, c, frame) {
  if (frame) return frame.click(c);
  if (c.direct) await tab.mouse(c.x, c.y);
  else await tab.js(`((j) => { const e = window.__kriyaPopups && window.__kriyaPopups[j]; if (e) e.click(); })`, c.j, 3000);
}

/** The controls inside a cross-origin frame of a layer, and a click on one (coordinates mapped to the page). */
export async function frameOf(tab, layer) {
  if (!layer.frame?.src) return null;
  const b = await browserCdp();
  const { targetInfos } = await b.send('Target.getTargets');
  const t = targetInfos.find((x) => x.type === 'iframe' && x.url === layer.frame.src) ?? targetInfos.find((x) => x.type === 'iframe' && layer.frame.src.startsWith(x.url.split('?')[0]) && x.url);
  let run;
  if (t) {
    const { sessionId } = await b.send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
    run = async (expr) => (await b.send('Runtime.evaluate', { expression: expr, returnByValue: true }, 5000, sessionId)).result?.value;
    tab.detachFrame = () => b.send('Target.detachFromTarget', { sessionId }).catch(() => {});
  } else {
    // An in-process frame (same site): an isolated world in it.
    const { frameTree } = await tab.cmd('Page.getFrameTree');
    const bare = (u) => String(u).split(/[?#]/)[0];
    const find = (n) => (n.frame.url === layer.frame.src || (n.frame.url && bare(n.frame.url) === bare(layer.frame.src)) ? n.frame : (n.childFrames ?? []).map(find).find(Boolean));
    const f = find(frameTree);
    if (!f) return null;
    const { executionContextId } = await tab.cmd('Page.createIsolatedWorld', { frameId: f.id, worldName: 'kriya-popups' });
    run = async (expr) => (await tab.cmd('Runtime.evaluate', { expression: expr, contextId: executionContextId, returnByValue: true }, 5000)).result?.value;
  }
  const inner = await run(JS_FRAME).catch(() => null);
  if (!inner) return null;
  const controls = inner.controls.map((c) => ({ ...c, x: layer.frame.x + c.x, y: layer.frame.y + c.y }));
  return { controls, text: inner.text, click: async (c) => {
    const pt = [c.x, c.y];
    if (pt[0] >= 0 && pt[1] >= 0) await tab.mouse(pt[0], pt[1]);
    else await run(`window.__kriyaPopups[${c.j}].click()`);
  } };
}

/** Is a layer (by its key) still on screen? */
async function still(tab, layer) {
  const s = await scan(tab);
  if (!s) return false;
  return s.layers.some((l) => l.key === layer.key || (layer.kind === 'consent' && l.kind === 'consent' && l.cmp === layer.cmp && l.cmp));
}

const best = (cs, f) => cs.filter(f).sort((a, b) => b.cscore - a.cscore || b.close - a.close)[0] ?? null;

/** Decline a consent banner. Returns a result phrase, or null when it was left alone. */
async function decline(tab, layer, host) {
  let frame = null;
  let controls = layer.controls;
  if (layer.frame && !controls.some((c) => c.consent)) {
    frame = await frameOf(tab, layer).catch(() => null);
    if (frame) controls = frame.controls;
  }
  const mem = recall(host)?.consent;
  const label = (c) => c.label.toLowerCase();
  const cookiesBefore = new Set((await scan(tab))?.cookies ?? []);
  let pick = mem?.label ? controls.find((c) => label(c) === mem.label.toLowerCase() && c.consent && c.consent !== 'accept' && c.consent !== 'manage') : null;
  let choice = pick ? mem.choice : null;
  if (!pick && (pick = best(controls, (c) => c.consent === 'reject'))) choice = 'declined';
  if (!pick && (pick = best(controls, (c) => c.consent === 'essential'))) choice = 'only essential';
  if (!pick) {
    // No reject on the first layer: its settings, then reject / save with nothing switched on.
    const manage = best(controls, (c) => c.consent === 'manage' && !/learn more|details|more info/i.test(c.label));
    if (manage) {
      await press(tab, manage, frame);
      // Its settings take a moment (a privacy manager in another frame): look for a way out for up to 3 s.
      let cs = [], f2 = null;
      for (const end = Date.now() + 3000; Date.now() < end;) {
        await sleep(400);
        const s = await scan(tab);
        const next = s?.layers.find((l) => l.kind === 'consent') ?? null;
        cs = next?.controls ?? [];
        f2 = null;
        const done = (list) => list.some((c) => c.consent === 'reject' || c.consent === 'essential' || c.consent === 'save');
        if (!done(cs) && (next?.frame || frame)) { f2 = await frameOf(tab, next?.frame ? next : layer).catch(() => null); if (f2) cs = f2.controls; }
        if (done(cs) || !next) break;
      }
      const p2 = best(cs, (c) => c.consent === 'reject') ?? best(cs, (c) => c.consent === 'essential') ?? best(cs, (c) => c.consent === 'save');
      if (p2) {
        await press(tab, p2, f2);
        await sleep(600);
        const gone = !(await scan(tab))?.layers.some((l) => l.kind === 'consent');
        if (gone) {
          const what = p2.consent === 'save' ? 'only essential, via its settings' : `${p2.consent === 'reject' ? 'declined' : 'only essential'}, via its settings`;
          remember(host, { consent: { cmp: layer.cmp, label: null, choice: what, cookies: newCookies(cookiesBefore, await scan(tab)) } });
          return `closed cookie banner${layer.cmp ? ` (${layer.cmp})` : ''} (${what}: "${manage.label.slice(0, 30)}" → ${quoted(p2.label)})`;
        }
      }
      return `cookie banner${layer.cmp ? ` (${layer.cmp})` : ''} left open: no way to decline found (opened its settings)`;
    }
    if ((pick = best(controls, (c) => c.consent === 'close'))) choice = 'closed without a choice';
  }
  if (!pick) {
    const accepts = controls.filter((c) => c.consent === 'accept');
    // Accept only when it is the one choice there is (an "OK, got it" notice).
    if (accepts.length && !controls.some((c) => c.consent && c.consent !== 'accept' && !(c.consent === 'manage' && /learn more|details|more info|privacy|policy/i.test(c.label)))) { pick = accepts[0]; choice = 'accepted: the only option'; }
  }
  if (!pick) return null;
  await press(tab, pick, frame);
  await sleep(500);
  if (await still(tab, layer)) { await sleep(700); if (await still(tab, layer)) return `cookie banner${layer.cmp ? ` (${layer.cmp})` : ''} still open after ${quoted(pick.label || '×')}`; }
  remember(host, { consent: { cmp: layer.cmp, label: pick.label, choice, cookies: newCookies(cookiesBefore, await scan(tab)) } });
  return `closed cookie banner${layer.cmp ? ` (${layer.cmp})` : ''} (${choice}${pick.label ? `: ${quoted(pick.label)}` : ''})`;
}
const newCookies = (before, s) => (s?.cookies ?? []).filter((c) => !before.has(c)).slice(0, 8);

/** Close an overlay by its ×/"No thanks", else Escape. Returns a result phrase, or null. */
export async function closeOverlay(tab, layer) {
  let controls = layer.controls;
  let frame = null;
  if (layer.frame && !controls.some((c) => c.close)) { frame = await frameOf(tab, layer).catch(() => null); if (frame) controls = frame.controls; }
  const name = NAMES[layer.kind] ?? (layer.modal ? 'dialog' : 'overlay');
  const pick = controls.filter((c) => c.close > 0).sort((a, b) => b.close - a.close)[0];
  if (pick) {
    await press(tab, pick, frame);
    await sleep(450);
    if (!(await still(tab, layer))) return `closed ${name} (${pick.label ? quoted(pick.label) : '×'})`;
  }
  if (layer.modal || layer.kind) {
    await tab.key('Escape');
    await sleep(350);
    if (!(await still(tab, layer))) return `closed ${name} (Escape)`;
  }
  return null;
}

/** Does the agent's instruction mean this pop-up (it wants to use it: leave it)? Its kind named ("the newsletter
 *  box", "the cookie banner", "the chat"), a control's label, or its heading. */
const KIND_WORDS = { consent: /cookie|consent|privacy|gdpr|accept|reject|decline/, newsletter: /newsletter|subscri|e-?mail|sign ?up/, promo: /promo|offer|coupon|discount|deal/, app: /\bapp\b|install/, chat: /chat|messag/, ai: /\bai\b|assistant/, toast: /toast|notification/ };
export function wanted(layer, intent) {
  if (!intent) return false;
  const t = String(intent).toLowerCase();
  if (KIND_WORDS[layer.kind]?.test(t) || /\b(?:pop-?up|modal|dialog|overlay|banner)\b/.test(t)) return true;
  if (layer.controls.some((c) => c.label.length >= 3 && !c.close && t.includes(c.label.toLowerCase().slice(0, 40)))) return true;
  return layer.name.length >= 4 && t.includes(layer.name.toLowerCase().slice(0, 40));
}

// The consent managers' own "choice made" cookies.
const CONSENT_COOKIES = /^(?:OptanonAlertBoxClosed|CookieConsent|didomi_token|euconsent-v2|consentUUID|cmplz_banner-status|cookieyes-consent|osano_consentmanager|notice_preferences|notice_gdpr_prefs|uc_user_interaction|borlabs-cookie|_iub_cs-\d+|axeptio_cookies|cc_cookie|klaro|termly_gdpr_consent|_shopify_tracking_consent)$/;

/** Before acting / after a page load: decline consent banners, close overlays not part of the task. Returns the
 *  phrases for the result ("closed cookie banner (OneTrust) (declined: "Reject All")"). Never throws. */
export async function tidy(tab, { intent = '', load = false } = {}) {
  if (!enabled() || tab.dialog || (tab.heavyUntil && Date.now() < tab.heavyUntil)) return [];
  const notes = [];
  try {
    let s = await scan(tab);
    if (!s) return notes;
    if (tab.popupUrl !== s.url) { tab.popupUrl = s.url; tab.ownPopups = new Set(); }
    if (load && !s.layers.some((l) => l.kind === 'consent')) {
      // A banner that comes a moment after the load: wait for it where this site showed one (and its consent cookies
      // are not set), or a consent manager is on the page.
      // Not when the choice is already stored (its cookies, a consent manager's own cookie), nor twice on one site
      // for this tab when nothing came.
      const mem = recall(s.host)?.consent;
      const set = (mem?.cookies?.length && mem.cookies.every((c) => s.cookies.includes(c))) || s.cookies.some((c) => CONSENT_COOKIES.test(c));
      tab.popupWaited ??= new Set();
      const wait = set || tab.popupWaited.has(s.host) ? 0 : mem ? 3000 : s.cmpScript ? 1500 : 0;
      if (wait) tab.popupWaited.add(s.host);
      for (const end = Date.now() + wait; Date.now() < end && !s.layers.some((l) => l.kind === 'consent');) {
        await sleep(200);
        s = (await scan(tab)) ?? s;
      }
    }
    for (const l of s.layers.filter((x) => x.kind === 'consent')) {
      if (wanted(l, intent)) continue;
      const r = await decline(tab, l, s.host).catch(() => null);
      if (r) notes.push(r);
      break; // one banner: the second layer is usually the same manager's
    }
    if (notes.length) s = (await scan(tab)) ?? s;
    for (const l of s.layers.filter((x) => AUTO.has(x.kind) && !tab.ownPopups?.has(x.key))) {
      if (wanted(l, intent)) continue;
      if (l.kind === 'chat' && l.area < 0.04) continue; // a closed chat launcher: nothing to close
      const r = await closeOverlay(tab, l).catch(() => null);
      if (r) notes.push(r);
    }
  } catch {} finally { await tab.detachFrame?.(); tab.detachFrame = null; }
  return notes;
}

/** After the agent's own click: overlays that appeared and that its words name are the task's (never auto-closed). */
export async function noteOwn(tab, before, instruction) {
  if (!enabled() || (tab.heavyUntil && Date.now() < tab.heavyUntil)) return;
  const s = await scan(tab);
  if (!s) return;
  if (tab.popupUrl !== s.url) { tab.popupUrl = s.url; tab.ownPopups = new Set(); }
  const words = String(instruction || '').toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? [];
  for (const l of s.layers) {
    if (before?.has(l.key) || l.kind === 'consent') continue;
    if (!AUTO.has(l.kind) || words.some((w) => l.text.toLowerCase().includes(w) || l.name.toLowerCase().includes(w))) tab.ownPopups.add(l.key);
  }
}

/** A click target covered by another element: close the pop-up over it (once) or say what covers it.
 *  Returns { notes, retry } (retry: locate the target again and check once more) or throws "not clicked". */
export async function coverCheck(tab, f, what) {
  if (!f || f.x == null) return { notes: [] };
  const c = await tab.js(JS_SCAN, { at: { x: f.x, y: f.y, box: f.box ?? null } }, 4000).catch(() => null);
  if (!c?.covered) return { notes: [] };
  const l = c.layer;
  const closable = l.kind === 'consent' || (AUTO.has(l.kind) && !tab.ownPopups?.has(l.key));
  if (closable && enabled()) {
    const host = (await tab.js('location.hostname').catch(() => '')) ?? '';
    const r = l.kind === 'consent' ? await decline(tab, l, host).catch(() => null) : await closeOverlay(tab, l).catch(() => null);
    await tab.detachFrame?.(); tab.detachFrame = null;
    if (r && !/left open|still open/.test(r)) return { notes: [r], retry: true };
  }
  if (c.covered === 'maybe') return { notes: [] }; // the target is not known exactly (vision): click as before
  throw new Error(`not clicked: ${what} is covered by ${NAMES[l.kind] ?? (l.modal ? 'a dialog' : 'a fixed/sticky element')}${l.name ? ` "${l.name.slice(0, 50)}"` : ''} (${c.top} is on top there)${closable && !enabled() ? '; pop-up handling is off' : ''}; close it first (its × or "press Escape"), or scroll the target clear of it`);
}

// ---------------------------------------------------------------- pop-up windows and new tabs
/** Tabs opened by a tab (window.open, target=_blank). */
export async function openedBy(id) {
  const { targetInfos } = await (await browserCdp()).send('Target.getTargets');
  return targetInfos.filter((t) => t.type === 'page' && t.openerId === id).map((t) => t.targetId);
}

// BR2: the session's record (state/sessions/<name>.json) keeps the pop-ups already followed or passed over (`seen`),
// so the MCP servers and the canvas backend (which follows them for the live view as they open) agree on one tab.

/** The newest pop-up the session's current tab opened that nobody followed yet: the record's patch to follow it
 *  ({id, openers, seen}), or null. Pure: `targets` = Target.getTargets' pages. */
export function adopt(rec, targets) {
  if (!rec?.id) return null;
  const seen = rec.seen ?? [];
  const fresh = targets.filter((t) => t.type === 'page' && t.openerId === rec.id && !seen.includes(t.targetId)).map((t) => t.targetId);
  if (!fresh.length) return null;
  return { id: fresh[fresh.length - 1], openers: [...(rec.openers ?? []), rec.id], seen: [...seen, ...fresh].slice(-100) };
}

/** The session's tabs for the live view's strip: its own tab (the first opener) and every open page opened from it
 *  (and from those), the pop-ups in the order they were followed; `active` is the session's tab. Pure. */
export function family(rec, targets) {
  if (!rec?.id) return [];
  const pages = new Map(targets.filter((t) => t.type === 'page').map((t) => [t.targetId, t]));
  const root = (rec.openers ?? []).find((id) => pages.has(id)) ?? rec.id;
  const fromRoot = (id) => {
    for (let i = 0, x = pages.get(id); x && i < 20; i++, x = pages.get(x.openerId)) if (x.targetId === root) return true;
    return false;
  };
  const seen = rec.seen ?? [];
  const order = (id) => (id === root ? -1 : seen.includes(id) ? seen.indexOf(id) : 1e6);
  return [...pages.values()].filter((t) => fromRoot(t.targetId)).sort((a, b) => order(a.targetId) - order(b.targetId))
    .map((t) => ({ id: t.targetId, title: String(t.title || t.url || '').slice(0, 80), url: String(t.url || '').slice(0, 300), active: t.targetId === rec.id, popup: t.targetId !== root }));
}

/** The openers of tab `id` up to the session's first tab (first first): the way back when it closes. Pure. */
export function openersOf(rec, targets, id) {
  const pages = new Map(targets.filter((t) => t.type === 'page').map((t) => [t.targetId, t]));
  const out = [];
  for (let i = 0, x = pages.get(pages.get(id)?.openerId); x && i < 20; i++, x = pages.get(x.openerId)) {
    out.unshift(x.targetId);
    if (x.targetId === ((rec.openers ?? [])[0] ?? rec.id)) break;
  }
  return out;
}

// BR3: what the MCP server does when a pop-up is followed or closed (its own canvas tab, lib/popuptabs.mjs); set by
// mcp.mjs, which has the agent's token. A failure there never fails the verb.
export const popupHooks = { opened: null, closed: null };
const hook = async (name, ...a) => { try { await popupHooks[name]?.(...a); } catch {} };

/** Follow a pop-up / new tab the session's tab opened since it was last looked at. Returns result phrases. */
export async function followPopups(tab) {
  const notes = [];
  // The live view got there first (server.mjs follows pop-ups as they open): name it as if followed here.
  if (tab.popupArrived) {
    tab.popupArrived = false;
    await tab.settle(400);
    const info = await tab.info();
    notes.push(`→ opened pop-up "${String(info.title || info.url).slice(0, 80)}"`);
    await hook('opened', tab, { id: tab.id, title: info.title, url: info.url });
  }
  for (let i = 0; i < 3; i++) {
    const { targetInfos } = await (await browserCdp()).send('Target.getTargets').catch(() => ({ targetInfos: [] }));
    const rec = { ...(getSession(tab.session) ?? {}), id: tab.id, openers: tab.popupStack };
    const patch = adopt(rec, targetInfos);
    if (!patch) break;
    saveSession(tab.session, { seen: patch.seen });
    await tab.follow(patch.id, { popup: true });
    await tab.settle(400);
    const info = await tab.info();
    notes.push(`→ opened pop-up "${String(info.title || info.url).slice(0, 80)}"`);
    await hook('opened', tab, { id: tab.id, title: info.title, url: info.url });
  }
  return notes;
}

/** Seed what a tab has opened so far (so only later pop-ups are followed): once per tab in this process. */
export async function seenPopups(tab) {
  tab.knownKids ??= new Set();
  if (tab.knownKids.has(tab.id)) return;
  tab.knownKids.add(tab.id);
  const kids = await openedBy(tab.id).catch(() => []);
  const seen = getSession(tab.session)?.seen ?? [];
  const add = kids.filter((k) => !seen.includes(k));
  if (add.length) saveSession(tab.session, { seen: [...seen, ...add].slice(-100) });
}

/** The pop-up the session was on closed: back on its opener (Tab.attach does it). Returns result phrases. */
export async function returnFromPopup(tab) {
  const back = await returnFrom(tab);
  if (back.length) await hook('closed', tab);
  return back;
}
async function returnFrom(tab) {
  if (tab.popupNotes.length) return tab.popupNotes.splice(0); // already back (a command found the pop-up gone)
  if (!tab.popupStack?.length) return [];
  const { targetInfos } = await (await browserCdp()).send('Target.getTargets').catch(() => ({ targetInfos: null }));
  if (!targetInfos) return [];
  if (targetInfos.some((t) => t.targetId === tab.id) && !tab.c?.closed) return [];
  await sleep(150);
  await tab.attach();
  return tab.popupNotes.splice(0);
}
