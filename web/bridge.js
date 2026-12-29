// upa bridge for canvas pages and tool apps. Loaded as /_upa/bridge.js (injected into HTML pages automatically).
//
//   UPA.onState((state, item) => render(state))   called on load and whenever the state changes (also when it did while the
//                                                  device slept or the connection was lost: once, when the page is back)
//   UPA.setState({ device: 'mobile' })             merge into the item's state (the assistant can read it). It comes
//                                                  back through onState, here and in other windows: never call it from there
//   UPA.onData(() => load())                       the app's data changed (the assistant, another window or device) or may
//                                                  have (a lost connection is back): load it again and draw it in place
//   UPA.send('Make the logo bigger', { data, image })   a message to the assistant from this page
//   UPA.decide('approve' | 'changes', comment)     ask the user to decide the item's pending approval (the panel confirms)
//   UPA.onMic(() => start())                       in Kriya's desktop app: the microphone was just allowed, begin by yourself
//   UPA.fileUrl('/abs/path.png')                   a URL the browser can load for a local file
//   UPA.url('/files?path=…')                       a root-relative URL of this server, as this page may load it
//   UPA.panelUrl('/dl/…')                          an absolute URL on the control panel's own origin (stable file links)
//
// The page runs in its own, opaque origin (server/canvasorigin.ts): it can't reach the panel, and has no cookie. What
// it may load and call goes under its canvas token, /_c/<token>/…: the panel hands it over (in the frame's URL and by
// postMessage). The bridge puts root-relative URLs (/files?…, /api/…) under it: fetch, XHR, EventSource, window.open,
// and src/href attributes. localStorage is kept by the server for this item (an opaque origin has none).
//
// Point & say (the panel's review overlay, web/review.js) asks the page, over postMessage from the panel window only:
//   {upa:'probe', id, points:[{x, y, box?}]}  → {upa:'probe:result', id, results:[{el, inside}], viewport}
//                                               what is under each pin (tag, id, classes, short CSS path, text, box)
//   {upa:'snapshot', id}                      → {upa:'snapshot:result', id, html, path, viewport}
//                                               the DOM as shown now, for the server's screenshot
//   {upa:'scroll', id, dx, dy}                → {upa:'scroll:result', id, viewport}   (wheel over the overlay)
//   {upa:'scroll', id, page: 1 | -1, frac?}   → {upa:'scroll:result', id, end, viewport}   a page (or frac of one) down / up (the clicker
//                                               in review mode, cross-origin pages); end: already at the bottom / top
//   {upa:'scroll', px}                        → no reply: px down (or up) in the page's own scroller, at once (the gamepad's
//                                               analog sticks, ~60 a second: web/gamepad.js)
//   {upa:'locate', id, paths:[css…]}          → {upa:'locate:result', id, rects}      where a past review's elements are now
//   In the OS view a pin stays with what it points at (web/universe/pointnotes.js; web/pointpage.js is the same for
//   the pages that have no bridge, keep the two in step): probe's points may carry a `key`, the page remembers the element;
//   {upa:'locate', id, keys:[{key, path, at:[x, y]}…]} → rects with `seen`: is that spot of it on the screen
//   {upa:'scroll', id, dx, dy, x, y, same?}: what scrolls under that spot (same: what the last one scrolled) · {upa:'show', id, key, path}: scrolls it into view ·
//   {upa:'keep', id} and {upa:'back', id}: remembers where everything is scrolled to, and puts it back
(() => {
  if (window.UPA) return;
  const q = new URLSearchParams(location.search);
  const tokenIn = location.pathname.match(/^\/_c\/([\w-]{32})(?=\/)/);
  let token = tokenIn ? tokenIn[1] : null;
  /** This page's path without its token (/canvas/<id>/v1/index.html). */
  const pagePath = tokenIn ? location.pathname.slice(tokenIn[0].length) : location.pathname;
  let itemId = q.get('item') || (pagePath.match(/^\/canvas\/([\w-]+)\//) || [])[1] || null;
  const embedded = window.parent !== window;

  // ---- the canvas origin: root-relative URLs under the token ----
  const SERVER = new URL(location.href).origin; // this server (the page's own origin is "null")
  let panelOrigin = null; // the control panel framing this page (from its canvas-token message)
  const withToken = (u) => {
    if (!token || typeof u !== 'string') return u;
    if (u.startsWith('/') && !u.startsWith('//')) return u.startsWith('/_c/') ? u : `/_c/${token}${u}`;
    if (/^https?:/i.test(u)) {
      try {
        const x = new URL(u);
        if (x.origin === SERVER && !x.pathname.startsWith('/_c/')) return `${SERVER}/_c/${token}${x.pathname}${x.search}${x.hash}`;
      } catch {}
    }
    return u;
  };
  const nativeFetch = window.fetch.bind(window);
  // ---- live data: what this page read from its server, so that a change is seen before anything is touched ----
  const TEXT = /^(application\/([\w.+-]*\+)?json|text\/(plain|csv|html|xml))/i;
  const reads = new Map(); // address → { n: how often asked, sum: of the last answer }
  let follows = false; // it has a connection of its own to its server: it is told there
  const sumOf = (t) => {
    let a = 0x811c9dc5;
    let b = 5381;
    for (let i = 0; i < t.length; i++) (a = Math.imul(a ^ t.charCodeAt(i), 0x01000193)), (b = (Math.imul(b, 33) + t.charCodeAt(i)) | 0);
    return `${t.length} ${a} ${b}`;
  };
  function asked(url) {
    const r = reads.get(url) ?? { n: 0, sum: null };
    reads.delete(url);
    reads.set(url, { ...r, n: r.n + 1 });
    if (reads.size > 12) reads.delete(reads.keys().next().value);
  }
  function note(url, text) {
    const r = reads.get(url);
    if (r) r.sum = text === null || text.length > 4e6 ? null : sumOf(text);
  }
  function answered(url, r) {
    if (!r.ok || r.bodyUsed || dataListeners.length || follows || !TEXT.test(r.headers.get('content-type') ?? '')) return;
    // A second reading of it, given up when it is long or never ends (a stream): then it counts as different each time.
    const body = r.clone().body?.pipeThrough(new TextDecoderStream()).getReader();
    void (async () => {
      let t = '';
      for (let x; body && !(x = await body.read()).done; ) if ((t += x.value).length > 4e6) return void body.cancel().catch(() => {});
      if (body) note(url, t);
    })().catch(() => {});
  }
  const pageId = Math.random().toString(36).slice(2, 14).padEnd(12, '0'); // names this page's own writes (server/livedata.ts)
  const ownServer = (u) => {
    try {
      return new URL(u, document.baseURI).origin === SERVER;
    } catch {
      return false;
    }
  };
  let writing = 0;
  window.fetch = (input, init) => {
    const url = withToken(input instanceof Request ? input.url : input instanceof URL ? input.href : input);
    let req = input instanceof Request ? (url === input.url ? input : new Request(url, input)) : url;
    const method = String(init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (!ownServer(url)) return nativeFetch(req, init);
    if (method === 'GET') {
      asked(url);
      const p = nativeFetch(req, init);
      p.then((r) => answered(url, r), () => {});
      return p;
    }
    if (method !== 'HEAD') {
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      headers.set('x-upa-page', pageId);
      init = { ...init, headers };
    }
    writing++;
    return nativeFetch(req, init).finally(() => writing--);
  };
  const xhrOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, u, ...rest) {
    const url = withToken(String(u));
    xhrOpen.call(this, m, url, ...rest);
    if (!ownServer(url)) return;
    const read = /^get$/i.test(m);
    if (!read && !/^head$/i.test(m)) this.setRequestHeader('x-upa-page', pageId), writing++;
    else if (read) asked(url);
    this.addEventListener('loadend', () => {
      if (!read) return void (writing = Math.max(0, writing - 1));
      if (this.status === 200 && (this.responseType === '' || this.responseType === 'text' || this.responseType === 'json') && TEXT.test(this.getResponseHeader('content-type') ?? '')) note(url, this.responseType === 'json' ? null : this.responseText);
    }, { once: true });
  };
  if (window.EventSource) {
    const ES = window.EventSource;
    window.EventSource = function (u, o) {
      follows = true;
      return new ES(withToken(u), o);
    };
    window.EventSource.prototype = ES.prototype;
  }
  if (window.WebSocket) window.WebSocket = class extends window.WebSocket {
    constructor(...a) {
      super(...a);
      follows = true;
    }
  };
  const nativeOpen = window.open;
  window.open = (u, ...rest) => nativeOpen.call(window, withToken(u), ...rest);
  const ATTR = ['src', 'href', 'action', 'poster', 'data'];
  const fix = (el) => {
    if (!token || el.nodeType !== 1) return;
    for (const a of ATTR) {
      const v = el.getAttribute(a);
      if (v && v !== withToken(v)) el.setAttribute(a, withToken(v));
    }
  };
  if (token) {
    new MutationObserver((list) => {
      for (const r of list) {
        if (r.type === 'attributes') fix(r.target);
        else for (const n of r.addedNodes) if (n.nodeType === 1) (fix(n), n.querySelectorAll && n.querySelectorAll('[src],[href],[action],[poster],[data]').forEach(fix));
      }
    }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ATTR });
    // Keep the token alive while the page is open (it expires half an hour after its last use).
    setInterval(() => nativeFetch(`/_c/${token}/_upa/ping`).catch(() => {}), 5 * 60_000);
  }

  // ---- storage: an opaque origin has no localStorage; this item's is kept by the server ----
  function storage(load, save) {
    const m = new Map(Object.entries(load()));
    let t = null;
    const changed = () => save && (clearTimeout(t), (t = setTimeout(() => save(Object.fromEntries(m)), 300)));
    const api = {
      get length() {
        return m.size;
      },
      key: (i) => [...m.keys()][i] ?? null,
      getItem: (k) => (m.has(String(k)) ? m.get(String(k)) : null),
      setItem: (k, v) => (m.set(String(k), String(v)), changed()),
      removeItem: (k) => (m.delete(String(k)), changed()),
      clear: () => (m.clear(), changed()),
    };
    return new Proxy(api, {
      get: (o, k) => (k in o ? o[k] : typeof k === 'string' && m.has(k) ? m.get(k) : undefined),
      set: (o, k, v) => (k in o ? false : (api.setItem(k, v), true)),
      deleteProperty: (o, k) => (api.removeItem(k), true),
      has: (o, k) => k in o || m.has(k),
      ownKeys: () => [...m.keys()],
      getOwnPropertyDescriptor: (o, k) => (m.has(k) ? { value: m.get(k), enumerable: true, configurable: true, writable: true } : undefined),
    });
  }
  const usable = (k) => {
    try {
      return !!window[k];
    } catch {
      return false;
    }
  };
  if (!usable('localStorage')) {
    const load = () => {
      if (!token) return {};
      try {
        const x = new XMLHttpRequest();
        xhrOpen.call(x, 'GET', `/_c/${token}/_upa/storage`, false); // before the page's own scripts read it
        x.send();
        return x.status === 200 ? JSON.parse(x.responseText) : {};
      } catch {
        return {};
      }
    };
    const save = (all) => token && nativeFetch(`/_c/${token}/_upa/storage`, { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: JSON.stringify(all), keepalive: true }).catch(() => {});
    try {
      Object.defineProperty(window, 'localStorage', { value: storage(load, save), configurable: true });
    } catch {}
  }
  if (!usable('sessionStorage')) {
    try {
      Object.defineProperty(window, 'sessionStorage', { value: storage(() => ({})), configurable: true });
    } catch {}
  }

  // ---- the microphone, for an app in Kriya's desktop app (web/app/appmic.js names such a frame) ----
  // There only Kriya's own page has it: this page asks Kriya, Kriya asks the person, and the sound comes over a channel that
  // no other page has. The app calls navigator.mediaDevices.getUserMedia({ audio }) as everywhere. The first yes loads the
  // page once more; UPA.onMic(f) is how it goes on by itself then. A refusal, and the track's "ended" event, carry words for
  // the person in `message`.
  const micListeners = [];
  let micNow = false;
  const viaKriya = embedded && window.name === 'kriya-mic';
  if (viaKriya) {
    if (!navigator.mediaDevices) Object.defineProperty(navigator, 'mediaDevices', { value: new EventTarget(), configurable: true });
    const md = navigator.mediaDevices;
    const native = md.getUserMedia?.bind(md);
    const refused = (text) => Object.assign(new DOMException(text, 'NotAllowedError'), { kriya: true });
    const sound = async (m, line) => {
      const ctx = new AudioContext({ sampleRate: m.rate, latencyHint: 'interactive' });
      await ctx.audioWorklet.addModule(withToken('/ui/app/micplay.js'));
      const node = new AudioWorkletNode(ctx, 'kriya-mic-play', { numberOfInputs: 0, outputChannelCount: [1] });
      node.port.postMessage({ from: m.sound }, [m.sound]);
      const out = new MediaStreamAudioDestinationNode(ctx, { channelCount: 1 });
      node.connect(out);
      const track = out.stream.getAudioTracks()[0];
      const halt = track.stop.bind(track);
      const over = () => (halt(), ctx.state !== 'closed' && void ctx.close().catch(() => {}));
      track.stop = () => (over(), line.postMessage({ stop: true }));
      line.onmessage = (e) => {
        if (typeof e.data?.end !== 'string' || track.readyState === 'ended') return;
        over();
        track.dispatchEvent(Object.assign(new Event('ended'), { message: e.data.end }));
      };
      await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 1000))]);
      return out.stream;
    };
    md.getUserMedia = (want) => {
      if (!want?.audio || want.video) return native ? native(want) : Promise.reject(new TypeError('audio is all there is'));
      return new Promise((ok, no) => {
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = (e) => {
          if (!e.data?.ok) return no(refused(String(e.data?.no ?? 'The microphone is off.')));
          sound(e.data, port1).then(ok, (err) => (port1.postMessage({ stop: true }), no(err)));
        };
        const a = want.audio === true ? {} : want.audio;
        const flags = Object.fromEntries(['echoCancellation', 'noiseSuppression', 'autoGainControl'].filter((k) => typeof a[k] === 'boolean').map((k) => [k, a[k]]));
        window.parent.postMessage({ upa: 'mic', token, audio: flags }, '*', [port2]);
      });
    };
    addEventListener('message', (e) => {
      if (e.source !== window.parent || e.data?.upa !== 'mic-start') return;
      micNow = true;
      for (const f of micListeners.splice(0)) f(), (micNow = false);
    });
  }

  // Input in the page counts as activity for the panel (it takes the focus back after a while without any).
  let lastActive = 0;
  const active = () => {
    if (!embedded || Date.now() - lastActive < 10_000) return;
    lastActive = Date.now();
    window.parent.postMessage({ upa: 'activity' }, '*');
  };
  for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchstart']) addEventListener(ev, active, { capture: true, passive: true });

  // Somebody types in this page: what the OS view would bring to the front waits for them (web/universe/canvasfront.js).
  let typedAt = 0;
  addEventListener('input', () => {
    if (!embedded || Date.now() - typedAt < 500) return;
    typedAt = Date.now();
    window.parent.postMessage({ upa: 'typing' }, '*');
  }, { capture: true, passive: true });

  // ---- the clicker: with the focus in this page, the panel's clicker keys go to the panel (web/canvaskeys.js) ----
  // Only the keys the panel said it takes ({upa:'clicker-keys'} from the window this page is shown in): until it has,
  // or opened on its own, every key stays this page's. Real presses only, without Ctrl / Alt / Meta, no auto-repeats.
  // In a text box (input, textarea, select, contenteditable) only non-text keys go (PageUp / PageDown, F5, volume …):
  // letters, ".", Tab, Enter, Esc and Space keep typing. Enter on a focused button, link or control activates it, as
  // it would, unless it follows a handed-over Tab (the USB clicker's double press is Tab then Enter). A handed-over
  // key's default (PageDown scrolling this page) is prevented; the page's own listeners still see it.
  let clickerKeys = null; // Set of keys (letters lowercased) the panel takes, or null
  // The panel's keyboard shortcuts with Ctrl / Alt / Meta (web/shortcuts.js: Ctrl + ← / →, Alt + R): [{key, ctrl, alt,
  // shift, meta}]. Handed over as they are pressed (with their modifiers), never from a text box (there Ctrl + ←
  // moves by a word), no release.
  let combos = [];
  let anywhere = new Set(); // keys handed over from a text box too: Esc while the panel records a voice message
  const comboHit = (e) => combos.some((c) => !!c.ctrl === e.ctrlKey && !!c.alt === e.altKey && !!c.meta === e.metaKey && !!c.shift === e.shiftKey &&
    (e.key.toLowerCase() === c.key.toLowerCase() || (c.key.length === 1 && (e.code === 'Key' + c.key.toUpperCase() || e.code === 'Digit' + c.key))));
  let lastTab = 0;
  const handed = new Set(); // keys whose press went to the panel: their release goes too
  const SHARED = new Set(['Tab', 'Enter', 'Escape', ' ']);
  const focused = () => {
    let a = document.activeElement;
    while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
    return a;
  };
  const typing = (a) => !!a && (a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable || (a.tagName === 'INPUT' && !['button', 'checkbox', 'radio', 'submit', 'reset', 'range', 'color', 'file', 'image'].includes(a.type)));
  const keyCaptured = (a) => {
    for (let cur = a; cur;) {
      if (typeof cur.closest === 'function' && cur.closest('[data-kriya-keys="capture"], .xterm')) return true;
      const root = typeof cur.getRootNode === 'function' ? cur.getRootNode() : null;
      cur = root && root.host ? root.host : null;
    }
    return false;
  };
  const control = (a) => !!a && (/^(BUTTON|INPUT|SUMMARY|AUDIO|VIDEO)$/.test(a.tagName) || (a.tagName === 'A' && a.hasAttribute('href')) || /^(button|link|menuitem|menuitemcheckbox|menuitemradio|tab|checkbox|radio|option|switch|treeitem)$/.test(a.getAttribute('role') || ''));
  function clickerKey(e) {
    if (!e.isTrusted || !e.key) return;
    if (e.type === 'keydown' && (keyCaptured(e.target) || keyCaptured(focused()))) {
      if (e.key === 'Escape' && e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        if (!e.repeat) window.parent.postMessage({ upa: 'keys-exit' }, '*');
      }
      return;
    }
    if ((e.ctrlKey || e.altKey || e.metaKey) && e.type === 'keydown') {
      if (e.isComposing || !comboHit(e) || typing(focused())) return;
      e.preventDefault();
      if (!e.repeat) window.parent.postMessage({ upa: 'clicker-key', key: e.key, code: e.code, up: false, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey }, '*');
      return;
    }
    if (!clickerKeys) return;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const up = e.type === 'keyup';
    if (up) {
      if (!handed.delete(k)) return;
    } else {
      if (e.ctrlKey || e.altKey || e.metaKey || e.isComposing || !clickerKeys.has(k)) return;
      const a = focused();
      if ((k.length === 1 || SHARED.has(k)) && typing(a) && !anywhere.has(k)) return;
      if (k === 'Enter' && control(a) && Date.now() - lastTab > 450) return;
      if (k === 'Tab') lastTab = Date.now();
      handed.add(k);
    }
    e.preventDefault();
    if (e.repeat) return;
    window.parent.postMessage({ upa: 'clicker-key', key: e.key, code: e.code, up, shiftKey: e.shiftKey }, '*');
  }
  if (embedded) {
    addEventListener('keydown', clickerKey, true);
    addEventListener('keyup', clickerKey, true);
    addEventListener('message', (e) => {
      const d = e.data;
      if (e.source !== window.parent || !d || d.upa !== 'clicker-keys' || !Array.isArray(d.keys)) return;
      const keys = d.keys.filter((k) => typeof k === 'string' && k && k.length <= 30).slice(0, 40);
      clickerKeys = keys.length ? new Set(keys.map((k) => (k.length === 1 ? k.toLowerCase() : k))) : null;
      anywhere = new Set((Array.isArray(d.anywhere) ? d.anywhere : []).filter((k) => k === 'Escape'));
      combos = (Array.isArray(d.combos) ? d.combos : []).filter((c) => c && typeof c.key === 'string' && c.key && c.key.length <= 24 && (c.ctrl === true || c.alt === true || c.meta === true)).slice(0, 20);
    });
    window.parent.postMessage({ upa: 'clicker-hello' }, '*');
  }
  const listeners = [];
  const dataListeners = [];
  let state = null;
  let item = null;
  let unsent = null; // what a tool's page said of itself before it had an item

  let shown = null; // what the page was last told, or said itself: only what differs from it is news after a sleep
  const sign = (s) => canon([s, item?.approval?.id, item?.approval?.status]);
  const emit = () => {
    if (listeners.length) toldAt = performance.now();
    shown = { state: plain(state), sign: sign(state) };
    emitting++;
    for (const f of listeners) {
      try {
        f(state, item);
      } catch (e) {
        console.error('UPA.onState listener failed', e);
      }
    }
    emitting--;
  };

  // ---- every state a page sends comes back to it ----
  // `known` is what the server has, as far as it is known here; `under` are this page's own changes whose echo has not
  // come yet. The page is always shown both together: an echo of its last but one change never takes the last one back.
  // Both are the bridge's own copies: a page may change the object it was given and send that.
  let known = null;
  let under = [];
  const plain = (v) => JSON.parse(JSON.stringify(v ?? {}));
  const canon = (v) => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
  const put = (s, c) => (c.replace ? c.patch : { ...s, ...c.patch });
  const view = () => under.reduce(put, known ?? {});
  const same = (s, c) => (c.replace ? canon(s) === canon(c.patch) : Object.keys(c.patch).every((k) => canon(s[k]) === canon(c.patch[k])));
  const refresh = () => (state = plain(view()));

  // A page that answers a state with a state (from UPA.onState, or a longer way round over its own data) keeps two quick
  // changes going round for ever. What it sends within ANSWER ms of being told something, without the person having done
  // anything in between, is an answer; the same state as an answer more than ROUNDS times is a page going round. It is
  // stopped then, and shown once more what was chosen last. What the person does, and ever new states, are never stopped.
  const ANSWER = 800;
  const ROUNDS = 3;
  const FEW = 24; // a circle has no more states than this
  const QUIET = 3000; // so long without an answer: it is over
  const FRESH = 10_000; // a choice older than this is not brought back
  const LATE = 1500; // so long after a choice, an answer that brings back an earlier one is late, not meant
  let emitting = 0;
  let toldAt = -Infinity; // the page was last told something: a state, or that its data changed
  let touchedAt = -Infinity; // the person last pressed something
  let hand = false; // what runs now comes straight from something the person did
  let pickedAt = 0; // the press that made the choice below
  let chosen = null; // { patch, replace, at }: what the person, or the assistant, chose last
  const picks = new Set(); // the states chosen lately, by their sum, the last one at the end
  const recent = new Set(); // the latest states, by their sum
  const rounds = new Map(); // state, by its sum → how often it was an answer
  let answeredAt = -Infinity;
  let stopped = false;
  let warned = false;
  let settles = 0;
  let settleBy = 0;
  let settleTimer = null;
  const trim = (m, n) => m.size > n && m.delete(m.keys().next().value);
  const last = (set, sum) => (set.delete(sum), set.add(sum), trim(set, 40));
  const saw = (sum) => last(recent, sum);
  /** Is it what was chosen before the last choice, just after that one? */
  const overtaken = (sum) => !!chosen && performance.now() - chosen.at < LATE && picks.has(sum) && [...picks].at(-1) !== sum;
  const afresh = () => (rounds.clear(), (stopped = false), (settles = 0));
  const PRESS = ['pointerdown', 'pointerup', 'touchmove', 'keydown', 'beforeinput', 'input', 'change', 'wheel', 'drop'];
  for (const type of [...PRESS, 'click', 'keyup', 'pointermove', 'pointerover', 'mousemove', 'mouseover', 'dragover', 'submit'])
    addEventListener(type, (e) => {
      if (!e.isTrusted) return;
      if (!hand) (hand = true), setTimeout(() => (hand = false));
      if (PRESS.includes(type) || (type === 'pointermove' && e.buttons)) (touchedAt = performance.now()), afresh();
    }, { capture: true, passive: true });

  function choose(c, sum) {
    const at = performance.now();
    last(picks, sum);
    chosen = c.replace || !chosen || at - chosen.at > FRESH ? { ...c, at } : { patch: { ...chosen.patch, ...c.patch }, replace: chosen.replace, at };
  }
  /** May this change go out? Not when the page is only going round. */
  function goes(c) {
    const now = performance.now();
    const sum = sumOf(canon(put(view(), c)));
    saw(sum);
    // The person's: straight from what they did, or the first thing said after it (once something was saved or typed out).
    if (!emitting && (hand || (pickedAt !== touchedAt && (touchedAt > toldAt || now - touchedAt < ANSWER)))) return (pickedAt = touchedAt), choose(c, sum), (c.picked = true);
    if (overtaken(sum)) return stop();
    if (!emitting && (touchedAt > toldAt || now - toldAt > ANSWER)) return true;
    if (now - answeredAt > QUIET) afresh();
    answeredAt = now;
    const n = (rounds.get(sum) ?? 0) + 1;
    rounds.set(sum, n);
    trim(rounds, FEW);
    if (n <= ROUNDS && !(stopped && n > 1)) return true;
    return stop();
  }
  function stop() {
    stopped = true;
    if (!warned) (warned = true), console.warn('UPA: this page answers a state with a state and went round between the same few; it was stopped. UPA.onState should only draw: no UPA.setState in it, nor in what it calls.');
    settle();
    return false;
  }
  /** Once it is quiet: what was chosen last is what the server has and what the page shows. */
  function settle() {
    const now = performance.now();
    if (!settleTimer) settleBy = now + 1000;
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      settleTimer = null;
      if (settles++ >= 4) return;
      if (chosen && performance.now() - chosen.at < FRESH && !same(view(), chosen)) void transmit({ patch: chosen.patch, replace: chosen.replace }).catch(() => {});
      refresh();
      emit();
    }, Math.max(0, Math.min(300, settleBy - now)));
  }
  /** The page shows this already: it said so. */
  const says = (c) => {
    const s = put(shown?.state ?? {}, c);
    shown = { state: s, sign: sign(s) };
  };
  // Not sent, for there was no connection: { patch, replace, picked, at, base: what the server had then }. Sent when it is back.
  let unsaved = null;
  function keepFor(c) {
    const was = unsaved && !c.replace ? unsaved : null;
    unsaved = { patch: { ...was?.patch, ...c.patch }, replace: !!(c.replace || was?.replace), picked: c.picked || was?.picked, at: Date.now(), base: was?.base ?? plain(known) };
  }
  async function transmit({ patch, replace, picked }) {
    const c = { patch, replace };
    under.push(c);
    if (known) refresh();
    const drop = () => under.includes(c) && under.splice(0, under.indexOf(c) + 1);
    let j;
    try {
      j = await call(`/api/canvas/${itemId}/state`, { state: patch, replace: !!replace, ...(picked ? { picked } : {}) });
    } catch (e) {
      under = under.filter((x) => x !== c);
      if (known) refresh();
      if (offline(e)) keepFor({ patch, replace, picked });
      throw e;
    }
    pushes++;
    if (unsaved) for (const k of Object.keys(patch)) delete unsaved.patch[k]; // this is newer
    if (unsaved && (replace || (!unsaved.replace && !Object.keys(unsaved.patch).length))) unsaved = null;
    if (under.includes(c)) {
      known = j.state;
      // Its echo should be here any moment; should it never come, this answer was the news.
      setTimeout(() => {
        const before = canon(view());
        if (drop() && canon(view()) !== before) refresh(), emit();
      }, 3000);
    }
    return refresh();
  }
  // canvas_check tries the page with two quick states (server/livecheck.ts). From then on nothing it sends leaves the page:
  // it comes back as Kriya would send it, and nothing here lets it settle.
  let trial = null; // { sent, echo }
  const told = (s) => ((known = plain(s)), (under = []), refresh(), emit());
  function tried(c) {
    trial.sent++;
    const next = plain(put(view(), c));
    (known = next), (under = []), refresh();
    setTimeout(() => trial.echo && told(next), 300);
    return state;
  }
  /** A state came: this page's own change back, or somebody else's. */
  function pushed(s, from, picked) {
    if (trial) return;
    pushes++;
    known = s || {};
    const i = under.findIndex((c) => same(known, c));
    if (i >= 0) under.splice(0, i + 1);
    const sum = sumOf(canon(known));
    // The assistant's choice, or the person's in another window: it is the last one here too.
    const theirs = from === 'agent' || (i < 0 && picked && !under.length);
    if (theirs) afresh(), (chosen = null), choose({ patch: known, replace: true }, sum);
    else if (i < 0 && !recent.has(sum)) chosen = null; // something new since
    saw(sum);
    refresh();
    emit();
    // Another window of the same page was still answering when this one had its last choice.
    if (chosen && !same(view(), chosen) && (stopped || (i < 0 && !theirs && overtaken(sum) && performance.now() - chosen.at < ANSWER))) settle();
  }

  /** No answer of the server's about it: the connection, a restart, or this page's token (the panel makes it good again). */
  const offline = (e) => e?.status === undefined || e.status === 401 || e.status >= 500;
  async function call(path, body, signal) {
    const r = await nativeFetch(withToken(path), { signal, method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || `HTTP ${r.status}`), { status: r.status });
    return j;
  }

  // The state also comes pushed (from the panel, the item's event stream) and from setState: an answer asked for
  // before one of those is older than it, however late it arrives, and must not take the state back. Nor does an
  // earlier ask's answer replace a later one's.
  let asks = 0;
  let pushes = 0;
  async function load() {
    if (!itemId) {
      // A tool opened by itself (the OS view's dock): it has no item until the assistant asks for one.
      if (/^\/tools\//.test(pagePath) && state === null) (known = {}), refresh(), emit();
      return;
    }
    const ask = ++asks;
    const push = pushes;
    const j = await call(`/api/canvas/${itemId}`);
    if (ask !== asks) return;
    item = j;
    if (push === pushes) (known = j.state || {}), refresh();
    emit();
  }

  // ---- back after a sleep, a lost connection or the browser's cache ----
  // What was said meanwhile did not come here and nobody says it again. So the page asks what the state is now, and is told
  // once, only when that is not what it shows. What the person chose here without a connection is sent first, unless
  // Kriya or another device changed the same thing later. While they type, it waits.
  let catching = false;
  let more = false; // asked for again meanwhile
  async function catchUp() {
    if (!itemId || trial) return;
    if (catching) return void (more = true);
    catching = true;
    for (let n = 0; n < 6; n++) {
      more = false;
      try {
        await askNow();
        if (!more) break;
      } catch (e) {
        if (!offline(e)) break; // the item is gone
        await wait(Math.min(500 * 2 ** n, 8000));
      }
    }
    catching = false;
    tellNews();
  }
  async function askNow() {
    const [id, ask, push] = [itemId, ++asks, pushes];
    const j = await call(`/api/canvas/${id}`, undefined, AbortSignal.timeout(8000));
    if (id !== itemId || ask !== asks) return void (more = true); // overtaken by another ask
    item = j;
    if (push === pushes) {
      const now = j.state || {};
      if (canon(now) !== canon(known) && !under.length && !(chosen && same(now, chosen))) chosen = null; // something new since
      (known = now), saw(sumOf(canon(now)));
      refresh();
    }
    const c = unsaved;
    if (!c) return;
    unsaved = null;
    const later = Date.parse(j.updatedAt) > c.at;
    const taken = (k) => later && canon(known[k]) !== canon(c.base[k]);
    if (c.replace ? later && canon(known) !== canon(c.base) : false) return;
    const patch = c.replace ? c.patch : Object.fromEntries(Object.entries(c.patch).filter(([k]) => !taken(k)));
    if (same(view(), { patch, replace: c.replace })) return;
    try {
      await transmit({ patch, replace: c.replace, picked: c.picked });
    } catch (e) {
      if (unsaved) (unsaved.at = c.at), (unsaved.base = c.base);
      throw e;
    }
  }
  let telling = null;
  function tellNews() {
    if (telling || unsaved || !shown || sign(state) === shown.sign) return; // (unsaved: still no connection, what is chosen here stays)
    if (!inHand()) return emit();
    telling = setTimeout(() => ((telling = null), tellNews()), 400);
  }
  /** Is the person in the middle of something a new state could take away: a finger down, or words not kept yet? */
  function inHand() {
    if (writing || down) return true;
    const f = focused();
    if (typing(f) && f.tagName !== 'SELECT' && (Date.now() - pressedAt < 1500 || !!(f.value ?? f.textContent))) return true;
    return busyWords((x) => x.form || x.tagName === 'TEXTAREA' || x.isContentEditable);
  }

  // ---- Point & say ----

  const viewport = () => ({
    w: innerWidth,
    h: innerHeight,
    sx: Math.round(scrollX),
    sy: Math.round(scrollY),
    dpr: devicePixelRatio || 1,
    dark: matchMedia('(prefers-color-scheme: dark)').matches,
  });
  const ATTRS = ['role', 'aria-label', 'href', 'src', 'alt', 'title', 'name', 'type', 'placeholder'];
  function cssPath(el) {
    const parts = [];
    while (el && el.nodeType === 1 && parts.length < 5) {
      if (el.id) {
        parts.unshift(`#${CSS.escape(el.id)}`);
        break;
      }
      let s = el.tagName.toLowerCase();
      const cls = [...el.classList].filter((c) => /^[A-Za-z_-][\w-]*$/.test(c)).slice(0, 2);
      if (cls.length) s += cls.map((c) => `.${c}`).join('');
      const p = el.parentElement;
      if (p) {
        const same = [...p.children].filter((x) => x.tagName === el.tagName);
        if (same.length > 1) s += `:nth-of-type(${same.indexOf(el) + 1})`;
      }
      parts.unshift(s);
      if (el === document.body) break;
      el = p;
    }
    return parts.join(' > ');
  }
  /** A field for a password, a code or a card: what is in it is never told, also while the page shows it in clear. */
  const SECRET = /pass(?:word|code|phrase|wd)?\b|secret|token|api[\s_-]?key|private[\s_-]?key|\b(?:otp|pin|cvc|cvv|2fa)\b/i;
  const wasSecret = new WeakSet(); // it was a password field once
  const secret = (el) => {
    if (!el.matches?.('input, textarea')) return false;
    if (el.type === 'password') wasSecret.add(el);
    const words = ['name', 'id', 'aria-label', 'placeholder', 'data-private'].map((a) => el.getAttribute(a) ?? '').join(' ');
    return wasSecret.has(el) || el.hasAttribute('data-private') || /(?:password|one-time-code|\bcc-)/.test(el.autocomplete) || SECRET.test(words.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' '));
  };
  const masked = (v) => '•'.repeat(Math.min(10, v.length));
  if (embedded) addEventListener('focusin', (e) => void secret(e.target), true); // seen as one before its page shows it
  function describe(el) {
    if (!el || el.nodeType !== 1) return null;
    const r = el.getBoundingClientRect();
    const attrs = {};
    for (const a of ATTRS) {
      const v = el.getAttribute(a);
      if (v) attrs[a] = v.slice(0, 160);
    }
    if ('value' in el && typeof el.value === 'string' && el.value && el.type !== 'hidden' && !secret(el)) attrs.value = el.value.slice(0, 80);
    return {
      tag: el.tagName.toLowerCase(),
      id: el.id || null,
      classes: [...el.classList].slice(0, 4),
      path: cssPath(el),
      text: (el.innerText ?? el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 140),
      rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
      attrs,
    };
  }
  /** A pin: the element under it. A box: the smallest element around it, and the top-level elements inside it. */
  const held = new Map(); // a pin's key → the element under it
  function probe(p) {
    const r = beneath(p);
    if (typeof p.key === 'string' && r.on) held.set(p.key, r.on);
    delete r.on;
    return r;
  }
  function beneath(p) {
    if (!p.box) {
      const on = document.elementFromPoint(p.x, p.y);
      return { on, el: describe(on), inside: [] };
    }
    const b = p.box;
    const fits = (r) => r.left >= b.x - 2 && r.top >= b.y - 2 && r.right <= b.x + b.w + 2 && r.bottom <= b.y + b.h + 2;
    let el = document.elementFromPoint(b.x + b.w / 2, b.y + b.h / 2);
    while (el && el.parentElement && el !== document.body) {
      const r = el.getBoundingClientRect();
      if (r.left <= b.x + 4 && r.top <= b.y + 4 && r.right >= b.x + b.w - 4 && r.bottom >= b.y + b.h - 4) break;
      el = el.parentElement;
    }
    const all = [...document.body.querySelectorAll('*')].slice(0, 4000).filter((x) => {
      const r = x.getBoundingClientRect();
      return r.width * r.height > 64 && fits(r) && getComputedStyle(x).visibility !== 'hidden';
    });
    const inside = all.filter((x) => !all.some((y) => y !== x && y.contains(x))).slice(0, 8).map(describe);
    return { on: el, el: describe(el), inside };
  }
  /** Is this spot on the screen, or scrolled out of a part of the page? */
  function inView(el, x, y) {
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return false;
    for (let up = el; up && up !== document.body && up !== document.documentElement; up = up.parentElement) {
      if (/^visible( visible)?$/.test(getComputedStyle(up).overflow)) continue;
      const r = up.getBoundingClientRect();
      if (x < r.left - 1 || y < r.top - 1 || x > r.right + 1 || y > r.bottom + 1) return false;
    }
    return true;
  }
  const heldEl = (k) => {
    const el = held.get(k?.key);
    if (el?.isConnected) return el;
    try {
      return typeof k?.path === 'string' && k.path ? document.querySelector(k.path) : null;
    } catch {
      return null;
    }
  };
  function placed(k) {
    const el = heldEl(k);
    const r = el?.getBoundingClientRect();
    if (!r || r.width + r.height <= 0) return null;
    const [fx, fy] = Array.isArray(k.at) ? k.at : [r.width / 2, r.height / 2];
    return { x: r.left, y: r.top, w: r.width, h: r.height, seen: inView(el, r.left + Math.min(fx, r.width), r.top + Math.min(fy, r.height)) };
  }
  let kept = [];
  const scrolled = () => [document.scrollingElement, ...document.querySelectorAll('*')].filter((e) => e && (e.scrollTop || e.scrollLeft)).map((e) => ({ e, x: e.scrollLeft, y: e.scrollTop }));
  function putScroll() {
    for (const { e } of scrolled()) if (!kept.some((k) => k.e === e)) e.scrollTo({ left: 0, top: 0, behavior: 'instant' });
    for (const k of kept) k.e.scrollTo({ left: k.x, top: k.y, behavior: 'instant' });
  }
  /** What moves when the wheel turns over this spot: the nearest part that still can, else the page. */
  let latched = null; // what the finger that is still down began to scroll
  function scrollAt(x, y, dx, dy, same) {
    if (same && latched?.isConnected) return latched.scrollBy({ left: dx, top: dy, behavior: 'instant' });
    const can = (e) => {
      const st = getComputedStyle(e);
      const go = (o, max, at, d) => d && /^(auto|scroll|overlay)$/.test(o) && max > 1 && (d > 0 ? at < max - 1 : at > 1);
      return go(st.overflowY, e.scrollHeight - e.clientHeight, e.scrollTop, dy) || go(st.overflowX, e.scrollWidth - e.clientWidth, e.scrollLeft, dx);
    };
    let e = document.elementFromPoint(x, y);
    while (e && e !== document.body && e !== document.documentElement && !can(e)) e = e.parentElement;
    latched = e && e !== document.body && e !== document.documentElement ? e : document.scrollingElement;
    latched.scrollBy({ left: dx, top: dy, behavior: 'instant' });
  }
  /** The DOM as shown now, for the server's headless render: no scripts, canvases as images, form values kept. */
  function snapshot() {
    const live = [...document.documentElement.querySelectorAll('*')];
    const root = document.documentElement.cloneNode(true);
    const copy = [...root.querySelectorAll('*')];
    live.forEach((el, i) => {
      const c = copy[i];
      if (!c) return;
      if (el.scrollTop || el.scrollLeft) c.setAttribute('data-upa-scroll', `${Math.round(el.scrollTop)},${Math.round(el.scrollLeft)}`);
      if (el.tagName === 'CANVAS') {
        try {
          const img = document.createElement('img');
          for (const a of el.attributes) img.setAttribute(a.name, a.value);
          const r = el.getBoundingClientRect();
          img.style.width = `${r.width}px`;
          img.style.height = `${r.height}px`;
          img.src = el.toDataURL('image/png');
          c.replaceWith(img);
        } catch {}
      } else if (el.tagName === 'INPUT') {
        if (el.type === 'checkbox' || el.type === 'radio') el.checked ? c.setAttribute('checked', '') : c.removeAttribute('checked');
        else if (el.type === 'hidden') c.removeAttribute('value');
        else if (el.type !== 'file') c.setAttribute('value', secret(el) ? masked(el.value) : el.value);
      } else if (el.tagName === 'TEXTAREA') c.textContent = secret(el) ? masked(el.value) : el.value;
      else if (el.tagName === 'SELECT') [...c.options].forEach((o, j) => (el.options[j]?.selected ? o.setAttribute('selected', '') : o.removeAttribute('selected')));
      else if (el.tagName === 'DETAILS' && el.open) c.setAttribute('open', '');
      else if (el.tagName === 'STYLE' && el.sheet) {
        // Rules added from script (CSS-in-JS) are only in the CSSOM.
        try {
          c.textContent = [...el.sheet.cssRules].map((r) => r.cssText).join('\n');
        } catch {}
      }
    });
    for (const s of root.querySelectorAll('script, noscript')) s.remove();
    for (const el of root.querySelectorAll('*')) for (const a of [...el.attributes]) if (/^on/i.test(a.name)) el.removeAttribute(a.name);
    const extra = (document.adoptedStyleSheets ?? []).map((sh) => {
      try {
        return [...sh.cssRules].map((r) => r.cssText).join('\n');
      } catch {
        return '';
      }
    });
    if (extra.length) {
      const st = document.createElement('style');
      st.textContent = extra.join('\n');
      (root.querySelector('head') ?? root).append(st);
    }
    return `<!doctype html>\n${root.outerHTML}`;
  }
  /** A page up or down (the clicker in review mode, for pages the panel can't reach itself): web/pagescroll.js's twin. */
  let going = null; // { el, to, at }: where the last page scroll is headed (quick presses add up)
  /** The element the page scrolls with: the document, else its largest scrollable element (web/pagescroll.js). */
  function scroller() {
    const se = document.scrollingElement || document.documentElement;
    const hidden = (el) => el && getComputedStyle(el).overflowY === 'hidden';
    let el = se;
    if (!(se.scrollHeight - se.clientHeight > 2 && !hidden(document.documentElement) && !hidden(document.body))) {
      let area = 0;
      for (const x of [...document.body.querySelectorAll('*')].slice(0, 5000)) {
        if (x.scrollHeight - x.clientHeight <= 2 || !/^(auto|scroll|overlay)$/.test(getComputedStyle(x).overflowY)) continue;
        const a = x.clientWidth * x.clientHeight;
        if (a > area) (el = x), (area = a);
      }
    }
    return el;
  }
  // The gamepad's analog scroll asks ~60 times a second: the scroller found once a second is enough.
  let pxScroller = null;
  function scrollPx(px) {
    if (!pxScroller || Date.now() - pxScroller.at > 1000 || !pxScroller.el.isConnected) pxScroller = { el: scroller(), at: Date.now() };
    pxScroller.el.scrollBy({ top: px, behavior: 'instant' });
  }
  function scrollPage(dir, frac) {
    const f = typeof frac === 'number' && frac > 0 && frac <= 1 ? frac : 0.8;
    const el = scroller();
    const max = el.scrollHeight - el.clientHeight;
    const top = going && going.el === el && Date.now() - going.at < 600 ? going.to : el.scrollTop;
    if (max <= 2 || (dir > 0 && top >= max - 2) || (dir < 0 && top <= 2)) return 'end';
    const to = Math.max(0, Math.min(max, top + dir * Math.round(el.clientHeight * f)));
    going = { el, to, at: Date.now() };
    el.scrollTo({ top: to, behavior: 'smooth' });
    return 'scrolled';
  }
  // Only the window this page is shown in (the panel) may ask.
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d || typeof d.upa !== 'string' || window.parent === window || e.source !== window.parent) return;
    const reply = (msg) => e.source.postMessage({ ...msg, id: d.id }, e.origin === 'null' ? '*' : e.origin);
    try {
      if (d.upa === 'probe' && Array.isArray(d.points)) reply({ upa: 'probe:result', results: d.points.slice(0, 40).map(probe), viewport: viewport() });
      else if (d.upa === 'locate' && Array.isArray(d.keys)) reply({ upa: 'locate:result', rects: d.keys.slice(0, 40).map(placed), viewport: viewport() });
      else if (d.upa === 'show') heldEl(d)?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }), requestAnimationFrame(() => reply({ upa: 'show:result', viewport: viewport() }));
      else if (d.upa === 'keep') (kept = scrolled()), reply({ upa: 'keep:result' });
      else if (d.upa === 'back') putScroll(), reply({ upa: 'back:result' });
      else if (d.upa === 'locate' && Array.isArray(d.paths))
        reply({
          upa: 'locate:result',
          rects: d.paths.slice(0, 40).map((sel) => {
            try {
              const r = typeof sel === 'string' && sel ? document.querySelector(sel)?.getBoundingClientRect() : null;
              return r && r.width + r.height > 0 ? { x: r.left, y: r.top, w: r.width, h: r.height } : null;
            } catch {
              return null;
            }
          }),
          viewport: viewport(),
        });
      else if (d.upa === 'snapshot') reply({ upa: 'snapshot:result', html: snapshot(), path: pagePath + location.search, viewport: viewport() });
      else if (d.upa === 'scroll' && typeof d.px === 'number' && Number.isFinite(d.px)) scrollPx(Math.max(-2000, Math.min(2000, d.px)));
      else if (d.upa === 'scroll' && (d.page === 1 || d.page === -1)) reply({ upa: 'scroll:result', end: scrollPage(d.page, d.frac) === 'end', viewport: viewport() });
      else if (d.upa === 'scroll') {
        if (Number.isFinite(d.x) && Number.isFinite(d.y)) scrollAt(d.x, d.y, Number(d.dx) || 0, Number(d.dy) || 0, d.same === true);
        else scrollBy(Number(d.dx) || 0, Number(d.dy) || 0);
        requestAnimationFrame(() => reply({ upa: 'scroll:result', viewport: viewport() }));
      }
    } catch (err) {
      reply({ upa: `${d.upa}:result`, error: String(err?.message ?? err) });
    }
  });

  window.addEventListener('message', (e) => {
    const d = e.data;
    // The panel hands this page its canvas token (a fresh one replaces it for the calls).
    if (d && d.upa === 'canvas-token' && embedded && e.source === window.parent && typeof d.token === 'string' && /^[\w-]{32}$/.test(d.token)) return void ((token = d.token), (panelOrigin = /^https?:\/\//.test(e.origin) ? e.origin : panelOrigin));
    if (!d || d.itemId !== itemId) return;
    if (d.upa === 'state') {
      pushed(d.state, d.from, d.picked);
    } else if (d.upa === 'item') {
      load().catch(() => {});
    }
  });

  // Opened on its own (not inside the control panel): follow its item's own event stream (canvasorigin.ts).
  if (!embedded && token && (itemId || /^\/tools\//.test(pagePath))) {
    const had = follows;
    let es = new EventSource(`/_c/${token}/_upa/events`);
    follows = had; // this one is the bridge's
    let first = true;
    const onopen = () => (first ? (first = false) : dataNews({ why: 'again' }));
    const onmessage = (ev) => {
      const e = JSON.parse(ev.data);
      if (e.type === 'app.data') return dataNews(e);
      if (!itemId) return;
      if (e.type === 'canvas.state' && e.itemId === itemId) {
        pushed(e.state, e.from, e.picked);
      } else if (e.type === 'canvas' || e.type === 'approval') load().catch(() => {});
    };
    Object.assign(es, { onopen, onmessage });
    const back = () => {
      if (faking || document.visibilityState !== 'visible') return;
      if (es.readyState !== EventSource.CLOSED) return dataNews({ why: 'again' });
      const f = follows;
      es = Object.assign(new EventSource(`/_c/${token}/_upa/events`), { onopen, onmessage });
      follows = f;
    };
    document.addEventListener('visibilitychange', back);
    addEventListener('pageshow', (e) => e.persisted && back());
  }

  /** The assistant reached this tool's page: from now on it is this item, with the state both have. */
  async function adopt(id) {
    if (id === itemId) return;
    itemId = id;
    const mine = unsent ?? (state && Object.keys(state).length ? state : null);
    unsent = null;
    pushes++;
    const j = await call(`/api/canvas/${id}`);
    if (itemId !== id) return;
    item = j;
    known = { ...mine, ...j.state };
    refresh();
    if (mine && Object.keys(mine).some((k) => !(k in (j.state ?? {})))) await call(`/api/canvas/${id}/state`, { state: known }).catch(() => {});
    emit();
  }

  // ---- the app's data changed ----
  // A page with UPA.onData loads it again itself. One without (made before there was that) is looked after: what it had
  // read is read again here, and only if something is different it is told the way every page knows, the focus coming
  // back to it, for many load again then. One that does not is loaded anew by the panel, behind what is shown, and put
  // where it was. Never while the person types, has something unsaved or a dialog open: then when that is over.
  const typed = new Map(); // field → what was in it before
  addEventListener('beforeinput', (e) => {
    const el = e.composedPath()[0];
    const f = el?.closest?.('input, textarea') ?? el?.closest?.('[contenteditable]') ?? null;
    if (e.isTrusted && f && !typed.has(f)) typed.set(f, f.value ?? f.textContent);
  }, true);
  addEventListener('input', (e) => {
    const f = e.composedPath()[0];
    if (e.isTrusted && /^(SELECT|INPUT)$/.test(f?.tagName ?? '') && /^(select-one|select-multiple|checkbox|radio|range|date|time|color|file|number)$/.test(f.type) && f.form && !typed.has(f)) typed.set(f, null);
    pressedAt = Date.now();
  }, true);
  const settled = (form) => { for (const f of typed.keys()) if (f.form === form) typed.delete(f); };
  addEventListener('submit', (e) => setTimeout(settled, 0, e.target), true);
  addEventListener('reset', (e) => setTimeout(settled, 0, e.target), true);
  let pressedAt = 0;
  let down = false;
  addEventListener('keydown', () => (pressedAt = Date.now()), true);
  addEventListener('pointerdown', () => (down = true), true);
  for (const t of ['pointerup', 'pointercancel', 'dragend']) addEventListener(t, () => (down = false), true);
  /** Something typed and not kept, in one of the fields `of`? */
  function busyWords(of) {
    for (const [f, was] of typed) {
      const now = f.value ?? f.textContent;
      if (!f.isConnected || (was !== null && (now === was || !now))) typed.delete(f);
      else if (of(f)) return true;
    }
    return false;
  }
  const seen = (el) => !!el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
  function busy() {
    if (writing || down || document.fullscreenElement || busyWords(() => true)) return true;
    const a = focused();
    if (typing(a) && (Date.now() - pressedAt < 1500 || (a.tagName !== 'SELECT' && !!(a.value ?? a.textContent)))) return true;
    if ([...document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]')].some(seen)) return true;
    try {
      if (document.querySelector('[popover]:popover-open')) return true;
    } catch {}
    return [...document.querySelectorAll('audio, video')].some((m) => !m.paused && !m.ended);
  }
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  /** What it had read and would read differently now. The answers are kept only as sums. */
  async function different(baseline) {
    const list = reads.size ? [...reads.keys()] : [location.href];
    const out = [];
    await Promise.all(list.map(async (url) => {
      try {
        const r = await nativeFetch(url, { cache: 'no-store', signal: AbortSignal.timeout(6000) });
        if (!r.ok || !TEXT.test(r.headers.get('content-type') ?? '')) return;
        const sum = sumOf(await r.text());
        const had = reads.get(url);
        if (!had && url !== location.href) return;
        if (!had) reads.set(url, { n: 0, sum: null });
        if (baseline || !had) reads.get(url).sum = sum;
        else if (had.sum !== sum) out.push({ url, n: had.n });
      } catch {}
    }));
    return out;
  }
  const pathOf = (el) => (el && el !== document.body ? cssPath(el) : null);
  const inner = () => [...document.body.querySelectorAll('*')].slice(0, 4000).filter((e) => e.scrollTop || e.scrollLeft).slice(0, 20).map((e) => [cssPath(e), e.scrollTop, e.scrollLeft]);
  let later = null;
  let looking = null;
  let once = false; // again when this look is over
  let faking = false; // the page is told as if it came back: it did not
  async function look() {
    if (looking) return void (once = true);
    looking = (async () => {
      const list = await different(false);
      if (!list.length) return;
      if (busy()) return void (later ??= setInterval(() => busy() || (clearInterval(later), (later = null), void look()), 400));
      faking = true;
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
      faking = false;
      const loaded = () => list.every((x) => (reads.get(x.url)?.n ?? 0) > x.n);
      for (const end = Date.now() + 500; !loaded() && Date.now() < end;) await wait(40);
      if (loaded()) return;
      if (busy()) return void (once = true);
      const keep = { x: scrollX, y: scrollY, inner: inner(), hash: location.hash, focus: document.hasFocus() ? pathOf(focused()) : null };
      if (embedded) return window.parent.postMessage({ upa: 'reload', keep }, '*');
      try {
        sessionStorage.setItem('upa.keep', JSON.stringify(keep));
      } catch {}
      location.reload();
    })();
    await looking.catch(() => {});
    looking = null;
    if (once) (once = false), setTimeout(look, 300);
  }
  /** Back where it was: as soon as the page is long enough again. */
  async function putBack(k) {
    for (const end = Date.now() + 1500; Date.now() < end; await wait(40)) {
      scrollTo(k.x || 0, k.y || 0);
      let all = Math.abs(scrollY - (k.y || 0)) < 2;
      for (const [path, top, left] of Array.isArray(k.inner) ? k.inner : []) {
        const el = document.querySelector(path);
        if (el) el.scrollTo(left, top);
        if (!el || Math.abs(el.scrollTop - top) > 1) all = false;
      }
      if (all && document.readyState === 'complete' && ![...reads.values()].some((r) => r.sum === null)) break;
    }
    if (k.focus) document.querySelector(k.focus)?.focus({ preventScroll: true });
  }
  function dataNews(d) {
    if (d.why === 'again') void catchUp();
    const own = d.page === pageId;
    if (dataListeners.length) {
      toldAt = performance.now();
      for (const f of dataListeners) {
        try {
          Promise.resolve(f({ own, again: d.why === 'again' })).catch((e) => console.error('UPA.onData listener failed', e));
        } catch (e) {
          console.error('UPA.onData listener failed', e);
        }
      }
    } else if (follows) return;
    else if (own) void different(true);
    else void look();
  }
  addEventListener('message', (e) => {
    const d = e.data;
    if (!embedded || e.source !== window.parent || !d) return;
    if (d.upa === 'data') dataNews(d);
    else if (d.upa === 'adopt' && /^[\w-]{1,40}$/.test(d.itemId)) void adopt(d.itemId).catch((x) => console.warn('UPA: could not take the item', x));
    else if (d.upa === 'refocus' && typeof d.at === 'string') document.hasFocus() && [null, document.body].includes(focused()) && document.querySelector(d.at)?.focus({ preventScroll: true }); // not when the person went elsewhere
    else if (d.upa === 'keep' && d.keep) void putBack(d.keep).catch(() => {}).then(() => window.parent.postMessage({ upa: 'kept' }, '*'));
  });
  if (!embedded) {
    try {
      const k = JSON.parse(sessionStorage.getItem('upa.keep') ?? 'null');
      sessionStorage.removeItem('upa.keep');
      if (k) addEventListener('load', () => void putBack(k), { once: true });
    } catch {}
  }

  window.UPA = {
    get itemId() {
      return itemId;
    },
    onData(f) {
      dataListeners.push(f);
    },
    /** f() once the person has just allowed the microphone and this page was loaded again for it: start what they asked for. */
    onMic(f) {
      if (micNow) (micNow = false), f();
      else micListeners.push(f);
    },
    /** For canvas_check (server/livecheck.ts): what this page listens to, what it says it shows, and a change to try it with. */
    get live() {
      return { onData: dataListeners.length > 0, state: listeners.length > 0, shown: { ...state }, tell: () => dataNews({ why: 'changed' }), trial: {
        start: (states) => ((trial = { sent: 0, echo: true }), states.forEach((s, i) => setTimeout(() => told({ ...view(), ...s }), i * 150))),
        sent: () => trial?.sent ?? 0,
        silence: () => void (trial.echo = false),
      } };
    },
    get state() {
      return state;
    },
    get item() {
      return item;
    },
    onState(f) {
      listeners.push(f);
      if (state !== null) f(state, item);
    },
    async setState(patch, opts = {}) {
      if (trial) return tried({ patch: plain(patch), replace: !!opts.replace });
      if (!itemId && /^\/tools\//.test(pagePath)) {
        unsent = opts.replace ? { ...patch } : { ...unsent, ...patch };
        known = plain(opts.replace ? patch : { ...state, ...patch });
        return refresh();
      }
      if (!itemId) throw new Error('not a canvas item');
      const c = { patch: plain(patch), replace: !!opts.replace };
      says(c);
      // Nothing would change: not sent. (Before the first answer it isn't known.)
      if (known && same(view(), c)) {
        if (hand && !emitting) (pickedAt = touchedAt), choose(c, sumOf(canon(view())));
        return state;
      }
      return goes(c) ? transmit(c) : state;
    },
    async send(text, opts = {}) {
      if (!itemId) throw new Error('not a canvas item');
      return call(`/api/canvas/${itemId}/send`, { text, data: opts.data, image: opts.image });
    },
    // The page asks; the user decides. Inside the panel it asks the panel, which shows its own sheet and decides only
    // on the user's tap there (web/app.js confirmDecision); the server takes no decision from a page itself
    // (server/panelauth.ts). Resolves with {id, status, comment}, rejects when the user cancels.
    async decide(decision, comment) {
      await load();
      const a = item && item.approval;
      if (!a || a.status !== 'pending') throw new Error('nothing is waiting for approval here');
      if (window.parent === window) throw new Error('approve it in the panel: a page opened on its own cannot decide');
      const rid = Math.random().toString(36).slice(2) + Date.now().toString(36);
      return new Promise((resolve, reject) => {
        const on = (e) => {
          const d = e.data;
          if (e.source !== window.parent || !d || d.upa !== 'decide:result' || d.rid !== rid) return;
          window.removeEventListener('message', on);
          if (d.error) reject(new Error(d.error));
          else resolve(d.approval);
        };
        window.addEventListener('message', on);
        window.parent.postMessage({ upa: 'decide', rid, decision, comment: comment || null }, '*');
      });
    },
    fileUrl(p) {
      return withToken(`/files?path=${encodeURIComponent(p)}`);
    },
    url: (u) => withToken(u),
    // A URL on the control panel's own origin (e.g. a stable /dl/ link, filelinks.ts): the origin the panel's token
    // message came from; opened on its own, this server's (the canvas origin sends /dl/ links on to the panel's port).
    panelUrl: (u) => new URL(u, panelOrigin || SERVER).href,
  };

  load().catch((e) => console.warn('UPA: could not load the item', e));
})();
