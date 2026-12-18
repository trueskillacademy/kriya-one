// Backend for the canvas app (upa starts it via start.sh on $PORT and proxies /tools/web-browser/app/ to it).
// One live view per browser session (?session=, default "main"): a CDP Page.startScreencast of the session's tab,
// sent to the page as Server-Sent Events (upa's proxy streams HTTP but does not carry WebSockets); the user's clicks,
// wheel and keys come back as POST /api/input?session= and go to that tab only. The MCP servers' action markers
// arrive through state/event[-<session>].json; downloads through the shared download handler (lib/downloads.mjs).
// Grounding: the header's dropdown switches the session's vision model (GET/POST /api/grounding, lib/ground.mjs keeps
// the choice in state/grounding.json, which the MCP servers read on every call: no restart).
// Audio (Launchpad settings → browser & gpu → "Stream audio to the live view", lib/audio.mjs): GET /api/audio?session=
// is a binary stream of the session's sink as Opus packets in 40 ms batches (lib/audiostream.mjs, app/audio-wire.js),
// while at least one live view has its speaker on; the live view decodes them with WebCodecs into a jitter buffer.
// While someone listens, the session's screencast is eased (every 2nd frame, lower JPEG quality) so it leaves room.
// browser_audio (lib/sound.mjs): the agent's request turns a session's sound on (state/sound[-<session>].json, sent to
// the views as state {sound}); each view says whether it plays or waits for a tap (POST /api/sound), kept in
// state/soundview[-<session>].json for the verb.
// Standalone: PORT=8231 node server.mjs, then open http://127.0.0.1:8231/?session=main (no KRIYA_TOOL_TOKEN set: open).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { CDP, STATE, TOOL_DIR, browserCdp, ensureBrowser, getSession, keyEvents, pages as listPages, running, saveSession, sessionName, sessionPage, statePath, stopBrowser } from './lib/browser.mjs';
import { popupTabsChoice, popupTabsOn, setPopupTabs } from './lib/popuptabs.mjs';
import { adopt, family, openersOf } from './lib/popups.mjs';
import { normUrl } from './lib/act.mjs';
import { movedPhrase, scrollOnce } from './lib/scroll.mjs';
import { queue, recordUserScroll, scrollGate, stepBusy, waitForStep } from './lib/watchscroll.mjs';
import { audioStreams } from './lib/audiostream.mjs';
import { captureTab } from './lib/tabaudio.mjs';
import { Downloads, logged } from './lib/downloads.mjs';
import { groundingState, setChoice } from './lib/ground.mjs';
import { readSettings } from './lib/settings.mjs';
import { audioOn, deviceName, readSound, writeViews } from './lib/sound.mjs';
import { guardServer, refuseHttp, toolToken } from './lib/toolauth.mjs';

const APP = path.join(TOOL_DIR, 'app');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };

const json = (res, code, v) => {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(v));
};
const readBody = (req) => new Promise((resolve, reject) => {
  const c = [];
  req.on('data', (d) => c.push(d));
  req.on('end', () => { try { resolve(c.length ? JSON.parse(Buffer.concat(c).toString()) : {}); } catch (e) { reject(e); } });
  req.on('error', reject);
});

