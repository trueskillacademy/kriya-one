// Grounding: turn "the blue Sign in button" into a point on the screen.
// 1. A vision grounding service (LocateAnything-3B, Holo, … : the same LocateAnything-style API): the viewport
//    screenshot + the description -> a box (this worked much better than the accessibility tree, even on pages with no
//    accessibility tags). Which ones: the `vision` services of the launchpad's Settings → Services, which the agent
//    server passes to tools that declare the kind: UPA_SERVICE_VISION_LIST (all of them, JSON, the default first) and
//    UPA_SERVICE_VISION_URL / _TOKEN / _TIMEOUT_MS (the default; what an older agent server passes). LOCATE_URL (+
//    LOCATE_TOKEN) overrides them all.
// 2. Fallback when none is configured, it is unreachable or finds nothing: a DOM match on the page (visible text,
//    aria-label, placeholder, title, alt, name, the <label>), scored on the description's words and element kind.
//    With nothing configured this is the only path (LocateAnything's licence is non-commercial: never assumed).
// Which one a session uses is switchable at runtime (the live view's dropdown, browser_grounding): state/grounding.json
// = {default, sessions: {<session>: choice}}, read on every call, so the MCP servers (master and workers) and the
// canvas backend agree without a restart. A choice is a service id, "<id>+zoom" (the service's own second, zoomed-in
// pass: Holo's `zoom=true`, offered only when its GET /v1/tasks lists a zoom option) or "dom" (DOM only).
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { STATE, VIEWPORT } from './browser.mjs';
import { resolveFrameRow } from './frames.mjs';
import { JS_CONTAINER, JS_MATCH, JS_RESOLVE_SCROLLS, indexOf, namesControl, parseTarget } from './dom.mjs';

const svcOf = (id, label, url, token, timeoutMs, isDefault) => ({
  id,
  label,
  name: String(label).replace(/\s*\([^)]*\)\s*$/, '').trim() || id, // "LocateAnything (vision grounding)" → "LocateAnything"
  url: String(url).trim().replace(/\/+$/, ''),
  headers: token ? { authorization: `Bearer ${token}` } : {},
  timeoutMs: Number(timeoutMs) || 30000,
  default: !!isDefault,
});

