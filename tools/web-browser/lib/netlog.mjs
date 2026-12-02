// Network capture for a browser session (browser_network): the CDP Network domain of the session's tab, kept in this
// process's memory only (never written to disk except by an export). Everything that leaves this module is redacted:
// cookies, authorization headers, CSRF and other tokens, and every place their values show up again (a CSRF token in
// the page's HTML, a bearer token in a JSON body, a session id in a URL). docs/NETWORK-CAPTURE.md.

export const MASK = '[REDACTED]';
const MAX_ENTRIES = 1000;
const MAX_BODY = 512 * 1024; // what we keep of one response body in memory
const MIN_SECRET = 6; // shorter values are not swept (too likely to match ordinary text)

// Header names whose values are credentials, and body/query keys whose values are.
const SECRET_HEADER = /^(cookie|set-cookie|authorization|proxy-authorization|www-authenticate)$|token|secret|auth|session|csrf|xsrf|api[-_]?key|signature|password|passwd|credential|ticket|nonce/i;
export const SECRET_KEY = /pass(word|wd|phrase)?$|^pass|secret|token|^auth|authori[sz]ation|session|^sid$|csrf|xsrf|api[-_]?key|apikey|cookie|signature|^sig$|otp|^pin$|credential|private[-_]?key|refresh|bearer|jwt|ticket|nonce/i;
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const STATIC = /\.(js|mjs|css|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|map)(\?|$)/i;

