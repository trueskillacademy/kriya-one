// Kriya One's header extras, on the chat page (web/app.js) and the settings page (web/one.js):
// - the full-screen button (the Fullscreen API; F11 toggles the same; Esc leaves it), and "Open full screen" (per
//   device, OFF by default; only Settings → Devices → This device turns it on): browsers go full screen only on a
//   user's action, so the first click, tap or key in the app (a clicker press is a key) does it, and that press still
//   does its own job too;
// - the installed app's title bar (Window Controls Overlay, "Hide title bar": the chevron in Chrome/Edge's title bar,
//   which a page can't press itself): the header takes the title bar's place, clear of the window's buttons, kept up
//   to date on geometrychange; and a one-time, dismissible tip in the installed app while the title bar is shown;
// - the engine chip: the engine's logo and a short model name ("Hydrogen · low"; the full "Antigravity ·
//   gemini-4-hydrogen-low" slides out on hover, focus or a tap); a menu of the Engine card's models; picking one is the
//   Engine card's own change (POST /api/one/engine), and Kriya One restarts onto it;
// - the quota chip: Antigravity's tightest remaining limit (its /usage) with a small bar and the reset time, every
//   5 minutes and on a click; a dim "Quota –" with the reason as its tooltip when there is none.
// Everything comes from GET /api/one/header (server/one.ts headerView).
// - NAT-UPG3: in the Kriya One app (window.kriyaDesktop.update, the local panel only), a gentle "Update" chip while a
//   newer Kriya One is available (or one is being installed); a click opens Settings → System, where the Update is.
import { icon } from '/ui/icons.js';
import { keyCaptured } from '/ui/keycapture.js';
import { confirm } from '/ui/kit/kit.js';
import { modelRows, phoneModel, refreshModels } from '/ui/modelmenu.js';

// ---------------------------------------------------------------- full screen

// A new key: 0.4.0+pwafix's header button saved '1' on entering full screen; only Settings turns this on now.
const OPEN_FS = 'kriya-one.open-fullscreen-v2';
/** "Open full screen" on this device: off unless turned on in Settings → Devices → This device. */
export function openFullscreen() {
  try {
    return localStorage.getItem(OPEN_FS) === '1';
  } catch {
    return false;
  }
}
export function setOpenFullscreen(on) {
  try {
    localStorage.setItem(OPEN_FS, on ? '1' : '0');
  } catch {}
}

const root = () => document.documentElement;
/** Full screen now: the Fullscreen API, or the browser's own (F11 in Chrome) or the app's display mode. */
export const isFullscreen = () => !!document.fullscreenElement || matchMedia('(display-mode: fullscreen)').matches;
const canFullscreen = () => !!root().requestFullscreen && document.fullscreenEnabled !== false;

export async function toggleFullscreen() {
  if (document.fullscreenElement) return document.exitFullscreen().catch(() => {});
  return root().requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
}

const buttons = new Set();
function syncButtons() {
  const on = isFullscreen();
  for (const b of buttons) {
    b.replaceChildren(icon(on ? 'minimize' : 'maximize'));
    b.title = on ? (document.fullscreenElement ? 'Leave full screen (Esc or F11)' : 'Full screen (the browser’s: F11 leaves it)') : 'Full screen (F11)';
    b.setAttribute('aria-label', on ? 'Leave full screen' : 'Full screen');
    b.setAttribute('aria-pressed', String(on));
  }
}

let wired = false;
function wire() {
  if (wired) return;
  wired = true;
  watchTitlebar();
  document.addEventListener('fullscreenchange', syncButtons);
  matchMedia('(display-mode: fullscreen)').addEventListener?.('change', syncButtons);
  // F11 is the same switch as the button (the API's full screen, which Esc leaves too), not the browser's own one.
  addEventListener('keydown', (e) => {
    if (keyCaptured(e.target)) return;
    if (e.key !== 'F11' || e.ctrlKey || e.altKey || e.metaKey || !canFullscreen() || (!document.fullscreenElement && matchMedia('(display-mode: fullscreen)').matches)) return;
    e.preventDefault();
    toggleFullscreen();
  }, true);
}

/** The header's full-screen button (`cls`: the page's button classes). Hidden where the API isn't (iPhone Safari). */
export function fullscreenButton(cls = '') {
  wire();
  const b = document.createElement('button');
  b.type = 'button';
  b.id = 'btn-fullscreen';
  b.className = cls;
  b.hidden = !canFullscreen();
  // Full screen now, or not; "Open full screen" (how the app starts) is only Settings' to change.
  b.addEventListener('click', () => toggleFullscreen());
  buttons.add(b);
  syncButtons();
  return b;
}