/** The vision services this tool may use, the default first: [{id, label, name, url, headers, timeoutMs}]. Read per call (tests change the env). */
export function visionServices(env = process.env) {
  const override = (env.LOCATE_URL ?? '').trim();
  if (override) return [svcOf('locate', 'LOCATE_URL', override, env.LOCATE_TOKEN, 0, true)];
  let list = [];
  try {
    const raw = JSON.parse(env.UPA_SERVICE_VISION_LIST || '[]');
    list = (Array.isArray(raw) ? raw : [])
      .filter((s) => s && /^[a-z][a-z0-9_-]{0,31}$/.test(s.id) && /^https?:\/\//.test(s.url ?? ''))
      .map((s) => svcOf(s.id, s.label || s.id, s.url, s.token, s.timeout_ms, s.default));
  } catch {}
  if (list.length) return list;
  const url = (env.UPA_SERVICE_VISION_URL ?? '').trim();
  return url ? [svcOf('vision', 'Vision model', url, env.UPA_SERVICE_VISION_TOKEN, env.UPA_SERVICE_VISION_TIMEOUT_MS, true)] : [];
}

/** The default grounding service: {url, headers, timeoutMs}, or null. */
export function locateService(env = process.env) {
  const s = visionServices(env)[0];
  return s ? { url: s.url, headers: s.headers, timeoutMs: s.timeoutMs } : null;
}

// ---------------------------------------------------------------- the choice, per session
const choiceFile = () => path.join(STATE, 'grounding.json');
function readChoices() {
  try {
    const j = JSON.parse(fs.readFileSync(choiceFile(), 'utf8'));
    return { default: typeof j.default === 'string' ? j.default : null, sessions: j.sessions && typeof j.sessions === 'object' ? j.sessions : {} };
  } catch {
    return { default: null, sessions: {} };
  }
}

/**
 * What a session grounds with: {id, name, svc, zoom}. Its own choice, else the agent's last one, else the default
 * service (or DOM only when there is none). A choice whose service is gone falls back the same way.
 */
export function resolve(session = 'main', env = process.env) {
  const list = visionServices(env);
  const c = readChoices();
  const dom = { id: 'dom', name: 'DOM only', svc: null, zoom: false };
  for (const want of [c.sessions[session], c.default]) {
    if (typeof want !== 'string') continue;
    if (want === 'dom') return dom;
    const m = /^(.+?)(\+zoom)?$/.exec(want);
    const svc = list.find((s) => s.id === m[1]);
    if (svc) return { id: want, name: svc.name + (m[2] ? ' + zoom' : ''), svc, zoom: !!m[2] };
  }
  return list[0] ? { id: list[0].id, name: list[0].name, svc: list[0], zoom: false } : dom;
}

/** Switch a session (and the agent's default for sessions that never chose) to a choice from options(). */
export async function setChoice(session, choice, env = process.env) {
  const id = String(choice ?? '');
  if (!(await options(session, env)).some((o) => o.id === id)) throw new Error(`unknown grounding "${id.slice(0, 40)}"`);
  const c = readChoices();
  writeChoices({ default: id, sessions: { ...c.sessions, [session]: id } });
  return resolve(session, env);
}

function writeChoices(c) {
  const tmp = `${choiceFile()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ ...c, at: Date.now() }));
  fs.renameSync(tmp, choiceFile()); // atomic: the other processes read it on every call
}

/** Forget a closed session's own choice (the agent's default stays). */
export function dropChoice(session) {
  const c = readChoices();
  if (!(session in c.sessions)) return;
  delete c.sessions[session];
  try { writeChoices(c); } catch {}
}

// ---------------------------------------------------------------- probes (cached per URL)
const health = new Map(); // url → {at, ok}
/** Does the service answer GET /health? Cached 20 s. */
async function healthy(svc, force = false) {
  const h = health.get(svc.url);
  if (!force && h && Date.now() - h.at < 20000) return h.ok;
  const ok = await fetch(`${svc.url}/health`, { headers: svc.headers, signal: AbortSignal.timeout(1500) }).then((r) => r.ok, () => false);
  health.set(svc.url, { at: Date.now(), ok });
  return ok;
}

const zoomProbe = new Map(); // url → {at, ok}
/** Does the service do its own zoom-in pass? Its GET /v1/tasks lists `options.zoom` (Holo does, LocateAnything does
 *  not). Cached 10 min once it answered, 20 s when it didn't. */
export async function zoomable(svc) {
  const z = zoomProbe.get(svc.url);
  if (z && Date.now() - z.at < (z.answered ? 600000 : 20000)) return z.ok;
  let ok = false, answered = false;
  try {
    const r = await fetch(`${svc.url}/v1/tasks`, { headers: svc.headers, signal: AbortSignal.timeout(1500) });
    answered = r.ok;
    if (r.ok) ok = !!(await r.json())?.options?.zoom;
  } catch {}
  zoomProbe.set(svc.url, { at: Date.now(), ok, answered });
  return ok;
}

/** The dropdown: every vision service, its "+ zoom" twin when it has one, then DOM only. The current choice is always listed. */
export async function options(session = 'main', env = process.env) {
  const out = [];
  for (const s of visionServices(env)) {
    out.push({ id: s.id, name: s.name, title: `${s.label} · ${s.url}` });
    if (await zoomable(s)) out.push({ id: `${s.id}+zoom`, name: `${s.name} + zoom`, title: `${s.label} · ${s.url} · a second pass zoomed in around the first guess (slower, more precise on small targets)` });
  }
  const cur = resolve(session, env);
  if (cur.zoom && !out.some((o) => o.id === cur.id)) out.push({ id: cur.id, name: cur.name, title: `${cur.svc.label} · ${cur.svc.url} · zoom` });
  out.push({ id: 'dom', name: 'DOM only', title: 'No vision model: elements are found by their text in the page' });
  return out;
}

/** The session's vision service's base URL if it answers /health, else null (DOM only, or unreachable). */
export async function locateUrl(force = false, session = 'main') {
  const { svc } = resolve(session);
  if (!svc) return null;
  return (await healthy(svc, force)) ? svc.url : null;
}

/** What the session grounds with, for results and the live view: {choice, name, vision, reachable, options}. */
export async function groundingState(session = 'main') {
  const r = resolve(session);
  return { choice: r.id, name: r.name, vision: !!r.svc, reachable: r.svc ? !!(await locateUrl(false, session)) : null, options: await options(session) };
}

/** One short phrase: "Holo + zoom", "LocateAnything (unreachable: DOM fallback)", "DOM only". */
export async function groundingLine(session = 'main') {
  const r = resolve(session);
  if (!r.svc) return visionServices().length ? 'DOM only' : 'DOM only (no vision service configured)';
  return (await locateUrl(false, session)) ? r.name : `${r.name} (unreachable: DOM fallback)`;
}

/** A vision model on a screenshot (1 image px = 1 CSS px): [{x, y, box}] best first. Greedy decoding, so the same
 *  screen and description always give the same answer. The session's choice says which service, and whether it zooms. */
export async function locateVision(shot, text, all = false, session = 'main') {
  return visionWith(resolve(session), shot, text, all ? 'ground' : 'gui');
}

// What is under a point: 'button "Sign in"'.
export const JS_AT = `(([x, y]) => { const e = document.elementFromPoint(x, y); if (!e) return '';
  const a = e.closest('a,button,input,textarea,select,label,summary,[role],[onclick],[tabindex],[contenteditable]') || e;
  const t = (a.innerText || (a.type === 'password' || a.dataset?.kriyaVault ? '' : a.value) || a.placeholder || a.getAttribute('aria-label') || a.title || a.alt || '').replace(/\\s+/g, ' ').trim();
  return a.tagName.toLowerCase() + (a.type && a.tagName !== 'BUTTON' ? '[' + a.type + ']' : '') + (t ? ' "' + t.slice(0, 50) + '"' : ''); })`;

export const JS_EDITABLE_AT = `(([x, y]) => { const e = document.elementFromPoint(x, y); if (!e) return false;
  const a = e.closest('input,textarea,[contenteditable=""],[contenteditable=true],[role=textbox],[role=searchbox],[role=combobox],.xterm');
  return !!a && !(a.tagName === 'INPUT' && /^(button|submit|checkbox|radio|image|reset|file|hidden)$/.test(a.type)); })`;

// Visible text, one line per text row (the viewport, or the whole page). Bounded so 30k+ node SPAs never hang.
export const JS_TEXT = `((whole) => { const out = []; const H = innerHeight, W = innerWidth; let last = null;
  const deadline = performance.now() + 800; let nodes = 0;
  const w = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT); let n;
  while ((n = w.nextNode())) { if (++nodes > 15000 || ((nodes & 127) === 0 && performance.now() > deadline)) break;
    const p = n.parentElement; if (!p || /^(SCRIPT|STYLE|NOSCRIPT)$/.test(p.tagName)) continue;
    const t = n.textContent.replace(/\\s+/g, ' ').trim(); if (!t) continue;
    const r = document.createRange(); r.selectNodeContents(n); const b = r.getBoundingClientRect();
    if (!b.width || (!whole && (b.bottom < 0 || b.top > H || b.right < 0 || b.left > W))) continue;
    const y = Math.round(b.top); if (last && Math.abs(last.y - y) < 6) last.t += ' ' + t; else { last = { y, t }; out.push(last); } }
  return out.map((o) => o.t).join('\\n'); })`;

// DOM fallback. Runs in the page with {desc, editable, scroll, text}; returns the best few matches with their rects.
// `text`: a piece of text is wanted, not a control (browser_check_secret), so elements with text of their own count
// too, and a label ("Your secure access message:") stands for the element after it.
const JS_FIND = `((o) => {
  const STOP = new Set('the a an on in into at of to for with and or click press tap hit select choose type enter fill element item that this its which labelled labeled called named says saying reads read text please then thing one there here page website site'.split(' '));
  const KIND = { button: 'button', btn: 'button', link: 'link', hyperlink: 'link', box: 'input', field: 'input', input: 'input', textbox: 'input', bar: 'input', textarea: 'input',
    checkbox: 'checkbox', tab: 'tab', menu: 'menu', dropdown: 'select', select: 'select', image: 'img', picture: 'img', logo: 'img', icon: 'icon', toggle: 'button', switch: 'button' };
  const POS = new Set(['top', 'bottom', 'left', 'right', 'middle', 'center', 'centre', 'upper', 'lower', 'first', 'second', 'third', 'last', 'corner']);
  const COLOR = new Set('blue red green white black gray grey yellow orange purple pink dark light big small large main primary secondary huge tiny bold'.split(' '));
  const norm = (s) => String(s || '').toLowerCase().replace(/[\\u2018\\u2019\\u201c\\u201d]/g, "'").replace(/\\s+/g, ' ').trim();
  const desc = norm(o.desc);
  const quoted = (desc.match(/["'](.+?)["']/) || [])[1] || null;
  const words = desc.replace(/["']/g, ' ').split(/[^\\p{L}\\p{N}@#.+-]+/u).filter(Boolean);
  const kinds = new Set(words.map((w) => KIND[w]).filter(Boolean));
  if (o.editable) kinds.add('input');
  const pos = words.filter((w) => POS.has(w));
  const content = words.filter((w) => !STOP.has(w) && !KIND[w] && !POS.has(w) && !COLOR.has(w));
  const SEL = 'a[href],button,input:not([type=hidden]),textarea,select,summary,label,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=switch],[role=option],[role=textbox],[role=searchbox],[role=combobox],[onclick],[tabindex]:not([tabindex="-1"]),[contenteditable=""],[contenteditable=true],img[alt],svg[aria-label],.xterm';
  const H = innerHeight, W = innerWidth;
  const kindOf = (e) => {
    const r = (e.getAttribute('role') || '').toLowerCase(), t = e.tagName;
    if (t === 'INPUT') return /^(button|submit|reset|image)$/.test(e.type) ? 'button' : /^(checkbox|radio)$/.test(e.type) ? 'checkbox' : 'input';
    if (t === 'TEXTAREA' || e.isContentEditable || /^(textbox|searchbox|combobox)$/.test(r) || e.classList?.contains('xterm')) return 'input';
    if (t === 'SELECT') return 'select';
    if (t === 'BUTTON' || t === 'SUMMARY' || r === 'button' || r === 'switch') return 'button';
    if (t === 'A' || r === 'link') return 'link';
    if (r === 'tab') return 'tab';
    if (r === 'menuitem' || r === 'option') return 'menu';
    if (r === 'checkbox' || r === 'radio') return 'checkbox';
    if (t === 'IMG' || t === 'svg') return 'img';
    return 'other';
  };
  const labelOf = (e) => {
    const parts = [];
    const lb = e.getAttribute('aria-labelledby');
    if (lb) parts.push(lb.split(/\\s+/).map((id) => document.getElementById(id)?.innerText || '').join(' '));
    if (e.labels) for (const l of e.labels) parts.push(l.innerText);
    return parts.join(' ');
  };
  // In the viewport AND not clipped away by a scroll container around it (a drawer's list scrolled past it).
  // part: what is left of it, [left, top, right, bottom], or null.
  const part = (e, r) => {
    if (!(r.bottom > 0 && r.top < H && r.right > 0 && r.left < W)) return null;
    let [x1, y1, x2, y2] = [Math.max(0, r.left), Math.max(0, r.top), Math.min(W, r.right), Math.min(H, r.bottom)];
    for (let x = e.parentElement; x && x !== document.body && x !== document.documentElement; x = x.parentElement) {
      const cs = getComputedStyle(x);
      if (cs.overflowY === 'visible' && cs.overflowX === 'visible') continue;
      const c = x.getBoundingClientRect();
      if (r.bottom <= c.top + 1 || r.top >= c.bottom - 1 || r.right <= c.left + 1 || r.left >= c.right - 1) return null;
      [x1, y1, x2, y2] = [Math.max(x1, c.left), Math.max(y1, c.top), Math.min(x2, c.right), Math.min(y2, c.bottom)];
      if (cs.position === 'fixed') break;
    }
    return [x1, y1, x2, y2];
  };
  const shown = (e, r) => !!part(e, r);
  // Where to click it: its centre. Cut off by the edge of the screen or of its list, the centre can lie in the part that
  // does not show, where a click hits nothing or something else (BROWSERCLICK1): then the middle of what shows, and cut.
  const aim = (e, r) => {
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const hit = x >= 0 && y >= 0 && x < W && y < H ? document.elementFromPoint(x, y) : null;
    const p = hit && (hit === e || e.contains(hit)) ? null : part(e, r);
    if (!p || (x >= p[0] && x < p[2] && y >= p[1] && y < p[3])) return { x, y, cut: false }; // (covered by a pop-up: coverCheck)
    return { x: (p[0] + p[2]) / 2, y: (p[1] + p[3]) / 2, cut: true };
  };
  const out = [];
  const seen = new Set();
  const TEXT_SEL = ',p,span,div,b,strong,em,i,td,th,li,dd,dt,h1,h2,h3,h4,h5,h6,code,pre,font,blockquote,figcaption,output';
  const ownText = (e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
  const follower = (e) => {
    for (let x = e; x && x !== document.body; x = x.parentElement) {
      for (let n = x.nextElementSibling; n; n = n.nextElementSibling) if (norm(n.innerText)) return n;
    }
    return null;
  };
  const deadline = performance.now() + 800;
  let scanned = 0;
  for (let e of document.querySelectorAll(o.text ? SEL + TEXT_SEL : SEL)) {
    if (++scanned > 12000 || ((scanned & 127) === 0 && performance.now() > deadline)) break;
    if (o.text && !e.matches(SEL) && !ownText(e)) continue;
    const kind = kindOf(e);
    if (o.editable && kind !== 'input') continue;
    const rects = e.getClientRects();
    if (!rects.length) continue;
    const r = e.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    const cs = getComputedStyle(e);
    if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity === 0) continue;
    // A password, or a field the vault filled (data-kriya-vault), never shows its value in a result.
    // A field's VALUE is not its name: "the button named 'gpu-box'" must not be the search box holding "gpu-box"
    // (only button-like inputs are named by their value). A password, or a field the vault filled
    // (data-kriya-vault), never shows its value in a result.
    const secretField = e.type === 'password' || !!e.closest?.('[data-kriya-vault]');
    const buttonish = e.tagName === 'INPUT' && /^(button|submit|reset)$/.test(e.type);
    const text = norm(e.innerText || (buttonish ? e.value : '') || '').slice(0, 200);
    const val = !buttonish && !secretField && e.tagName !== 'SELECT' ? norm(e.value || '') : '';
    const xtermLabel = e.classList?.contains('xterm') ? [e.querySelector?.('.xterm-helper-textarea')?.getAttribute('aria-label'), 'terminal'].filter(Boolean).join(' ') : '';
    const attrs = norm([e.getAttribute('aria-label'), xtermLabel, e.placeholder, e.title, e.alt, e.querySelector?.('img[alt]')?.alt, e.querySelector?.('[aria-label]')?.getAttribute('aria-label'), labelOf(e), e.name, e.id, e.type === 'search' ? 'search' : '', e.getAttribute('href')?.slice(0, 80)].filter(Boolean).join(' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' '));
    const hay = (text + ' ' + attrs).trim();
    const label = text || norm(e.getAttribute('aria-label') || xtermLabel || e.placeholder || e.title || e.alt || e.name || '');
    let s = 0;
    if (quoted) {
      if (label === quoted || text === quoted) s += 100;
      else if (hay.includes(quoted)) s += 60;
      else if (label.length >= 3 && quoted.includes(label)) s += 25;
      else if (val && val.includes(quoted)) s += 10; // "the field with 'x' in it": weak
    }
    if (content.length) {
      const toks = new Set(hay.split(/[^\\p{L}\\p{N}@#.+-]+/u));
      let m = 0;
      for (const w of content) if (toks.has(w) || [...toks].some((t) => t.length > 3 && (t.startsWith(w) || w.startsWith(t)))) m++;
      s += 50 * m / content.length;
      if (label === content.join(' ')) s += 30;
      if (!m && !quoted) continue;
    } else if (!quoted && !kinds.size) continue;
    if (quoted && s === 0) continue;
    if (kinds.has(kind) || (kinds.has('icon') && /^(button|link|img)$/.test(kind))) s += 25;
    else if (kinds.size && !(kinds.has('input') && kind === 'select')) s -= 20;
    const inView = shown(e, r);
    s += inView ? 10 : -5;
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    for (const p of pos) {
      if (p === 'top' || p === 'upper') s += 8 * (1 - Math.min(1, Math.max(0, cy / H)));
      if (p === 'bottom' || p === 'lower') s += 8 * Math.min(1, Math.max(0, cy / H));
      if (p === 'left') s += 8 * (1 - Math.min(1, Math.max(0, cx / W)));
      if (p === 'right') s += 8 * Math.min(1, Math.max(0, cx / W));
    }
    s -= Math.min(5, text.length / 200); // prefer the specific element over a big container
    if (o.text && /:$/.test(text)) e = follower(e) || e; // matched by its label: the text after it
    const key = Math.round(e.getBoundingClientRect().left) + ',' + Math.round(e.getBoundingClientRect().top) + ',' + Math.round(e.getBoundingClientRect().width);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ e, s, kind, label: label.slice(0, 60) });
  }
  out.sort((a, b) => b.s - a.s);
  if (pos.includes('last')) { const top = out.filter((c) => c.s >= (out[0]?.s ?? 0) - 1); if (top.length) out.unshift(top[top.length - 1]); }
  const best = out.slice(0, 3);
  if (o.scroll && best[0]) {
    const r = best[0].e.getBoundingClientRect();
    if (!shown(best[0].e, r) || aim(best[0].e, r).cut) best[0].e.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  }
  return best.map(({ e, s, kind, label }) => {
    const r = e.getBoundingClientRect();
    const tag = e.tagName.toLowerCase() + (e.tagName === 'INPUT' ? '[' + e.type + ']' : '');
    const { x, y } = aim(e, r);
    return { x, y, box: [r.left, r.top, r.right, r.bottom], score: Math.round(s), kind, under: tag + (label ? ' "' + label + '"' : ''),
      inView: shown(e, r) };
  });
})`;

export async function locateDom(tab, desc, { editable = false, scroll = false, text = false } = {}) {
  return (await tab.js(JS_FIND, { desc, editable, scroll, text })) ?? [];
}

/** LocateAnything among the vision services (by its name, or the id "la"/"locate"/"locateanything"), or null. */
export function locateAnything(env = process.env) {
  const list = visionServices(env);
  return list.find((s) => /locate\s*anything/i.test(s.name) || /locate\s*anything/i.test(s.label)) ?? list.find((s) => /^(la|locate|locateanything)$/.test(s.id)) ?? null;
}

/** The two groundings the AGENT may pick (per call: browser_act/browser_find `grounding`; for its session:
 *  browser_grounding): "dom" and "locateanything". Anything else (Holo, "+ zoom", …) is the user's choice.
 *  Returns the choice id to store ("dom", or LocateAnything's service id), or throws a one-line refusal. */
export function agentChoice(want, env = process.env) {
  const w = String(want ?? '').trim().toLowerCase();
  if (w === 'dom') return 'dom';
  const la = locateAnything(env);
  if (/^locate\s*anything$|^la$/.test(w) || (la && w === la.id)) {
    if (!la) throw new Error('no LocateAnything service is configured (Settings → Services): use "dom"');
    return la.id;
  }
  throw new Error(`you may only choose "dom" or "locateanything"; other models (e.g. Holo + zoom) are the user's choice, in the live view's dropdown or Settings`);
}

/** What `tab` grounds with for this call: the per-call override (tab.groundingOverride, "dom"/"locateanything"),
 *  else the session's saved choice. {name, svc, zoom}. */
export function groundingFor(tab, env = process.env) {
  const o = tab?.groundingOverride;
  if (o === 'dom') return { id: 'dom', name: 'DOM only', svc: null, zoom: false };
  if (o === 'locateanything') {
    const la = locateAnything(env);
    if (!la) throw new Error('no LocateAnything service is configured (Settings → Services): use grounding "dom"');
    return { id: la.id, name: la.name, svc: la, zoom: false };
  }
  return resolve(tab?.session ?? 'main', env);
}

/** A vision call with an explicit grounding (groundingFor): [{x, y, box}] or null. `shot.origin`/`shot.zoom` (a crop)
 *  map the answer back to viewport px. */
export async function visionWith(g, shot, text, task = 'gui') {
  if (!g.svc || !(await healthy(g.svc))) return null;
  const b = randomUUID().replace(/-/g, '');
  const fields = { task, text, max_new_tokens: '600', temperature: '0', ...(g.zoom ? { zoom: 'true' } : {}) };
  const head = Object.entries(fields).map(([k, v]) => `--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`).join('');
  const body = Buffer.concat([Buffer.from(`${head}--${b}\r\nContent-Disposition: form-data; name="image"; filename="screen.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`), shot.data, Buffer.from(`\r\n--${b}--\r\n`)]);
  const [ox, oy] = shot.origin ?? [0, 0], z = shot.zoom ?? 1;
  const map = (x, y) => [ox + x / z, oy + y / z];
  try {
    const res = await fetch(`${g.svc.url}/v1/locate`, { method: 'POST', body, headers: { ...g.svc.headers, 'content-type': `multipart/form-data; boundary=${b}` }, signal: AbortSignal.timeout(g.svc.timeoutMs * (g.zoom ? 2 : 1)) });
    if (!res.ok) return null;
    return ((await res.json()).items ?? []).flatMap((it) => {
      if (it.type === 'box') { const [x1, y1] = map(it.box[0], it.box[1]), [x2, y2] = map(it.box[2], it.box[3]); return [{ x: (x1 + x2) / 2, y: (y1 + y2) / 2, box: [x1, y1, x2, y2] }]; }
      if (it.type === 'point') { const [x, y] = map(it.point[0], it.point[1]); return [{ x, y, box: null }]; }
      return [];
    });
  } catch {
    health.delete(g.svc.url);
    return null;
  }
}

/** Is a found target a large container (a whole main/panel) rather than a control? {container, why} */
export async function containerAt(tab, f) {
  return (await tab.js(JS_CONTAINER, { x: f.x, y: f.y, box: f.box ?? null }).catch(() => null)) ?? { container: false };
}

/** "[12]" from the session's last element list (browser_read({elements: true})): that exact element, or a refusal. */
export async function resolveIndex(tab, n) {
  const list = tab.elementList;
  if (!list) throw new Error(`no element list yet for [${n}]: browser_read({elements: true}) first`);
  const row = list.rows[n - 1];
  if (!row) throw new Error(`there is no [${n}] in the last element list (it had ${list.rows.length}): browser_read({elements: true}) again`);
  const r = row.frame ? await resolveFrameRow(tab, row) : await tab.js(JS_RESOLVE_SCROLLS, { n, gen: list.gen, role: row.role, name: row.name });
  if (!r || r.stale) throw new Error(`not done: ${r?.stale ?? 'the page changed'}; browser_read({elements: true}) again (nothing else was clicked)`);
  return { ...r, via: 'index', inView: true, exact: true };
}

/**
 * Find one element for an action:
 * 0. "[12]": the element of the last element list (exact, or refused when the page changed);
 * 1. DOM first: an element whose accessible name is exactly the quoted name (or the whole description), or the
 *    element a row-scoped description means ("the ⋯ in the gpu-box row");
 * 2. vision (the per-call override or the session's choice): a container-sized answer for a named control is set
 *    aside; a row the DOM found but could not resolve inside is cropped to and grounded again;
 * 3. the DOM's fuzzy text match.
 * Returns {x, y, box, under, via, inView, exact?, note?} or null.
 */
export async function locate(tab, desc, { editable = false, scroll = true, text = false } = {}) {
  const idx = indexOf(desc);
  if (idx != null) return resolveIndex(tab, idx);
  const t = parseTarget(desc);
  let note = '';
  let rowBox = null;
  if (!text && (t.quoted || t.bare || t.row)) {
    const m = await tab.js(JS_MATCH, { ...t, editable, exactOnly: true }).catch(() => null);
    if (m && m.x != null && (!editable || (await tab.js(JS_EDITABLE_AT, [m.x, m.y])))) return { ...m, via: 'dom' };
    if (m?.rowBox) rowBox = m.rowBox;
  }
  const g = groundingFor(tab);
  if (g.svc && (await healthy(g.svc))) {
    const via = g.name; // "Holo + zoom": the result line and the marker say which model found it
    let found = null;
    if (t.row) {
      // ground the row first (the DOM's, else the model's), then the control inside a crop of it
      if (!rowBox) {
        const r = (await visionWith(g, await tab.screenshot('jpeg', 80), `the row containing "${t.row}"`))?.[0];
        if (r?.box) rowBox = [0, r.box[1], VIEWPORT.width, r.box[3]];
      }
      if (rowBox) {
        const pad = 6, h = rowBox[3] - rowBox[1] + 2 * pad;
        const shot = await tab.screenshot('jpeg', 85, { region: [rowBox[0] - pad, rowBox[1] - pad, rowBox[2] + pad, rowBox[3] + pad], zoom: h < 120 ? 2 : 1 }).catch(() => null);
        if (shot) found = (await visionWith(g, shot, t.inner))?.filter((f) => f.y >= rowBox[1] - pad && f.y <= rowBox[3] + pad);
      }
    } else found = await visionWith(g, await tab.screenshot('jpeg', 80), desc);
    for (const f of (found ?? []).slice(0, 3)) {
      if (editable && !(await tab.js(JS_EDITABLE_AT, [f.x, f.y]))) continue;
      if (namesControl(desc)) {
        const c = await containerAt(tab, f);
        if (c.container) { note = `${via} pointed at a large container (${c.why})`; continue; }
      }
      return { ...f, under: await tab.js(JS_AT, [f.x, f.y]), via, inView: true };
    }
  }
  let dom = await locateDom(tab, desc, { editable, scroll, text });
  if (!dom.length && editable) dom = await locateDom(tab, desc, { editable: false, scroll });
  const d = dom[0];
  tab.locateNote = note; // why nothing was found, for the caller's error line
  return d ? { ...d, via: 'dom' } : null;
}