const lowerKeys = (h) => Object.fromEntries(Object.entries(h ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
const typeOf = (t) => String(t || 'other').toLowerCase();

// ---------------------------------------------------------------- redaction (pure)

/** The secret values in one raw entry: cookie and set-cookie values, authorization tokens, secret-named headers,
 *  secret-named query and body fields. The sweep then removes them wherever else they appear. */
export function secretsOf(e) {
  const out = new Set();
  const add = (v) => { v = String(v ?? '').trim(); if (v.length >= MIN_SECRET && v !== MASK) out.add(v); };
  for (const h of [e.reqHeaders, e.resHeaders]) {
    for (const [k, v] of Object.entries(lowerKeys(h))) {
      if (k === 'cookie') for (const part of v.split(/;\s*/)) add(part.slice(part.indexOf('=') + 1));
      else if (k === 'set-cookie') for (const line of v.split('\n')) add(line.split(';')[0].slice(line.indexOf('=') + 1));
      else if (k === 'authorization' || k === 'proxy-authorization') { add(v); add(v.replace(/^\S+\s+/, '')); }
      else if (SECRET_HEADER.test(k) && k !== 'www-authenticate') add(v);
    }
  }
  try { for (const [k, v] of new URL(e.url).searchParams) if (SECRET_KEY.test(k)) add(v); } catch {}
  const walk = (o) => {
    if (Array.isArray(o)) return o.forEach(walk);
    if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) {
      if (SECRET_KEY.test(k) && (typeof v === 'string' || typeof v === 'number')) add(v);
      else walk(v);
    }
  };
  for (const b of [e.postData, e.body]) {
    if (typeof b !== 'string' || !b) continue;
    const j = parseJson(b);
    if (j !== undefined) walk(j);
    else if (/^[^<{\s][^\s]*=/.test(b) && !b.includes('\n')) for (const [k, v] of new URLSearchParams(b)) if (SECRET_KEY.test(k)) add(v);
    for (const m of b.match(JWT) ?? []) add(m);
  }
  return out;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A function that replaces every known secret (and its URL-encoded form) and every JWT in a string. */
export function sweeper(secrets) {
  const vals = [...secrets].flatMap((s) => [s, encodeURIComponent(s)]).filter((v, i, a) => a.indexOf(v) === i).sort((a, b) => b.length - a.length);
  const re = vals.length ? new RegExp(vals.map(escapeRe).join('|'), 'g') : null;
  return (s) => {
    if (typeof s !== 'string' || !s) return s;
    let t = re ? s.replace(re, MASK) : s;
    t = t.replace(JWT, MASK);
    // a CSRF token the page carries in a meta tag or a hidden field
    t = t.replace(/(<meta[^>]+name=["'][^"']*(csrf|xsrf|token)[^"']*["'][^>]*content=["'])[^"']*/gi, `$1${MASK}`)
      .replace(/(<input[^>]+name=["'][^"']*(csrf|xsrf|token|authenticity)[^"']*["'][^>]*value=["'])[^"']*/gi, `$1${MASK}`);
    return t;
  };
}

export function redactHeaders(h, sweep = (s) => s) {
  const out = {};
  for (const [k0, v] of Object.entries(h ?? {})) {
    const k = k0.toLowerCase();
    if (k === 'cookie') out[k0] = String(v).split(/;\s*/).map((p) => `${p.split('=')[0]}=${MASK}`).join('; ');
    else if (k === 'set-cookie') out[k0] = String(v).split('\n').map((l) => l.replace(/^([^=]+)=[^;]*/, `$1=${MASK}`)).join('\n');
    else if (k === 'authorization' || k === 'proxy-authorization') out[k0] = String(v).replace(/^(\S+\s+)?.*$/, (m, scheme) => `${scheme && /^(bearer|basic|token|digest|negotiate)\s/i.test(scheme) ? scheme : ''}${MASK}`);
    else if (SECRET_HEADER.test(k) && k !== 'www-authenticate') out[k0] = MASK;
    else out[k0] = sweep(String(v));
  }
  return out;
}

export function redactUrl(url, sweep = (s) => s) {
  try {
    const u = new URL(url);
    for (const k of [...new Set(u.searchParams.keys())]) if (SECRET_KEY.test(k)) u.searchParams.set(k, MASK);
    return sweep(u.toString()).replace(/%5BREDACTED%5D/g, MASK);
  } catch { return sweep(String(url)); }
}

function parseJson(s) {
  if (typeof s !== 'string') return undefined;
  const t = s.trim();
  if (!/^[[{]/.test(t)) return undefined;
  try { return JSON.parse(t); } catch { return undefined; }
}

/** JSON with secret-named keys masked (keys kept) and the sweep applied to every string. */
export function redactJson(o, sweep = (s) => s) {
  if (Array.isArray(o)) return o.map((v) => redactJson(v, sweep));
  if (o && typeof o === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(o)) out[k] = SECRET_KEY.test(k) && v !== null && typeof v !== 'object' ? MASK : redactJson(v, sweep);
    return out;
  }
  return typeof o === 'string' ? sweep(o) : o;
}

/** A body (request or response) redacted: JSON by keys, a form by field names, anything else by the sweep. */
export function redactBody(text, sweep = (s) => s) {
  if (typeof text !== 'string' || !text) return text;
  const j = parseJson(text);
  if (j !== undefined) return JSON.stringify(redactJson(j, sweep));
  if (/^[\w.%[\]-]+=[^\s]*(&[\w.%[\]-]+=[^\s]*)*$/.test(text.trim())) {
    const p = new URLSearchParams(text.trim());
    for (const k of [...new Set(p.keys())]) if (SECRET_KEY.test(k)) p.set(k, MASK); else p.set(k, sweep(p.get(k)));
    return p.toString().replace(/%5BREDACTED%5D/g, MASK);
  }
  return sweep(text);
}

/** One entry with everything secret removed (the sweep is built from the whole capture's secrets). */
export function redactEntry(e, sweep) {
  return {
    ...e,
    url: redactUrl(e.url, sweep),
    reqHeaders: redactHeaders(e.reqHeaders, sweep),
    resHeaders: redactHeaders(e.resHeaders, sweep),
    postData: redactBody(e.postData, sweep),
    body: e.base64 ? undefined : redactBody(e.body, sweep),
    redirect: e.redirect ? redactUrl(e.redirect, sweep) : e.redirect,
  };
}

/** Every entry redacted with the secrets of all of them (a token seen in one request is masked in every other). */
export function redactAll(entries) {
  const secrets = new Set();
  for (const e of entries) for (const s of secretsOf(e)) secrets.add(s);
  const sweep = sweeper(secrets);
  return entries.map((e) => redactEntry(e, sweep));
}

// ---------------------------------------------------------------- views (pure)

const kb = (n) => (n == null ? '?' : n < 1024 ? `${n}B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)}KB` : `${(n / 1048576).toFixed(1)}MB`);
/** host+path with the query shortened: keys kept, values cut to 8 characters, the query to 48. */
export function shortUrl(url) {
  try {
    const u = new URL(url);
    let q = [...u.searchParams].map(([k, v]) => `${k}=${v.length > 8 ? `${v.slice(0, 8)}…` : v}`).join('&');
    if (q.length > 48) q = `${q.slice(0, 47)}…`;
    const p = u.pathname.length > 70 ? `${u.pathname.slice(0, 69)}…` : u.pathname;
    return `${u.host}${p}${q ? `?${q}` : ''}`;
  } catch { return String(url).slice(0, 100); }
}

export function matches(e, f = {}) {
  if (!f) return true;
  let host = '';
  try { host = new URL(e.url).host; } catch {}
  if (f.host && !host.toLowerCase().includes(String(f.host).toLowerCase())) return false;
  if (f.method && String(f.method).toUpperCase() !== e.method) return false;
  if (f.type) {
    const want = String(f.type).toLowerCase().split(/[,| ]+/).filter(Boolean);
    if (!want.includes(typeOf(e.type))) return false;
  }
  if (f.status && !String(e.status ?? '').startsWith(String(f.status))) return false;
  if (f.text) {
    const t = String(f.text).toLowerCase();
    if (!`${e.url}\n${e.postData ?? ''}`.toLowerCase().includes(t)) return false;
  }
  return true;
}

/** A page of 20 compact rows (entries already redacted). */
export function listRows(entries, filter = {}, page = 1, per = 20) {
  const all = entries.filter((e) => matches(e, filter));
  const pages = Math.max(1, Math.ceil(all.length / per));
  const p = Math.min(Math.max(1, Number(page) || 1), pages);
  const rows = all.slice((p - 1) * per, p * per).map((e) =>
    `${e.id} ${e.method} ${e.status ?? (e.error ? 'ERR' : '…')} ${typeOf(e.type)} ${kb(e.size)} ${e.ms == null ? '?' : Math.round(e.ms)}ms ${shortUrl(e.url)}`);
  const head = `${all.length} request${all.length === 1 ? '' : 's'}${filter && Object.keys(filter).length ? ' matching' : ''} (page ${p}/${pages}); columns: id method status type size time url`;
  return { text: [head, ...rows].join('\n'), total: all.length, page: p, pages };
}

/** A body for reading: JSON pretty-printed (keys kept), cut to `cap` characters. */
export function readable(body, cap = 2048) {
  if (body == null || body === '') return '(none)';
  const j = parseJson(body);
  let s = j !== undefined ? JSON.stringify(j, null, 1) : String(body);
  if (s.length > cap) s = `${s.slice(0, cap)}\n[… ${s.length - cap} more chars]`;
  return s;
}

// what every browser request carries: left out of the detail view (the HAR keeps them)
const BROWSER_HEADER = /^(sec-ch-|sec-fetch-|user-agent$|accept-encoding$|accept-language$|connection$|keep-alive$|transfer-encoding$|host$|content-length$|date$|priority$|pragma$|cache-control$|upgrade-insecure-requests$)/i;
const headerLines = (h) => {
  const all = Object.entries(h ?? {});
  const shown = all.filter(([k]) => !BROWSER_HEADER.test(k));
  const lines = shown.map(([k, v]) => `  ${k}: ${String(v).replace(/\n/g, ' | ').slice(0, 200)}`);
  if (all.length > shown.length) lines.push(`  (+${all.length - shown.length} browser headers: sec-*, user-agent, connection…)`);
  return lines.join('\n') || '  (none)';
};
/** One request in full (entry already redacted): headers, request body, response body cut to ~2 KB. */
export function detail(e) {
  return [
    `#${e.id} ${e.method} ${e.url}`,
    `status ${e.status ?? (e.error ? `failed: ${e.error}` : 'pending')}${e.statusText ? ` ${e.statusText}` : ''} · ${typeOf(e.type)} · ${e.mime || '?'} · ${kb(e.size)} · ${e.ms == null ? '?' : Math.round(e.ms)} ms${e.redirect ? ` · redirect → ${e.redirect}` : ''}`,
    'request headers:', headerLines(e.reqHeaders),
    `request body: ${readable(e.postData, 1200)}`,
    'response headers:', headerLines(e.resHeaders),
    `response body: ${e.base64 ? `(binary, ${kb(e.size)})` : readable(e.body, 2048)}`,
  ].join('\n');
}

const harHeaders = (h) => Object.entries(h ?? {}).flatMap(([name, v]) => String(v).split('\n').map((value) => ({ name, value })));
/** A HAR 1.2 log of the entries (already redacted unless raw was approved). */
export function toHar(entries, { page = '', raw = false } = {}) {
  const started = entries[0] ? new Date(entries[0].wall).toISOString() : new Date().toISOString();
  return {
    log: {
      version: '1.2',
      creator: { name: 'kriya web-browser', version: '1.12.0', comment: raw ? 'RAW: contains credentials' : 'redacted: cookies, authorization headers and tokens are [REDACTED]' },
      pages: [{ startedDateTime: started, id: 'page_1', title: page, pageTimings: {} }],
      entries: entries.map((e) => {
        let q = [];
        try { q = [...new URL(e.url).searchParams].map(([name, value]) => ({ name, value })); } catch {}
        const reqH = harHeaders(e.reqHeaders);
        const mime = lowerKeys(e.reqHeaders)['content-type'] || 'application/octet-stream';
        return {
          pageref: 'page_1',
          startedDateTime: new Date(e.wall).toISOString(),
          time: Math.max(0, Math.round(e.ms ?? 0)),
          _id: e.id,
          _resourceType: typeOf(e.type),
          request: {
            method: e.method, url: e.url, httpVersion: 'HTTP/1.1', headers: reqH, queryString: q,
            cookies: [], headersSize: -1, bodySize: e.postData ? e.postData.length : 0,
            ...(e.postData ? { postData: { mimeType: mime, text: e.postData } } : {}),
          },
          response: {
            status: e.status ?? 0, statusText: e.statusText ?? '', httpVersion: 'HTTP/1.1', headers: harHeaders(e.resHeaders), cookies: [],
            content: { size: e.size ?? 0, mimeType: e.mime || '', ...(e.body != null ? { text: e.body, ...(e.base64 ? { encoding: 'base64' } : {}) } : {}) },
            redirectURL: e.redirect ?? '', headersSize: -1, bodySize: e.size ?? -1, ...(e.error ? { _error: e.error } : {}),
          },
          cache: {}, timings: { send: 0, wait: Math.max(0, Math.round(e.ms ?? 0)), receive: 0 },
        };
      }),
    },
  };
}

/** HAR entries back to capture entries (flow_to_tool from a HAR file). */
export function fromHar(har) {
  const hs = (l) => { const o = {}; for (const { name, value } of l ?? []) o[name] = o[name] ? `${o[name]}\n${value}` : value; return o; };
  return (har?.log?.entries ?? []).map((x, i) => ({
    id: x._id ?? i + 1,
    wall: Date.parse(x.startedDateTime) || 0,
    method: String(x.request?.method || 'GET').toUpperCase(),
    url: x.request?.url,
    type: x._resourceType || (/json/.test(x.response?.content?.mimeType ?? '') ? 'xhr' : 'other'),
    reqHeaders: hs(x.request?.headers),
    postData: x.request?.postData?.text,
    status: x.response?.status,
    statusText: x.response?.statusText,
    resHeaders: hs(x.response?.headers),
    mime: x.response?.content?.mimeType,
    body: x.response?.content?.text,
    base64: x.response?.content?.encoding === 'base64',
    size: x.response?.content?.size,
    ms: x.time,
    redirect: x.response?.redirectURL || undefined,
  })).filter((e) => e.url);
}

// ---------------------------------------------------------------- the recorder (CDP)

/** Records one session's tab. `attach(tab)` (again after the tab reconnects) hooks the Network events of its CDP
 *  connection; the entries stay in memory. */
export class Recorder {
  constructor(session) {
    this.session = session;
    this.on = false;
    this.entries = [];
    this.byReq = new Map();
    this.n = 0;
    this.conn = null;
    this.off = [];
    this.since = null;
    this.dropped = 0;
    this.busy = new Set();
    this.hops = new Map();
    this.pend = new Map();
  }

  /** Wait (≤ `ms`) for the response bodies still being read. */
  async settle(ms = 2000) {
    const end = Date.now() + ms;
    while (this.busy.size && Date.now() < end) await Promise.race([Promise.all(this.busy), new Promise((r) => setTimeout(r, 100))]);
  }

  start(tab, { clear = true } = {}) {
    if (clear) { this.entries = []; this.byReq.clear(); this.hops.clear(); this.pend.clear(); this.n = 0; this.dropped = 0; }
    this.on = true;
    this.since = Date.now();
    return this.attach(tab);
  }

  stop() {
    this.on = false;
    for (const f of this.off) f();
    this.off = [];
    this.conn = null;
  }

  async attach(tab) {
    if (!this.on || !tab?.c || this.conn === tab.c) return;
    for (const f of this.off) f();
    const c = (this.conn = tab.c);
    const on = (m, f) => this.off.push(c.on(m, f));
    on('Network.requestWillBeSent', (p) => this.request(p));
    on('Network.requestWillBeSentExtraInfo', (p) => this.extra(p.requestId, 'reqHeaders', p.headers));
    on('Network.responseReceived', (p) => this.response(p));
    on('Network.responseReceivedExtraInfo', (p) => this.extra(p.requestId, 'resHeaders', p.headers));
    on('Network.loadingFinished', (p) => { const w = this.finished(c, p).catch(() => {}); this.busy.add(w); w.finally(() => this.busy.delete(w)); });
    on('Network.loadingFailed', (p) => this.failed(p));
    // bigger buffers while recording, so response bodies can still be read when the request ends
    await c.send('Network.enable', { maxTotalBufferSize: 20_000_000, maxResourceBufferSize: 2_000_000 }).catch(() => {});
  }

  request(p) {
    const prev = this.byReq.get(p.requestId);
    if (prev && p.redirectResponse) { // the same id goes on after a redirect: close the previous hop
      this.fill(prev, p.redirectResponse);
      prev.redirect = p.request.url;
      prev.ms = (p.timestamp - prev.t0) * 1000;
      prev.done = true;
    }
    if (this.entries.length >= MAX_ENTRIES) { this.entries.shift(); this.dropped++; }
    const e = {
      id: ++this.n, rid: p.requestId, t0: p.timestamp, wall: Math.round((p.wallTime ?? Date.now() / 1000) * 1000),
      method: p.request.method, url: p.request.url + (p.request.urlFragment ?? ''), type: p.type,
      reqHeaders: lowerKeys(p.request.headers), postData: p.request.postData, hasPost: p.request.hasPostData,
      frame: p.frameId, initiator: p.initiator?.type,
    };
    this.byReq.set(p.requestId, e);
    if (!this.hops.has(p.requestId)) this.hops.set(p.requestId, []);
    this.hops.get(p.requestId).push(e);
    this.entries.push(e);
    this.match(p.requestId);
  }

  /** The *ExtraInfo events (the real headers, cookies included) come in hop order, before or after the main events:
   *  queue them per request id and hand them to the hops in order. */
  extra(rid, key, headers) {
    if (!this.pend.has(rid)) this.pend.set(rid, { reqHeaders: [], resHeaders: [] });
    this.pend.get(rid)[key].push(lowerKeys(headers));
    this.match(rid);
  }

  match(rid) {
    const q = this.pend.get(rid);
    if (!q) return;
    for (const e of this.hops.get(rid) ?? []) {
      if (!e.gotReq && q.reqHeaders.length) { e.reqHeaders = { ...e.reqHeaders, ...q.reqHeaders.shift() }; e.gotReq = true; }
      if (!e.gotRes && q.resHeaders.length) { e.extraRes = q.resHeaders.shift(); e.gotRes = true; if (e.resHeaders) e.resHeaders = { ...e.resHeaders, ...e.extraRes }; }
    }
  }

  fill(e, r) {
    e.status = r.status;
    e.statusText = r.statusText;
    e.resHeaders = { ...lowerKeys(r.headers), ...(e.extraRes ?? {}) };
    e.mime = r.mimeType;
  }

  response(p) {
    const e = this.byReq.get(p.requestId);
    if (!e) return;
    this.fill(e, p.response);
    if (p.type) e.type = p.type;
  }

  async finished(c, p) {
    const e = this.byReq.get(p.requestId);
    if (!e) return;
    e.size = p.encodedDataLength;
    e.ms = (p.timestamp - e.t0) * 1000;
    const wanted = !STATIC.test(e.url) && !/^(image|font|media|stylesheet|script)$/i.test(e.type ?? '');
    try {
      if (e.hasPost && e.postData === undefined) e.postData = (await c.send('Network.getRequestPostData', { requestId: p.requestId }, 5000)).postData;
    } catch {}
    if (wanted) {
      try {
        const b = await c.send('Network.getResponseBody', { requestId: p.requestId }, 5000);
        e.base64 = !!b.base64Encoded;
        e.body = b.body.length > MAX_BODY ? b.body.slice(0, MAX_BODY) : b.body;
      } catch {}
    }
    e.done = true;
  }

  failed(p) {
    const e = this.byReq.get(p.requestId);
    if (!e) return;
    e.error = p.canceled ? 'canceled' : p.errorText || 'failed';
    e.done = true;
  }

  /** The raw entries (in memory only; callers redact before anything leaves). */
  raw() {
    return this.entries.map(({ rid, t0, frame, hasPost, extraRes, gotReq, gotRes, done, ...e }) => ({ ...e, reqHeaders: { ...e.reqHeaders }, resHeaders: e.resHeaders && { ...e.resHeaders } }));
  }
}