/**
 * "Open full screen": the first trusted click, tap or key goes full screen (a clicker press is a key). Listened to on
 * the capture phase without stopping it, so the press still does what it does. Esc and F11 don't count.
 */
export function armOpenFullscreen() {
  wire();
  if (!openFullscreen() || !canFullscreen() || isFullscreen() || window.top !== window) return;
  const kinds = ['keydown', 'click', 'pointerup'];
  const go = (e) => {
    if (!e.isTrusted || (e.type === 'keydown' && (e.key === 'Escape' || e.key === 'F11'))) return;
    for (const k of kinds) removeEventListener(k, go, true);
    if (openFullscreen() && !isFullscreen()) root().requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
  };
  for (const k of kinds) addEventListener(k, go, true);
}

// ---------------------------------------------------------------- the title bar (Window Controls Overlay)

const WCO_TIP = 'kriya-one.wco-tip';
const wco = () => navigator.windowControlsOverlay;
/** Installed, in its own window with the title bar shown, where Chrome/Edge could hide it (WCO available, not on). */
/** Obsolete browser-PWA titlebar hide tip removed (NAT-UI2): always returns false. */
export const titlebarTipWanted = () => false;

/**
 * The header as the title bar: html[data-wco="on"] and the title bar area's place (--tb-x, --tb-w, --tb-h, from
 * getTitlebarAreaRect) on every geometrychange, so web/onechrome.css keeps the header clear of the window's buttons
 * (left on macOS, right on Windows and Linux) even where the env(titlebar-area-*) values lag. And the tip, once.
 */
export function watchTitlebar() {
  const o = wco();
  if (!o) return;
  const sync = () => {
    const on = !!o.visible;
    root().dataset.wco = on ? 'on' : 'off';
    const r = on && o.getTitlebarAreaRect ? o.getTitlebarAreaRect() : null;
    for (const [k, v] of [['--tb-x', r?.x], ['--tb-w', r?.width], ['--tb-h', r?.height]]) {
      if (r && Number.isFinite(v)) root().style.setProperty(k, `${v}px`);
      else root().style.removeProperty(k);
    }
    if (on) dropTip(true);
  };
  o.addEventListener?.('geometrychange', sync);
  addEventListener('resize', sync);
  sync();
}

function dropTip() {}

// ---------------------------------------------------------------- engine and quota

const pct = (x) => `${Math.floor(x * 100)}%`;
// "18:00" today, "Sat 17:02" within the week, "12 Dec 17:02" later.
const hhmm = (iso) => {
  const d = new Date(iso);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const days = (d - Date.now()) / 86_400_000;
  if (d.toDateString() === new Date().toDateString()) return time;
  if (days < 6.5) return `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time}`;
};

/** The tightest bucket of Antigravity's usage (its lowest remaining fraction), with its group's name. */
export function tightest(usage) {
  let best = null;
  for (const g of usage?.groups ?? []) for (const b of g.buckets ?? []) if (typeof b.remaining === 'number' && (!best || b.remaining < best.remaining)) best = { ...b, group: g.name };
  return best;
}

/** The quota chip's words: "Quota 72% · resets 18:00", and every bucket for the tooltip. */
export function quotaText(v) {
  const t = tightest(v?.usage);
  if (!t) return null;
  const lines = (v.usage.groups ?? []).flatMap((g) => (g.buckets ?? []).map((b) => `${g.name}: ${b.name} ${b.remaining === null ? '?' : pct(b.remaining)}${b.resetsAt ? `, resets ${hhmm(b.resetsAt)}` : ''}`));
  return {
    label: `Quota ${pct(t.remaining)}${t.resetsAt ? ` · resets ${hhmm(t.resetsAt)}` : ''}`,
    pct: `Quota ${pct(t.remaining)}`,
    reset: t.resetsAt ? ` · resets ${hhmm(t.resetsAt)}` : '',
    remaining: t.remaining,
    title: [`Antigravity’s tightest limit: ${t.group}, ${t.name}`, ...lines, v.usageAt ? `As of ${hhmm(new Date(v.usageAt).toISOString())} (click to ask again)` : ''].filter(Boolean).join('\n'),
  };
}

/** "Antigravity · gemini-3.8-pro" (the model, else the engine's default). */
export const engineText = (e) => `${e.label} · ${e.model || 'default'}`;