// ---------------------------------------------------------------- one stream per session
const streams = new Map();
// BR3: a view pinned to one browser tab (?tab=<id>: a pop-up's own canvas tab, lib/popuptabs.mjs) is a stream of its
// own (key session~tab): it shows that tab only, never follows, has no strip, and says so when the pop-up closes.
const PIN = /^[A-F0-9]{8,64}$/i;
function stream(name, pin = null) {
  const key = pin ? `${name}~${pin}` : name;
  if (!streams.has(key)) {
    let control = false;
    try { control = JSON.parse(fs.readFileSync(statePath('control', name), 'utf8')).on === true; } catch {}
    streams.set(key, { name, pin, viewers: new Set(), views: new Map(), cdp: null, page: null, dims: { w: 1280, h: 800 }, frame: null, url: '', title: '', up: null, last: null, control: pin ? false : control, watching: false, error: null, ground: null, frameAt: 0, expectAt: 0, stale: 0, held: new Map(), mouse: { x: 0, y: 0 }, fixing: null });
    if (!pin) readEvent(name);
  }
  return streams.get(key);
}
/** The tab a view shows: the pinned one (null when it closed), else the session's. */
const viewPage = async (S) => (S.pin ? (await listPages()).find((t) => t.id === S.pin) ?? null : sessionPage(S.name));
const sse = (res, ev, data, max = 4e6) => { if (res.writableLength < max) res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`); };
const broadcast = (S, ev, data) => { for (const r of S.viewers) sse(r, ev, data); };
// Sound for the session's views: the install's setting, or the agent's browser_audio request.
const audioFor = (name) => {
  const s = readSettings(STATE);
  return audioOn(STATE, name, s.audio, s.agentAudio);
};
const saveViews = (S) => writeViews(STATE, S.name, [...S.views.values()]);

async function attach(S, pg) {
  S.cdp?.close();
  const c = await CDP.connect(pg.webSocketDebuggerUrl);
  S.cdp = c;
  S.page = pg;
  S.held.clear(); // a new DevTools session presses nothing
  c.on('Page.screencastFrame', (p) => {
    if (c.wedged) return; // a fault (tests): the frame is never acked, so no more come
    if (S.cdp !== c) return;
    S.frameAt = Date.now();
    S.stale = 0;
    c.send('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => {});
    S.dims = { w: p.metadata.deviceWidth, h: p.metadata.deviceHeight };
    S.frame = { d: p.data, w: S.dims.w, h: S.dims.h };
    // With sound on, a viewer that is behind skips frames sooner (1 MB queued, not 4) so they don't crowd the audio out.
    const max = audio.listeners(S.name) ? 1e6 : 4e6;
    for (const r of S.viewers) sse(r, 'frame', S.frame, max);
  });
  c.on('Page.frameNavigated', (p) => {
    if (p.frame.parentId || S.cdp !== c) return;
    S.url = p.frame.url;
    broadcast(S, 'page', { url: S.url, title: S.title });
    // 0.4.10 W1: a new document (often another renderer, for another site) gets a fresh screencast, and the watch
    // loop checks that its frames come (else it reconnects): the view never stays on the old page.
    recast(S, c);
  });
  c.on('close', () => { if (S.cdp === c) S.cdp = null; });
  await c.send('Page.enable');
  // BR2: the tab shown may be behind another in its window (a new tab in front, picked back in the strip): a hidden
  // page paints no frames and never answers input, so it comes to the front.
  await c.send('Page.bringToFront', {}, 3000).catch(() => {});
  S.expectAt = Date.now();
  await c.send('Page.startScreencast', castParams(S.name));
  S.url = pg.url;
  S.title = pg.title;
  broadcast(S, 'page', { url: S.url, title: S.title });
}

/** Restart the screencast on this connection (a navigation): the first frame of the new page is expected soon. */
function recast(S, c) {
  S.expectAt = Date.now();
  c.send('Page.stopScreencast', {}, 3000).then(() => c.send('Page.startScreencast', castParams(S.name), 3000)).catch(() => {});
}

// How long a navigation (or a new screencast) may go without a frame before the view's connection is taken for
// stale and made again; doubled after each try that brought nothing (a page that really doesn't paint), up to 30 s.
const STALE_MS = Number(process.env.WEB_BROWSER_STALE_MS) || 3000;
const stale = (S, t = Date.now()) => !!S.cdp && S.expectAt > S.frameAt && t - S.expectAt > Math.min(30_000, STALE_MS * 2 ** S.stale);

/** A fresh DevTools session for the view (new screencast, new input): once at a time per session. */
function reconnect(S, why) {
  if (S.fixing) return S.fixing;
  S.fixing = (async () => {
    try {
      const pg = await viewPage(S);
      if (!pg) return;
      console.log(`web-browser view ${S.name}: reconnecting (${why})`);
      await attach(S, pg);
    } finally {
      S.fixing = null;
    }
  })();
  return S.fixing;
}

// BR2: pop-ups and new tabs. The view follows a page the session's tab opens (window.open, target=_blank, an OAuth
// or payment window) as soon as Chromium says it exists (Target.targetCreated), records it in the session (so the
// assistant's next verb acts there too: lib/popups.mjs adopt), and sends the views the session's tabs for a strip:
// its own tab + the pop-ups, the newest in front; when a pop-up closes the session is back on its opener.
let discover = null;
const poke = () => { for (const S of streams.values()) if (S.viewers.size) S.wake?.(); };
async function discoverTabs() {
  const b = await browserCdp();
  if (discover === b) return b;
  discover = b;
  for (const ev of ['Target.targetCreated', 'Target.targetDestroyed', 'Target.targetInfoChanged']) b.on(ev, (p) => { if (!p?.targetInfo || p.targetInfo.type === 'page' || ev === 'Target.targetDestroyed') poke(); });
  await b.send('Target.setDiscoverTargets', { discover: true }).catch(() => {});
  return b;
}
async function pages() {
  return ((await (await discoverTabs()).send('Target.getTargets', {}, 5000)).targetInfos ?? []).filter((t) => t.type === 'page');
}
/** Follow a new pop-up of the session's tab (the record's patch), before its tab is looked up. */
async function followPopup(S) {
  const rec = getSession(S.name);
  if (!rec?.id) return;
  const patch = adopt(rec, await pages());
  if (!patch) return;
  saveSession(S.name, patch);
  console.log(`web-browser view ${S.name}: following pop-up ${patch.id}`);
}
/** The tab strip, sent when it changed. */
async function sendTabs(S) {
  const rec = getSession(S.name);
  const tabs = rec ? family(rec, await pages()) : [];
  const key = JSON.stringify(tabs);
  if (key === S.tabsKey) return;
  S.tabsKey = key;
  S.tabs = tabs;
  broadcast(S, 'tabs', { tabs });
}

// Follow the session's tab (it moves when a click opens a new tab), restart the browser if it died, report its state.
async function watch(S) {
  if (S.watching) return;
  S.watching = true;
  while (S.viewers.size) {
    try {
      if (!(await running())) await ensureBrowser(); // crashed or never started: bring it back for the viewer
      if (S.up !== true) broadcast(S, 'state', { browser: (S.up = true) });
      await downloads.ensure().catch(() => {});
      if (S.pin) {
        // BR3: the pop-up this view is pinned to.
        const pg = await viewPage(S);
        if (!pg) {
          if (S.error !== 'popup-closed') broadcast(S, 'state', { closed: true, popupClosed: true, error: (S.error = 'popup-closed') });
          S.cdp?.close();
          S.cdp = null;
        } else {
          if (S.error) broadcast(S, 'state', { closed: false, error: (S.error = null) });
          if (!S.cdp || S.cdp.closed || pg.id !== S.page?.id) await attach(S, pg);
          else if (stale(S)) {
            S.stale++;
            await reconnect(S, 'no frames since the page changed');
          } else if (pg.title !== S.title || pg.url !== S.url) {
            S.title = pg.title;
            S.url = pg.url;
            broadcast(S, 'page', { url: S.url, title: S.title });
          }
        }
      } else if (S.name !== 'main' && !getSession(S.name)) {
        if (S.error !== 'closed') broadcast(S, 'state', { closed: true, error: (S.error = 'closed') });
        S.cdp?.close();
        S.cdp = null;
      } else {
        await followPopup(S).catch(() => {});
        const pg = await sessionPage(S.name);
        if (S.error) broadcast(S, 'state', { closed: false, error: (S.error = null) });
        if (!S.cdp || S.cdp.closed || pg.id !== S.page?.id) await attach(S, pg);
        else if (stale(S)) {
          S.stale++;
          await reconnect(S, 'no frames since the page changed');
        } else if (pg.title !== S.title || pg.url !== S.url) {
          S.title = pg.title;
          S.url = pg.url;
          broadcast(S, 'page', { url: S.url, title: S.title });
        }
      }
      if (!S.pin) await sendTabs(S).catch(() => {});
      await sendGrounding(S);
      broadcast(S, 'state', { private: !!getSession(S.name)?.private, audio: audioFor(S.name), sound: readSound(STATE, S.name) });
      const pt = popupTabsOn(); // BR3: only when it changed (the settings file, another view's switch)
      if (pt !== S.popupTabs) broadcast(S, 'state', { popupTabs: (S.popupTabs = pt) });
    } catch (e) {
      if (S.up !== false) broadcast(S, 'state', { browser: (S.up = false), error: e.message });
      S.cdp?.close();
      S.cdp = null;
    }
    await new Promise((r) => { S.wake = r; setTimeout(r, 1000); }); // or at once when a tab opens or closes (poke)
    S.wake = null;
  }
  S.watching = false;
  await releaseInput(S); // nobody watching: nobody holds a button or has control
  if (S.control) setControl(S, false);
  S.cdp?.close(); // and stop the screencast
  S.cdp = null;
  S.page = null;
}

// Action markers and status lines from the MCP servers.
function readEvent(name) {
  const S = streams.get(name);
  if (!S) return;
  try {
    const ev = JSON.parse(fs.readFileSync(statePath('event', name), 'utf8'));
    if (ev.at === S.last?.at) return;
    S.last = ev;
    broadcast(S, 'mark', ev);
  } catch {}
}
try {
  fs.watch(STATE, (_, f) => {
    const m = /^event(?:-([a-z0-9][a-z0-9_-]*))?\.json$/.exec(f ?? '');
    if (m) readEvent(m[1] ?? 'main');
    const snd = /^sound(?:-([a-z0-9][a-z0-9_-]*))?\.json$/.exec(f ?? '');
    const SS = snd && streams.get(snd[1] ?? 'main');
    if (SS) broadcast(SS, 'state', { audio: audioFor(SS.name), sound: readSound(STATE, SS.name) });
    if (f === 'downloads.jsonl') for (const S of streams.values()) sendDownloads(S);
  }).on('error', () => {});
} catch {}

// Downloads: the chip shows the count, the last file and what is in progress.
const downloads = new Downloads();
function dlState(name) {
  const done = logged(name);
  const going = [...downloads.live.values()].filter((d) => d.session === name && d.state === 'inProgress');
  const last = done.at(-1);
  return { count: done.length, last: last ? { name: last.name, size: last.size, path: last.path } : null, going: going.map((d) => ({ name: d.name, received: d.received, total: d.total })) };
}
const sendDownloads = (S) => S.viewers.size && broadcast(S, 'downloads', dlState(S.name));
downloads.onChange = (name) => { const S = streams.get(name); if (S) sendDownloads(S); };

// Sent only when it changed: a viewer re-renders its dropdown on every state, which would close it while open.
async function sendGrounding(S, force = false) {
  const g = await groundingState(S.name);
  const k = JSON.stringify(g);
  if (!force && k === S.ground) return g;
  S.ground = k;
  broadcast(S, 'state', { grounding: g });
  return g;
}

function setControl(S, on) {
  S.control = !!on;
  fs.writeFileSync(statePath('control', S.name), JSON.stringify({ on: S.control, at: Date.now() }));
  broadcast(S, 'state', { control: S.control });
}

// ---------------------------------------------------------------- audio: one encoder per session, while someone listens
// The screencast eases while a session's sound plays: every 2nd frame at quality 60 (75 and every frame otherwise).
const castParams = (name) => ({ format: 'jpeg', maxWidth: 1280, maxHeight: 800, ...(audio.listeners(name) ? { quality: 60, everyNthFrame: 2 } : { quality: 75, everyNthFrame: 1 }) });
const audio = audioStreams(STATE, {
  onListeners: (name, n) => {
    const S = streams.get(name);
    if (n > 1 || !S?.cdp || S.cdp.closed) return;
    const c = S.cdp;
    c.send('Page.stopScreencast').then(() => c.send('Page.startScreencast', castParams(name))).catch(() => {});
  },
  tabCapture: (name, callbacks) => captureTab(name, {
    ...callbacks,
    getPage: async (s) => {
      if (!(await running())) return null;
      if (s !== 'main' && !getSession(s)) return null;
      return sessionPage(s);
    },
    connect: (url) => CDP.connect(url),
  }),
});

// ---------------------------------------------------------------- the clicker's scroll (lib/scroll.mjs)
const unit = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1 ? v : null);
async function clickerScroll(S, b, watching = false) {
  const c = S.cdp;
  if (!c || c.closed) throw new Error('not connected');
  const { w, h } = S.dims;
  const page = {
    js: async (expr, arg) => {
      const r = await c.send('Runtime.evaluate', { expression: arg === undefined ? expr : `(${expr})(${JSON.stringify(arg)})`, returnByValue: true, timeout: 4500 }, 5000);
      if (r.exceptionDetails) throw new Error('page script failed');
      return r.result?.value;
    },
    wheel: (dy, x, y) => c.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: dy }),
  };
  const x = unit(b.x), y = unit(b.y);
  const frac = typeof b.frac === 'number' && b.frac > 0 && b.frac <= 1 ? b.frac : 0.8;
  const r = await scrollOnce(page, { dir: Number(b.dir) < 0 ? -1 : 1, frac, ...(x != null && y != null ? { x: Math.round(x * w), y: Math.round(y * h) } : {}) });
  const line = movedPhrase(r);
  broadcast(S, 'mark', { kind: 'status', text: `${watching ? 'Scrolled by you' : 'Clicker'}: ${line}` });
  return { moved: r.moved ?? 0, end: !!r.end, name: r.name ?? null, line, watch: watching };
}
const userScrolls = queue(); // watch-mode scrolls, one after another per session

// A fault for the tests (WEB_BROWSER_FAULTS=1): the connection keeps its socket but Input.* is never answered (it
// times out) and frames stop.
function wedgeCdp(c) {
  c.wedged = true;
  const send = c.send.bind(c);
  c.send = (method, params, timeout = 20000, sid) => (/^Input\./.test(method) ? new Promise((_, reject) => setTimeout(() => reject(new Error(`${method} timed out`)), timeout)) : send(method, params, timeout, sid));
}

// ---------------------------------------------------------------- input from the viewer (to its session's tab only)
// 0.4.10 W1: an input event the tab doesn't answer within INPUT_MS means the view's DevTools session went stale (it
// still points at the old renderer): it is made again (reconnect) and the event sent once more, instead of every
// event waiting 20 s behind the one before. Buttons the view pressed are tracked, so a hand-back (or a press released
// outside the view) never leaves one held in the page.
const INPUT_MS = Number(process.env.WEB_BROWSER_INPUT_MS) || 2500;
async function inputCmd(S, method, params) {
  for (let i = 0; ; i++) {
    const c = S.cdp;
    if (!c || c.closed) throw new Error('not connected');
    try {
      return await c.send(method, params, INPUT_MS);
    } catch (e) {
      if (i || !/timed out/.test(e.message) || S.cdp !== c) throw e;
      await reconnect(S, `${method} timed out`);
    }
  }
}

/** Let go of every button the view still holds in the page (hand-back, control off, the last viewer gone). */
async function releaseInput(S) {
  const c = S.cdp;
  for (const [button, at] of [...S.held]) {
    S.held.delete(button);
    if (c && !c.closed) await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x, y: at.y, button, clickCount: 1 }, INPUT_MS).catch(() => {});
  }
}

// BR-XTERM: ensure xterm.js's hidden .xterm-helper-textarea has focus when the active element is inside .xterm.
const JS_ENSURE_XTERM = `(() => {
  let d = document, e = d.activeElement;
  for (let i = 0; i < 10 && e; i++) {
    if (e.shadowRoot?.activeElement) e = e.shadowRoot.activeElement;
    else if (/^I?FRAME$/.test(e.tagName)) { try { d = e.contentDocument; e = d?.activeElement; } catch { break; } } else break;
  }
  if (!e) return false;
  const root = e.classList?.contains('xterm-helper-textarea') ? (e.closest('.xterm') || e) : e.closest?.('.xterm');
  if (!root) return false;
  const ta = e.classList?.contains('xterm-helper-textarea') ? e : root.querySelector('.xterm-helper-textarea');
  if (ta && ta !== e) { try { ta.focus({ preventScroll: true }); } catch { try { ta.focus(); } catch {} } }
  return true;
})()`;

async function input(S, m) {
  if (!S.cdp || S.cdp.closed) throw new Error('not connected');
  const { w, h } = S.dims;
  const mods = Number(m.mods) || 0;
  if (m.t === 'mouse') {
    const p = { type: m.type ?? 'mouseMoved', x: Number(m.x) * w, y: Number(m.y) * h, button: m.button ?? 'none', clickCount: Number(m.clicks) || 0, modifiers: mods };
    if (p.type === 'mouseWheel') Object.assign(p, { deltaX: Number(m.dx) || 0, deltaY: Number(m.dy) || 0 });
    if (p.type === 'mousePressed') S.held.set(p.button, { x: p.x, y: p.y });
    if (p.type === 'mouseReleased') S.held.delete(p.button);
    // A move that times out isn't sent again (the next one says where the pointer is); a press or release is.
    if (p.type === 'mouseMoved') return S.cdp.send('Input.dispatchMouseEvent', p, INPUT_MS).catch((e) => (/timed out/.test(e.message) ? reconnect(S, 'Input.dispatchMouseEvent timed out') : Promise.reject(e)));
    return inputCmd(S, 'Input.dispatchMouseEvent', p);
  }
  const c = S.cdp;
  if ((m.t === 'text' || m.t === 'paste') && typeof m.text === 'string') {
    const limit = m.t === 'paste' ? 16000 : 4000;
    const text = m.text.replace(/\r\n?/g, '\n').slice(0, limit);
    if (!text) return;
    // Single printable ASCII character typed in the live view: send keyDown (with text) + keyUp so both
    // keydown-driven and input-driven xterm.js handlers and regular inputs receive it.
    if (m.t === 'text' && text.length === 1 && text >= ' ' && text <= '~') {
      const ev = keyEvents(text, mods);
      if (ev) {
        if (typeof m.code === 'string' && m.code && !ev[0].code) { ev[0].code = m.code; ev[1].code = m.code; }
        for (const e of ev) await inputCmd(S, 'Input.dispatchKeyEvent', e);
        return;
      }
    }
    if (m.t === 'paste' || text.includes('\n')) {
      const xterm = await c.send('Runtime.evaluate', { expression: JS_ENSURE_XTERM, returnByValue: true, timeout: 500 }, 1000).then((r) => !!r.result?.value, () => false);
      if (xterm && text.includes('\n')) {
        const lines = text.split('\n');
        const enter = keyEvents('Enter', 0);
        for (let i = 0; i < lines.length; i++) {
          if (lines[i]) await inputCmd(S, 'Input.insertText', { text: lines[i] });
          if (i < lines.length - 1 && enter) for (const e of enter) await inputCmd(S, 'Input.dispatchKeyEvent', e);
        }
        return;
      }
    }
    return inputCmd(S, 'Input.insertText', { text });
  }
  if (m.t === 'key') {
    const ev = keyEvents(String(m.key ?? ''), mods);
    if (ev) for (const e of ev) await inputCmd(S, 'Input.dispatchKeyEvent', e);
    return;
  }
  if (m.t === 'nav' && m.url) return c.send('Page.navigate', { url: normUrl(m.url) });
  if (m.t === 'back' || m.t === 'forward') return c.send('Runtime.evaluate', { expression: `history.${m.t}()`, timeout: 3000 }, 4000);
  if (m.t === 'reload') return c.send('Page.reload', {});
}

// ---------------------------------------------------------------- HTTP
function sendFile(res, file) {
  fs.readFile(file, (err, data) => {
    if (err) return json(res, 404, { error: 'not found' });
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  });
}

async function handle(req, res) {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname;
  if (p === '/_upa/bridge.js') {
    res.writeHead(200, { 'content-type': 'text/javascript' });
    return res.end('/* no upa here: standalone */');
  }
  if (p.startsWith('/api/')) {
    let name;
    try { name = sessionName(u.searchParams.get('session')); } catch (e) { return json(res, 400, { error: e.message }); }
    const pin = u.searchParams.get('tab');
    if (pin && !PIN.test(pin)) return json(res, 400, { error: 'tab: a browser tab id' });
    const S = stream(name, pin || null);
    // BR3: the switch "Each pop-up in its own canvas tab" (the ⚙ menu); off by default (lib/popuptabs.mjs).
    if (p === '/api/popuptabs') {
      if (req.method === 'POST') {
        setPopupTabs((await readBody(req)).on === true);
        for (const x of streams.values()) broadcast(x, 'state', { popupTabs: (x.popupTabs = popupTabsOn()) });
      }
      return json(res, 200, { on: popupTabsOn(), chosen: popupTabsChoice() !== null });
    }
    if (p === '/api/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no', connection: 'keep-alive' });
      res.write(': hi\n\n');
      S.viewers.add(res);
      sse(res, 'state', { session: name, pin: S.pin, browser: S.up, control: S.control, private: !!getSession(name)?.private, audio: audioFor(name), sound: readSound(STATE, name), popupTabs: popupTabsOn() });
      groundingState(name).then((g) => sse(res, 'state', { grounding: g }), () => {});
      if (S.url) sse(res, 'page', { url: S.url, title: S.title });
      if (S.frame) sse(res, 'frame', S.frame);
      if (S.last) sse(res, 'mark', { ...S.last, replay: true });
      sse(res, 'downloads', dlState(name));
      if (S.tabs) sse(res, 'tabs', { tabs: S.tabs });
      const ping = setInterval(() => res.write(': ping\n\n'), 15000);
      const view = /^[A-Za-z0-9]{6,32}$/.test(u.searchParams.get('view') ?? '') ? u.searchParams.get('view') : null;
      if (view) { S.views.set(view, { id: view, device: deviceName(req.headers['user-agent']), playing: false, waiting: false, req: 0, at: Date.now() }); saveViews(S); }
      req.on('close', () => { clearInterval(ping); S.viewers.delete(res); if (view && S.views.delete(view)) saveViews(S); });
      watch(S);
      return;
    }
    if (p === '/api/audio') {
      if (!audioFor(name)) return json(res, 403, { error: 'audio is off (Launchpad settings → browser & gpu → Stream audio to the live view, or the assistant\'s browser_audio)' });
      return audio.serve(name, req, res);
    }
    if (p === '/api/sound' && req.method === 'POST') { // a view: playing, or waiting for a tap (lib/sound.mjs)
      const b = await readBody(req);
      const v = S.views.get(String(b.view));
      if (!v) return json(res, 404, { error: 'no such view' });
      Object.assign(v, { playing: b.playing === true, waiting: b.waiting === true, problem: typeof b.problem === 'string' ? b.problem.slice(0, 80) : null, req: Number(b.req) || v.req, at: Date.now() });
      saveViews(S);
      return json(res, 200, { ok: true });
    }
    if (p === '/api/input' && req.method === 'POST') {
      const b = await readBody(req);
      // Moves queued behind a slow event: only the last of a run of them matters.
      const events = (Array.isArray(b.events) ? b.events : [b]).filter((m, i, a) => !(m?.t === 'mouse' && m.type === 'mouseMoved' && a[i + 1]?.t === 'mouse' && a[i + 1].type === 'mouseMoved'));
      let failed = 0;
      for (const m of events) await input(S, m).catch(() => void failed++);
      return json(res, 200, { ok: !failed, failed });
    }
    if (p === '/api/scroll' && req.method === 'POST') {
      // The clicker's scroll in the live view (item 102): a wheel at the user's pointer (else the topmost scroll
      // container, as browser_act's scroll), so the cart drawer under the pointer scrolls, not the page behind it.
      // With control, as the view's own wheel (b26). Item 104: also while the user only watches when the panel's setting
      // says so (`watch`); then it waits for the assistant's step to end (lib/watchscroll.mjs) and the assistant's next
      // result says the user scrolled.
      const b = await readBody(req);
      const gate = scrollGate({ control: S.control, watch: b.watch });
      if (!gate) return json(res, 409, { error: 'take control of the live view first', reason: 'control' });
      try {
        if (gate === 'control') return json(res, 200, await clickerScroll(S, b));
        return json(res, 200, await userScrolls(S.name, async () => {
          const w = await waitForStep(() => stepBusy(S.name));
          if (w.busy) return { moved: 0, reason: 'busy', error: 'the assistant is in the middle of a step' };
          recordUserScroll(S.name); // before it moves: the assistant's next step already knows
          return { ...(await clickerScroll(S, b, true)), waited: w.waited };
        }));
      } catch (e) { return json(res, 502, { error: e.message }); }
    }
    if (p === '/api/_fault' && req.method === 'POST' && process.env.WEB_BROWSER_FAULTS === '1') {
      // Tests only: the view's connection to the tab stops answering (no frames acked, input never answered), as a
      // stale DevTools session does (0.4.10 W1).
      const b = await readBody(req);
      if (b.kind !== 'wedge' || !S.cdp) return json(res, 400, { error: 'kind: wedge, with a connected view' });
      wedgeCdp(S.cdp);
      return json(res, 200, { ok: true });
    }
    if (p === '/api/control' && req.method === 'POST') {
      const on = (await readBody(req)).on;
      if (!on) await releaseInput(S);
      setControl(S, on);
      return json(res, 200, { control: S.control });
    }
    if (p === '/api/handback' && req.method === 'POST') {
      // 0.4.10 W1: the hand-off ended (on this device or another): let go of every button and of control, and start the
      // view's connection (screencast and input) afresh for whatever the assistant does next.
      await releaseInput(S);
      setControl(S, false);
      if (S.viewers.size) await reconnect(S, 'handed back').catch(() => {});
      return json(res, 200, { control: S.control });
    }
    if (p === '/api/tab' && req.method === 'POST') { // the strip: show another tab of the session, or close a pop-up
      const b = await readBody(req);
      const rec = getSession(name);
      const list = await pages();
      const tabs = rec ? family(rec, list) : [];
      const t = tabs.find((x) => x.id === b.id);
      if (!t) return json(res, 404, { error: 'not a tab of this session' });
      if (b.close) {
        if (!t.popup) return json(res, 400, { error: 'the session\'s own tab is not closed from here' });
        await (await discoverTabs()).send('Target.closeTarget', { targetId: t.id });
      } else saveSession(name, { id: t.id, openers: openersOf(rec, list, t.id) });
      S.wake?.();
      return json(res, 200, { ok: true });
    }
    if (p === '/api/restart' && req.method === 'POST') {
      for (const x of streams.values()) { x.cdp?.close(); x.cdp = null; }
      await stopBrowser();
      await ensureBrowser();
      return json(res, 200, { ok: true });
    }
    if (p === '/api/grounding') {
      if (req.method === 'POST') {
        try { await setChoice(name, (await readBody(req)).choice); } catch (e) { return json(res, 400, { error: e.message }); }
        // Every view of this session, and the other sessions' views whose choice followed the new default.
        for (const x of streams.values()) if (x.viewers.size) await sendGrounding(x).catch(() => {});
      }
      return json(res, 200, await groundingState(name));
    }
    if (p === '/api/status') return json(res, 200, { session: name, browser: await running(), private: !!getSession(name)?.private, audio: { on: audioFor(name), request: readSound(STATE, name), views: [...S.views.values()], listeners: audio.listeners(name), encoding: audio.encoding(name), skipped: audio.skipped(name), screencast: { quality: castParams(name).quality, everyNthFrame: castParams(name).everyNthFrame } }, url: S.url, title: S.title, viewers: S.viewers.size, held: [...S.held.keys()], frame_age_ms: S.frameAt ? Date.now() - S.frameAt : null, grounding: await groundingState(name), control: S.control, downloads: dlState(name) });
    return json(res, 404, { error: 'not found' });
  }
  const rel = p === '/' ? 'index.html' : decodeURIComponent(p.slice(1));
  const f = path.resolve(APP, rel);
  if (!f.startsWith(APP + path.sep)) return json(res, 404, { error: 'not found' });
  return sendFile(res, f);
}

// S10: every route (the live view's stream, input and control, the static page) answers the Kriya server's proxy
// only: KRIYA_TOOL_TOKEN (lib/toolauth.mjs); no WebSockets here, so an upgrade is refused or closed.
// Read once and kept from what this backend starts (browserd, Chromium): they never need it.
const TOOL_TOKEN = toolToken();
delete process.env.KRIYA_TOOL_TOKEN;
guardServer(http.createServer((req, res) => {
  if (refuseHttp(req, res, TOOL_TOKEN)) return;
  handle(req, res).catch((e) => { if (!res.headersSent) json(res, 500, { error: e.message }); else res.end(); });
}), { token: TOOL_TOKEN })
  .listen(Number(process.env.PORT) || 8231, '127.0.0.1', () => console.log(`web-browser app on :${process.env.PORT || 8231}`));
