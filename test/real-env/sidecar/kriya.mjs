// Kriya One Lab control sidecar · the app's PUBLIC HTTP API, used the way the panel uses it: the /setup password
// (first run) or /login, the auth cookie, the x-upa-panel token from a navigation to /, then /api/chat, /api/state,
// /api/one/engines, /api/one/engine + /api/one/restart, /api/master/clear|compact. No hook in the server.
import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { writePrivate } from './paths.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class KriyaClient {
  /** @param {{ base: string, port: number, controlDir: string, log?: (e: object) => void }} o */
  constructor({ base, port, controlDir, log = () => {} }) {
    this.base = base.replace(/\/$/, '');
    this.port = port;
    this.controlDir = controlDir;
    this.cookie = '';
    this.panel = '';
    this.log = log;
  }

  get passwordFile() {
    return path.join(this.controlDir, `password-${this.port}`);
  }

  async health() {
    try {
      const r = await fetch(`${this.base}/healthz`, { signal: AbortSignal.timeout(4000) });
      return r.ok ? await r.json() : null;
    } catch {
      return null;
    }
  }

  async waitHealthy({ timeoutMs = 180_000, not } = {}) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      const h = await this.health();
      if (h?.ok && (!not || not(h))) return h;
      await sleep(1000);
    }
    throw new Error(`${this.base} not healthy after ${Math.round(timeoutMs / 1000)} s`);
  }

  #takeCookie(r) {
    const all = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [r.headers.get('set-cookie') || ''];
    for (const c of all) {
      const m = c.match(/^(kriya_one_auth[^=]*)=([^;]+)/);
      if (m) this.cookie = `${m[1]}=${m[2]}`;
    }
  }

  async #panelToken() {
    // a browser NAVIGATION (server/panelauth.ts mayIssue): node:http, because fetch() forces sec-fetch-mode: cors
    let url = new URL('/', this.base);
    for (let hop = 0; hop < 4; hop++) {
      const r = await navigate(url, this.cookie);
      const m = r.body.match(/<meta name="upa-panel" content="([\w-]{32})">/);
      if (m) return (this.panel = m[1]);
      if (!r.location) throw new Error(`no panel token from ${url} (status ${r.status})`);
      url = new URL(r.location, url);
    }
    throw new Error(`no panel token: too many redirects from ${this.base}/`);
  }

  /**
   * Signed in like a browser: first run sets the Lab's password (kept 0600 in lab-control, random per Lab), else
   * /login with it. Then finishes the first-run setup on `engine` when it was never finished.
   */
  async signIn({ engine = 'claude', model = 'claude-haiku-5-5', effort = 'low', finish = true } = {}) {
    const st = await (await fetch(`${this.base}/api/one/status`)).json();
    if (st.pending) {
      const password = crypto.randomBytes(18).toString('base64url');
      await this.#panelToken();
      const r = await fetch(`${this.base}/api/one/setup/password`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-upa-panel': this.panel }, body: JSON.stringify({ password }) });
      if (!r.ok) throw new Error(`first-run password: ${r.status} ${await r.text()}`);
      writePrivate(this.passwordFile, password + '\n');
      this.#takeCookie(r);
      this.log({ kind: 'signin', how: 'first-run password' });
    } else if (!this.cookie) {
      const password = fs.readFileSync(this.passwordFile, 'utf8').trim();
      const r = await fetch(`${this.base}/login`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `password=${encodeURIComponent(password)}`, redirect: 'manual' });
      this.#takeCookie(r);
      if (!this.cookie) throw new Error(`login refused (${r.status} → ${r.headers.get('location')})`);
      this.log({ kind: 'signin', how: 'login' });
    }
    await this.#panelToken();
    const after = await (await fetch(`${this.base}/api/one/status`)).json();
    // finish false: the password only (NAT-TEST2: Add machine on a fresh install, no engine started on this machine's accounts)
    if (finish && !after.setupDone) {
      await this.post('/api/one/engine', { id: engine, model: model || '', ...(effort ? { effort } : {}) });
      await this.post('/api/one/setup/finish', {});
      this.log({ kind: 'setup-finish', engine, model, effort });
    }
    return after;
  }

  async req(method, p, body, { retry = true } = {}) {
    if (!this.cookie) await this.signIn();
    const headers = { cookie: this.cookie, ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-upa-panel': this.panel } : {}) };
    const r = await fetch(`${this.base}${p}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(120_000) });
    const text = await r.text();
    // the panel token lives in the server's memory: a restarted backend needs a new one (and a new cookie when the key moved)
    if (retry && (r.status === 401 || (r.status === 403 && /panel/.test(text)))) {
      if (r.status === 401) this.cookie = '';
      else await this.#panelToken();
      return this.req(method, p, body, { retry: false });
    }
    if (!r.ok) throw Object.assign(new Error(`${method} ${p} → ${r.status}: ${text.slice(0, 300)}`), { status: r.status });
    return text ? JSON.parse(text) : null;
  }

  get = (p) => this.req('GET', p);
  post = (p, b = {}) => this.req('POST', p, b);

  state = () => this.get('/api/state');
  engines = (fresh = false) => this.get(`/api/one/engines${fresh ? '?refresh=1' : ''}`);
  oneState = () => this.get('/api/one/state');
  header = () => this.get('/api/one/header');

  async master() {
    return (await this.state()).master;
  }

  async waitMaster(pred, { timeoutMs = 180_000, what = 'master' } = {}) {
    const t0 = Date.now();
    let last;
    while (Date.now() - t0 < timeoutMs) {
      try {
        last = await this.master();
        if (pred(last)) return last;
      } catch (e) {
        last = { error: e.message };
      }
      await sleep(1500);
    }
    throw new Error(`timed out after ${Math.round(timeoutMs / 1000)} s waiting for ${what} (last: ${JSON.stringify(last)?.slice(0, 300)})`);
  }

  /** Sends one chat line to the master; returns the user message (its id is the turn id). */
  async chat(text) {
    const r = await this.post('/api/chat', { text });
    return r.message;
  }

  /** The turn after user message `id`: { done, reply, error, events } once the master answered (or failed). */
  async turn(id) {
    const st = await this.state();
    const chat = st.chat || [];
    const i = chat.findIndex((m) => m.id === id);
    if (i < 0) return { done: false, missing: true, master: st.master };
    const after = chat.slice(i + 1);
    const reply = after.find((m) => m.role === 'assistant');
    const failed = after.find((m) => (m.role === 'event' && m.meta?.error) || m.text === 'Interrupted.');
    const idle = ['idle', 'attention', 'exited', 'stopped'].includes(st.master?.status);
    const done = !!(reply || failed) && (idle || !!reply);
    return { done, reply: reply?.text ?? '', error: failed?.text ?? null, at: reply?.ts ?? failed?.ts ?? null, master: st.master, events: after.filter((m) => m.role === 'event').map((m) => m.text).slice(0, 10) };
  }

  /** Switches the master's engine the way Settings does: save, restart the backend, wait until the master is back. */
  /** wait: false returns once the backend restarted on `id` (the caller watches the master itself). */
  async switchEngine(id, model = '', effort = 'low', { wait = true } = {}) {
    const before = await this.health();
    const r = await this.post('/api/one/engine', { id, model: model || '', ...(effort ? { effort } : {}) });
    if (r?.restart) {
      await this.post('/api/one/restart', {});
      await sleep(1500);
      await this.waitHealthy({ timeoutMs: 180_000 });
      this.panel = '';
      this.cookie = '';
      await this.signIn();
    }
    if (!wait) return { ...r, before: before?.version, master: await this.master().catch(() => null) };
    // after a switch the master's first turn carries the last messages over (a new conversation): it can take minutes
    const m = await this.waitMaster((v) => v?.harness === id && ['idle', 'attention'].includes(v.status), { timeoutMs: 900_000, what: `master on ${id}` });
    return { ...r, before: before?.version, master: m };
  }

  clear = () => this.post('/api/master/clear', {});
  compact = () => this.post('/api/master/compact', {});
}

/** GET as a browser navigation (sec-fetch-mode: navigate, sec-fetch-dest: document), no redirect following. */
function navigate(url, cookie) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(cookie ? { cookie } : {}) }, timeout: 30_000 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, location: res.headers.location ?? '', body }));
    });
    req.on('timeout', () => req.destroy(new Error(`navigation to ${url} timed out`)));
    req.on('error', reject);
  });
}