const EFFORT_RE = /^(low|medium|high|xhigh|max)$/i;
const cap = (w) => (/^(gpt|oss|ai)$/i.test(w) ? w.toUpperCase() : /^\d+[bm]$/i.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1));
/**
 * The chip's short model name and effort (0.4.4 U5): "Hydrogen · low" for gemini-4-hydrogen-low (Antigravity's ids
 * carry their effort), "Flash 3.8 · high", "Opus 5.5 · medium", "GPT-OSS 120B · medium", "GPT-5.5 · high"; a display
 * name ("Gemini 4 Hydrogen (High)") reads the same. No model: "default".
 */
export function shortModel(e) {
  let m = String(e?.model ?? '').trim();
  let effort = String(e?.effort ?? '').toLowerCase() || null;
  if (!m) return { name: e?.modelLabel || 'default', effort };
  // Antigravity's orchestrators (`agy models`): gemini-pro-orchestrator-neon "Orchestrator (Neon)",
  // gemini-pro-orchestrator "Orchestrator (Carbon)", gemini-pro-orchestrator-argon "Orchestrator (Argon)".
  const orch = /^gemini-pro-orchestrator(?:-([a-z]+))?$/i.exec(m) ?? /^Orchestrator \(([A-Za-z]+)\)$/.exec(m);
  if (orch) return { name: `Orchestrator ${cap(orch[1] ?? 'carbon')}`, effort };
  const paren = /\s*\(([^)]+)\)$/.exec(m);
  if (paren) {
    m = m.slice(0, paren.index);
    if (EFFORT_RE.test(paren[1].replace('-', ''))) effort = paren[1].replace('-', '').toLowerCase();
  }
  if (e?.id === 'local') return { name: m.split('/').pop().slice(0, 28), effort };
  let words = m.split(/[\s_-]+/).filter(Boolean);
  if (words.length > 1 && EFFORT_RE.test(words.at(-1))) effort = words.pop().toLowerCase();
  // gemini-4-hydrogen → Hydrogen; gemini-3.8-flash → Flash 3.8; claude-opus-5-5 → Opus 5.5.
  if (/^(gemini|claude)$/i.test(words[0] ?? '') && words.length > 1) words = words.slice(1);
  const ver = [];
  while (words.length > 1 && /^\d+(\.\d+)?$/.test(words[0])) ver.push(words.shift());
  while (words.length > 1 && /^\d+(\.\d+)?$/.test(words.at(-1)) && !/^gpt$/i.test(words[0])) ver.unshift(words.pop());
  let name;
  if (/^gpt$/i.test(words[0] ?? '') && words.length > 1 && /^\d/.test(words[1])) name = `GPT-${words.slice(1).join('-')}`;
  else if (/^gpt$/i.test(words[0] ?? '')) name = words.map(cap).join('-').replace(/-(\d+[BM])$/, ' $1');
  else {
    name = words.map(cap).join(' ');
    // A named model (Hydrogen, Neon …) needs no version; a family name (Flash, Opus, Sonnet) does.
    if (ver.length && !/^(hydrogen|neon|carbon|argon|helium|oxygen)$/i.test(words[0] ?? '')) name += ` ${ver.join('.')}`;
  }
  return { name: name.slice(0, 28) || m.slice(0, 28), effort };
}

const SVG = 'http://www.w3.org/2000/svg';
let logoN = 0; // each Gemini mark its own gradient id
/** The engine's mark: Gemini's four-point star for Antigravity, Claude's burst, OpenAI's knot for Codex, a server for a local model. */
export function engineLogo(id) {
  if (id === 'local') {
    const i = icon('server');
    i.classList.add('engine-logo');
    return i;
  }
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', `engine-logo engine-logo-${id}`);
  svg.setAttribute('aria-hidden', 'true');
  const g = `kg-gem-${++logoN}`;
  svg.innerHTML =
    id === 'agy'
      ? `<defs><linearGradient id="${g}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4f8df7"/><stop offset=".55" stop-color="#9b72f2"/><stop offset="1" stop-color="#d96570"/></linearGradient></defs><path fill="url(#${g})" d="M12 1.5c.5 5.6 4.9 10 10.5 10.5-5.6.5-10 4.9-10.5 10.5C11.5 16.9 7.1 12.5 1.5 12 7.1 11.5 11.5 7.1 12 1.5Z"/>`
      : id === 'claude'
        ? `<g fill="#d97757">${[0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330].map((a, i) => `<rect x="11" y="${i % 2 ? 3.5 : 2}" width="2" height="${i % 2 ? 8.5 : 10}" rx="1" transform="rotate(${a} 12 12)"/>`).join('')}</g>`
        : `<g fill="none" stroke="currentColor" stroke-width="1.7">${[0, 60, 120].map((a) => `<rect x="8.2" y="3" width="7.6" height="18" rx="3.8" transform="rotate(${a} 12 12)"/>`).join('')}</g>`;
  return svg;
}

/**
 * The two chips for a header. `call(path, init)` is the page's own fetch with its panel token; `cls`: the page's chip
 * classes. Optional `chatModel` ({ master, choices, api, toast }) enables the unified Claude model/effort/chat/phone
 * dropdown directly inside `#one-engine` on the chat page (NAT-UI3), eliminating any duplicate model chip.
 * For Kriya's window in the OS view (web/universe/kriya/tools.js): `onSettings`: the link to the engine settings calls it
 * instead of leaving the page; `touchPeek: false`: a first tap opens the menu; `chatModel.effortNow`: a press on an effort
 * changes it at once, the model and the chat stay.
 * Returns the elements; they keep themselves up to date.
 */
export function headerChips({ call, cls = 'chip', chatModel = null, onSettings = null, touchPeek = true }) {
  const $engine = document.createElement('button');
  $engine.type = 'button';
  $engine.className = `${cls} one-engine`;
  $engine.id = 'one-engine';
  $engine.setAttribute('aria-haspopup', 'menu');
  $engine.setAttribute('aria-expanded', 'false');
  $engine.hidden = true;
  const $quota = document.createElement('button');
  $quota.type = 'button';
  $quota.className = `${cls} one-quota`;
  $quota.id = 'one-quota';
  $quota.hidden = true;
  let v = null;
  let menu = null;

  const EFFORTS = ['low', 'medium', 'high'];
  const CHAT_MODES = [
    ['compact', 'Compact', 'memory saved, summary kept (default)'],
    ['keep', 'Keep the chat', 'the conversation as it is'],
    ['clear', 'Fresh chat', 'memory saved, chat cleared'],
  ];
  const WAITS = { approval: 'an approval', review: 'the review', awaited: 'a result you wait for' };
  const usd = (n) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;
  const priceLine = (p) => (p && typeof p.input === 'number' ? `${usd(p.input)} / ${usd(p.output)} per MTok` : '');

  const get = async (path) => {
    const r = await call(path, { credentials: 'same-origin', cache: 'no-store' });
    if (!r.ok) throw new Error(`${path}: ${r.status}`);
    return r.json();
  };
  const liveMaster = () => (typeof chatModel?.master === 'function' ? chatModel.master() : null);
  const effectiveEngine = () => {
    if (!v) return null;
    const m = liveMaster();
    if (v.engine.id === 'claude' && m && (!m.harness || m.harness === 'claude') && (m.modelId || m.model)) {
      return {
        ...v.engine,
        // Still an alias (the list came after this view, or an older Claude Code didn't say its id): the name with the version.
        model: /\d/.test(m.modelId ?? '') ? m.modelId : v.engine.modelLabel?.startsWith(`${m.model} `) ? v.engine.modelLabel : m.model || m.modelId,
        effort: m.effort || v.engine.effort,
      };
    }
    return v.engine;
  };
  const useUnifiedClaudeMenu = () => {
    if (!v || !chatModel || v.engine.id !== 'claude') return false;
    const m = liveMaster();
    const choices = typeof chatModel.choices === 'function' ? chatModel.choices() : [];
    return !!m && (!m.harness || m.harness === 'claude') && Array.isArray(choices) && choices.length > 0;
  };
  const draw = () => {
    if (!v) return;
    const eng = effectiveEngine();
    const m = liveMaster();
    const pendingSwitch = v.engine.id === 'claude' && !!m?.switchPending;
    $engine.hidden = false;
    $engine.dataset.engine = eng.id;
    $engine.classList.toggle('pending', pendingSwitch);
    // The engine's logo and a short name ("Hydrogen · low"); the full "Antigravity · gemini-4-hydrogen-low" slides out
    // on hover or focus, and on a first tap on a touch screen (web/onechrome.css).
    const sm = shortModel(eng);
    const short = `${sm.name}${sm.effort ? ` · ${sm.effort}` : ''}`;
    const $short = Object.assign(document.createElement('b'), { className: 'eng-short', textContent: short });
    if (pendingSwitch) $short.style.color = 'var(--ts-amber)';
    $engine.replaceChildren(engineLogo(eng.id), $short);
    $engine.title = `${engineText(eng)}${eng.effort ? ` (effort ${eng.effort})` : ''}${pendingSwitch ? ` · switching to ${m.switchPending.label}` : v.restart ? ' · a change waits for a restart' : ''} · click to switch models`;
    $engine.setAttribute('aria-label', `Engine ${engineText(eng)}${eng.effort ? `, effort ${eng.effort}` : ''}. Switch models`);
    const q = quotaText(v);
    // Only Antigravity has a quota here (Claude's limits are in the chat bar): no chip for another engine.
    $quota.hidden = v.engine.id !== 'agy';
    $quota.classList.toggle('none', !q);
    $quota.classList.toggle('low', !!q && q.remaining < 0.2);
    if (q) {
      const bar = document.createElement('span');
      bar.className = 'qmini';
      bar.style.setProperty('--v', `${Math.round(q.remaining * 100)}%`);
      $quota.replaceChildren(Object.assign(document.createElement('span'), { className: 'qword', textContent: 'Quota' }), Object.assign(document.createElement('b'), { textContent: q.pct.replace(/^Quota /, '') }), Object.assign(document.createElement('span'), { className: 'qreset', textContent: q.reset }), bar);
      $quota.title = q.title;
      $quota.setAttribute('aria-label', q.label);
    } else {
      $quota.replaceChildren(Object.assign(document.createElement('b'), { textContent: 'Quota –' }));
      $quota.title = `No quota to show: ${v.usageWhy || 'usage not available from Antigravity'} (click to ask again)`;
      $quota.setAttribute('aria-label', $quota.title);
    }
  };
  // Allow master-status.js to keep the unified chip in sync on live Claude model switches / pending state.
  $engine.syncMaster = draw;
  const load = async (refresh = false) => {
    try {
      v = await get('/api/one/header');
      if (refresh && v.engine.id === 'agy') {
        const fresh = await get('/api/one/engine/agy/models?refresh=1');
        v = { ...v, models: fresh.models, usage: fresh.usage, usageWhy: fresh.usageWhy, usageAt: fresh.usageAt };
      }
      draw();
    } catch {
      // the server is away or restarting: the next round asks again
    }
  };

  /** Below the chip, or above it where there is no room below. */
  const put = (cap) => {
    const r = $engine.getBoundingClientRect();
    const low = innerHeight - r.bottom - 12;
    const up = low < 240 && r.top - 12 > low;
    if (up) menu.style.bottom = `${Math.round(innerHeight - r.top + 6)}px`;
    else menu.style.top = `${Math.round(r.bottom + 6)}px`;
    menu.style.left = `${Math.round(Math.max(8, Math.min(r.left, innerWidth - menu.offsetWidth - 8)))}px`;
    if (up) menu.style.maxHeight = `${r.top - 12}px`;
    else if (cap) menu.style.maxHeight = `${Math.max(240, low)}px`;
  };
  const toSettings = (a) => {
    if (onSettings) a.addEventListener('click', (e) => (e.preventDefault(), close(), onSettings()));
    return a;
  };
  const close = () => {
    menu?.remove();
    menu = null;
    $engine.setAttribute('aria-expanded', 'false');
    syncFull();
    removeEventListener('pointerdown', outside, true);
    removeEventListener('keydown', onKey, true);
  };
  // A confirm on top (the kit's dialog) keeps the menu: its note says what happens next.
  const asking = () => !!document.querySelector('dialog.k-dialog[open]');
  const outside = (e) => menu && !asking() && !menu.contains(e.target) && !$engine.contains(e.target) && close();
  const onKey = (e) => e.key === 'Escape' && !asking() && (e.stopPropagation(), close());
  const note = (text, kind = '') => {
    let n = menu?.querySelector('.one-menu-note');
    if (!n) return;
    n.textContent = text;
    n.className = `one-menu-note ${kind}`;
  };
  async function pick(m) {
    if (m.id === (v.engine.model || '') && !v.restart) return close();
    const name = m.id ? m.label : `${v.engine.label}’s default`;
    if (!(await confirm({ title: `Switch to ${name}?`, message: 'Kriya One restarts onto it (about half a minute); the conversation is kept.', ok: 'Switch' }))) return;
    note(`Switching to ${name}…`);
    try {
      const body = { id: v.engine.id, model: m.id, effort: v.chosen?.effort || v.engine.effort, ...(m.service || v.engine.service ? { service: m.service || v.engine.service } : {}) };
      const r = await call('/api/one/engine', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `failed (${r.status})`);
      if (!j.restart) return close(), load();
      if (!j.canRestart) return note(`Saved. Restart Kriya One to run on ${name}.`, 'ok'), load();
      await call('/api/one/restart', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' });
      note(`Kriya One restarts onto ${name}…`, 'ok');
      $engine.disabled = true;
      // Back: load the page again (a restart forgets the page's panel token).
      for (let i = 0; i < 120; i++) {
        await new Promise((ok) => setTimeout(ok, 1500));
        try {
          if (i > 1 && (await fetch('/healthz', { cache: 'no-store' })).ok) return location.reload();
        } catch {}
      }
      note('Kriya One did not come back: see Settings → System → Logs, or start it again from your computer.', 'err');
    } catch (err) {
      note(err.message, 'err');
    }
  }
  function openUnifiedClaude() {
    const m = liveMaster();
    let effort = EFFORTS.includes(m?.effort) ? m.effort : EFFORTS.includes(v.engine.effort) ? v.engine.effort : 'medium';
    let mode = 'compact';

    const el = (tag, attrs = {}, ...kids) => {
      const node = document.createElement(tag);
      for (const [k, val] of Object.entries(attrs)) {
        if (val === null || val === undefined || val === false) continue;
        if (k === 'class') node.className = val;
        else if (k.startsWith('on')) node.addEventListener(k.slice(2), val);
        else node.setAttribute(k, val === true ? '' : String(val));
      }
      for (const kid of kids.flat(Infinity)) if (kid !== null && kid !== undefined && kid !== false) node.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
      return node;
    };

    const go = async (body, label) => {
      close();
      try {
        const r = await chatModel.api('/api/master/model', body);
        if (r.already) return chatModel.toast(r.line, 2200);
        const wait = r.waitsFor ? ` after ${WAITS[r.waitsFor] ?? r.waitsFor}` : r.afterTurn ? ' after this turn' : '';
        chatModel.toast(`Switching to ${label}${wait}…`, 2600);
      } catch (e) {
        chatModel.toast(`Couldn't switch: ${e.message}`, 4000);
      }
    };

    const efforts = el(
      'div',
      { class: 'mm-seg', role: 'group', 'aria-label': 'Effort' },
      EFFORTS.map((x) =>
        el(
          'button',
          {
            type: 'button',
            class: 'mm-seg-b',
            'data-effort': x,
            'aria-pressed': String(x === effort),
            onclick: (e) => {
              e.stopPropagation();
              effort = x;
              sync();
              if (chatModel.effortNow && x !== m?.effort) void go({ model: m.modelId || m.model, effort: x, mode: 'keep' }, `${m.model} (${x})`);
            },
          },
          x,
        ),
      ),
    );

    const modes = CHAT_MODES.map(([val, label, sub]) =>
      el(
        'button',
        {
          type: 'button',
          role: 'menuitemradio',
          'aria-checked': String(val === mode),
          class: 'vo-opt mm-opt',
          'data-group': 'mode',
          'data-value': val,
          onclick: (e) => {
            e.stopPropagation();
            mode = val;
            sync();
          },
        },
        icon('check', 'tick'),
        el('span', { class: 'lp-label' }, label, el('small', {}, sub)),
      ),
    );

    const row = (c) => {
      const cur = c.id === m.modelId || c.alias === m.modelId;
      return el(
        'button',
        {
          type: 'button',
          role: 'menuitemradio',
          'aria-checked': String(cur),
          class: `vo-opt mm-model${cur ? ' current' : ''}`,
          'data-model': c.alias,
          onclick: () => go({ model: c.alias, effort, mode }, `${c.label} (${effort})`),
        },
        icon(cur ? 'check' : 'sparkles', 'mm-ic'),
        el(
          'span',
          { class: 'lp-label' },
          c.label,
          el('small', {}, [cur ? `now · effort ${m.effort ?? effort}` : c.note ?? c.id, priceLine(c.price)].filter(Boolean).join(' · ')),
        ),
      );
    };
    const models = el('div', { class: 'mm-models' });
    const phoneOn = el('span');
    const fill = () => {
      const l = modelRows(chatModel.choices(), m?.modelId);
      const wasOpen = !!models.querySelector('details[open]');
      models.replaceChildren(...l.main.map(row), ...(l.older.length ? [el('details', { class: 'mm-older', open: wasOpen }, el('summary', {}, `Older models (${l.older.length})`), l.older.map(row))] : []));
      phoneOn.textContent = phoneModel(chatModel.choices());
    };
    fill();

    function sync() {
      for (const b of efforts.children) b.setAttribute('aria-pressed', String(b.dataset.effort === effort));
      for (const b of modes) b.setAttribute('aria-checked', String(b.dataset.value === mode));
    }

    const phoneBtn = el(
      'button',
      {
        type: 'button',
        role: 'menuitem',
        class: 'vo-opt mm-phone',
        onclick: () => go({ preset: 'phone', mode }, `phone mode (${phoneModel(chatModel.choices())}, low)`),
      },
      icon('smartphone', 'mm-ic'),
      el('span', { class: 'lp-label' }, 'Phone mode', el('small', {}, phoneOn, ", low effort, and the phone's live view")),
    );

    const more = el(
      'a',
      { href: '/setup#settings/assistant/engines', class: 'one-menu-more', role: 'menuitem' },
      'Switch AI engine, sign-in & settings…',
    );
    toSettings(more);

    menu = el(
      'div',
      { class: 'one-menu lp-menu vo-menu model-menu', role: 'menu', 'aria-label': 'Engine and model' },
      el('div', { class: 'lp-h' }, `${v.engine.label} · now ${m.model ?? '—'}${m.effort ? ` (${m.effort})` : ''}`),
      m.switchPending
        ? el(
            'div',
            { class: 'mm-note' },
            `Switching to ${m.switchPending.label} (${m.switchPending.effort})${m.switchPending.waitsFor ? `, after ${WAITS[m.switchPending.waitsFor] ?? m.switchPending.waitsFor}` : m.status === 'working' ? ' after this turn' : ''}`,
          )
        : null,
      models,
      el('div', { class: 'lp-h' }, 'Effort'),
      efforts,
      el('div', { class: 'lp-h' }, 'The chat'),
      ...modes,
      el('hr'),
      phoneBtn,
      more,
    );
    document.body.append(menu);
    put(true);
    $engine.setAttribute('aria-expanded', 'true');
    syncFull();
    addEventListener('pointerdown', outside, true);
    addEventListener('keydown', onKey, true);
    refreshModels(chatModel, () => models.isConnected, models, fill);
  }

  async function open() {
    if (menu) return close();
    if (useUnifiedClaudeMenu()) return openUnifiedClaude();
    menu = document.createElement('div');
    menu.className = 'one-menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', 'Models');
    const head = document.createElement('div');
    head.className = 'one-menu-head';
    head.textContent = `${engineText(v.engine)}${v.engine.effort ? ` · effort ${v.engine.effort}` : ''}`;
    const list = document.createElement('div');
    list.className = 'one-menu-list';
    const fill = () => {
      list.replaceChildren(
        ...(v.models ?? []).filter((m) => v.engine.id !== 'local' || !v.engine.service || !m.service || m.service === v.engine.service).map((m) => {
          const b = document.createElement('button');
          b.type = 'button';
          b.setAttribute('role', 'menuitemradio');
          const on = (m.id || '') === (v.engine.model || '');
          b.setAttribute('aria-checked', String(on));
          b.dataset.model = m.id;
          b.replaceChildren(on ? icon('check') : Object.assign(document.createElement('span'), { className: 'icon' }), Object.assign(document.createElement('span'), { textContent: m.label }));
          b.addEventListener('click', () => pick(m));
          return b;
        }),
      );
    };
    fill();
    const more = document.createElement('a');
    more.href = '/setup#settings/assistant/engines';
    more.className = 'one-menu-more';
    more.textContent = 'Engine settings, effort, sign-in…';
    toSettings(more);
    const n = document.createElement('p');
    n.className = 'one-menu-note';
    menu.append(head, list, n, more);
    document.body.append(menu);
    put(false);
    $engine.setAttribute('aria-expanded', 'true');
    syncFull();
    addEventListener('pointerdown', outside, true);
    addEventListener('keydown', onKey, true);
    // Antigravity's list comes from agy: ask it again now (the chip's is up to a minute old).
    if (v.engine.id === 'agy') get('/api/one/engine/agy/models').then((m) => ((v.models = m.models), menu && fill()), () => {});
  }
  // The full name ("Antigravity · gemini-4-hydrogen-low") slides out over the chip on hover, keyboard focus, an open
  // menu or a first tap (.peek). It is its own element in <body>, at the chip's place, so the bar's overflow and mask
  // (phones) don't cut it; it takes the bar's colours.
  let $full = null;
  const peeking = () => !menu && ($engine.classList.contains('peek') || $engine.matches(':hover, :focus-visible'));
  const syncFull = () => {
    if (!v || !peeking() || $engine.hidden) return $full?.classList.remove('show');
    if (!$full) {
      $full = document.createElement('div');
      $full.className = 'one-engine-full';
      $full.id = 'one-engine-full';
      $full.setAttribute('aria-hidden', 'true');
      document.body.append($full);
    }
    const r = $engine.getBoundingClientRect();
    const cs = getComputedStyle($engine);
    const bar = $engine.closest('header');
    const bg = bar ? getComputedStyle(bar).backgroundColor : '';
    const eng = effectiveEngine();
    $full.replaceChildren(engineLogo(eng.id), Object.assign(document.createElement('span'), { textContent: engineText(eng) }));
    Object.assign($full.style, { left: `${Math.round(r.left)}px`, top: `${Math.round(r.top)}px`, height: `${Math.round(r.height)}px`, paddingLeft: cs.paddingLeft, color: cs.color, ...(bg && bg !== 'rgba(0, 0, 0, 0)' ? { backgroundColor: bg } : {}) });
    // Kept on screen: where the chip is near the edge (a phone), it slides out to the left.
    const w = $full.offsetWidth;
    if (r.left + w > innerWidth - 8) $full.style.left = `${Math.max(8, Math.round(innerWidth - w - 8))}px`;
    $full.classList.add('show');
  };
  for (const ev of ['pointerenter', 'pointerleave', 'focus', 'blur']) $engine.addEventListener(ev, () => requestAnimationFrame(syncFull));
  addEventListener('scroll', () => $full?.classList.remove('show'), true);
  addEventListener('resize', () => $full?.classList.remove('show'));
  // A touch screen has no hover: the first tap shows the full name, a second one (while it shows) opens the menu.
  let peekT = null;
  const peek = (on) => {
    clearTimeout(peekT);
    $engine.classList.toggle('peek', on);
    if (on) peekT = setTimeout(() => ($engine.classList.remove('peek'), syncFull()), 3000);
    syncFull();
  };
  let touched = false;
  $engine.addEventListener('pointerdown', (e) => (touched = e.pointerType === 'touch'));
  $engine.addEventListener('click', () => {
    if (!v) return;
    if (touchPeek && touched && !menu && !$engine.classList.contains('peek')) return peek(true);
    peek(false);
    open();
  });
  $quota.addEventListener('click', () => {
    $quota.classList.add('busy');
    load(true).finally(() => $quota.classList.remove('busy'));
  });
  load();
  setInterval(() => document.visibilityState === 'visible' && load(), 5 * 60_000);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && v && Date.now() - (v.usageAt ?? 0) > 5 * 60_000 && load());
  return [$engine, $quota, ...(updateChip({ cls }) ?? [])];
}

// ---------------------------------------------------------------- NAT-UPG3: "Update" (the Kriya One app)

const UPDATE_BUSY = ['waiting', 'downloading', 'verifying', 'installing', 'restarting'];
/** The chip's words for the app's update state (desktop/updater.mjs updateView), or '' for no chip. */
export function updateChipText(st) {
  if (st?.state === 'available') return `Update · ${st.latest}`;
  if (UPDATE_BUSY.includes(st?.state)) return st.state === 'downloading' && st.pct != null ? `Updating · ${st.pct}%` : 'Updating…';
  if (st?.state === 'rolled-back') return 'Update didn’t work';
  return '';
}
/** The chip (one element in an array), or null outside the Kriya One app. */
export function updateChip({ cls = 'chip', bridge = globalThis.window?.kriyaDesktop?.update, settingsUrl = '/setup#settings/system/version' } = {}) {
  if (typeof bridge?.status !== 'function') return null;
  const $u = document.createElement('a');
  $u.className = `${cls} one-update`;
  $u.id = 'one-update';
  $u.href = settingsUrl;
  $u.hidden = true;
  const draw = (st) => {
    const t = updateChipText(st);
    $u.hidden = !t;
    $u.dataset.update = st?.state ?? '';
    $u.replaceChildren(Object.assign(document.createElement('span'), { className: 'udot' }), Object.assign(document.createElement('b'), { textContent: t }));
    $u.title = st?.text ?? '';
  };
  let busy = false;
  const poll = async () => {
    try {
      const st = await bridge.status();
      draw(st);
      busy = UPDATE_BUSY.includes(st?.state);
    } catch {}
  };
  // Every 3 s while an update runs (its progress), else every minute (the app checks the channel once a day); paused while hidden.
  let timer = null;
  const arm = () => {
    clearTimeout(timer);
    timer = null;
    if (document.visibilityState !== 'visible') return;
    timer = setTimeout(async () => {
      await poll();
      arm();
    }, busy ? 3000 : 60_000);
  };
  void poll().finally(arm);
  document.addEventListener('visibilitychange', () => (document.visibilityState === 'visible' ? void poll().finally(arm) : (clearTimeout(timer), (timer = null))));
  addEventListener('focus', () => document.visibilityState === 'visible' && void poll().finally(arm));
  // Settings → System says what it just drew (a click on Update, a check): the chip follows at once.
  addEventListener('kriya:update-status', (e) => (draw(e.detail), (busy = UPDATE_BUSY.includes(e.detail?.state)), arm()));
  return [$u];
}
