// Kriya SDK v1 JavaScript client (Node 22+ and browsers, zero dependencies).
// Implements CONTRACT.md: Bearer HTTP endpoints + WebSocket /api/sdk/v1/connect.

const TOOL_NAME_RE = /^[a-z][a-z0-9_]{0,40}$/;
const MAX_TOOLS = 32;
const SEND_ID_RE = /^[\w.:-]{1,64}$/;
/** Close codes after which Kriya would only refuse again: too many wrong messages, the key, opened somewhere else. */
const FINAL = { 4400: ['bad_request', 'Kriya closed the connection: too many wrong messages.'], 4401: ['bad_key', 'Kriya does not accept this app key.'], 4409: ['replaced', 'The app is connected from somewhere else.'] };
const START_MS = 120_000; // the AI provider's program may take a while the first time
const OFFLINE_MS = 120_000; // after that no answer is waited for any more

/** Error returned by Kriya SDK HTTP or WebSocket endpoints. Never includes the app key. */
export class KriyaError extends Error {
  constructor(code, message, status = null) {
    super(String(message || code || 'Kriya request failed.'));
    this.name = 'KriyaError';
    this.code = String(code || 'bad_request');
    if (status != null) this.status = status;
  }
}

const THINK_OPEN = /<think(?:ing)?\s*>/i;
const THINK_CLOSE = /<\/think(?:ing)?\s*>/i;
/** The start of such a tag at the end of a piece: the rest may be in the next one. */
const THINK_PART = /<(?:\/?(?:t(?:h(?:i(?:n(?:k(?:i(?:n(?:g)?)?)?)?)?)?)?)?|\/?think(?:ing)?\s+)$/i;

/** Takes a thinking model's <think>…</think> out of text that comes in pieces, wherever they are cut. */
export class ThinkingFilter {
  #rest = '';
  #inside = false;
  push(piece) {
    this.#rest += piece;
    let out = '';
    for (;;) {
      const tag = this.#inside ? THINK_CLOSE : new RegExp(`${THINK_OPEN.source}|${THINK_CLOSE.source}`, 'i');
      const m = tag.exec(this.#rest);
      if (m) {
        if (!this.#inside) out += this.#rest.slice(0, m.index);
        this.#rest = this.#rest.slice(m.index + m[0].length);
        this.#inside = !this.#inside && THINK_OPEN.test(m[0]);
        continue;
      }
      const keep = THINK_PART.exec(this.#rest)?.index ?? this.#rest.length;
      if (!this.#inside) out += this.#rest.slice(0, keep);
      this.#rest = this.#rest.slice(keep);
      return out;
    }
  }
  /** What was held back, when nothing more comes. */
  end() {
    const s = this.#inside ? '' : this.#rest;
    this.#rest = '';
    return s;
  }
}
/** The same for a whole answer (Kriya has done it already; an older one has not). */
function withoutThinking(text) {
  const from = THINK_OPEN.test(text) ? text : text.replace(new RegExp(`^[^]*${THINK_CLOSE.source}`, 'i'), '');
  const f = new ThinkingFilter();
  const s = f.push(from) + f.end();
  return s === text ? text : s.trim();
}

function makeId(prefix = 'm') {
  if (globalThis.crypto?.randomUUID) return `${prefix}_${globalThis.crypto.randomUUID().slice(0, 12)}`;
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeBaseUrl(rawUrl) {
  const u = new URL(String(rawUrl ?? '').trim());
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new KriyaError('bad_request', 'Kriya URL must start with http:// or https://');
  }
  u.search = '';
  u.hash = '';
  return u.toString().replace(/\/+$/, '');
}

function toWsUrl(baseUrl) {
  const u = new URL(`${baseUrl}/api/sdk/v1/connect`);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  return u.toString();
}

function toBlobOrBytes(audio) {
  if (typeof Blob !== 'undefined' && audio instanceof Blob) {
    return { body: audio, contentType: audio.type || 'audio/wav' };
  }
  if (audio instanceof ArrayBuffer) {
    return { body: new Uint8Array(audio), contentType: 'audio/wav' };
  }
  if (ArrayBuffer.isView(audio)) {
    return { body: new Uint8Array(audio.buffer, audio.byteOffset, audio.byteLength), contentType: 'audio/wav' };
  }
  throw new KriyaError('bad_request', 'listen() expects a WAV ArrayBuffer, Uint8Array, or Blob.');
}

function validateTool(spec) {
  if (!spec || typeof spec !== 'object') throw new KriyaError('bad_request', 'Tool definition must be an object.');
  const name = String(spec.name ?? '');
  if (!TOOL_NAME_RE.test(name)) {
    throw new KriyaError('bad_request', `Invalid tool name "${name}": must match ${TOOL_NAME_RE}.`);
  }
  const description = String(spec.description ?? '').trim();
  if (!description) throw new KriyaError('bad_request', `Tool "${name}" needs a description.`);
  const inputSchema = spec.inputSchema && typeof spec.inputSchema === 'object' ? spec.inputSchema : { type: 'object' };
  if (typeof spec.handler !== 'function') {
    throw new KriyaError('bad_request', `Tool "${name}" needs a handler function.`);
  }
  return {
    name,
    description,
    inputSchema,
    confirm: Boolean(spec.confirm),
    handler: spec.handler,
  };
}

export class Kriya {
  #url;
  #key;
  #version;
  #fetch;
  #WebSocket;
  #reconnect;
  #reconnectBaseMs;
  #reconnectMaxMs;
  #connectTimeoutMs;
  #toolTimeoutMs;
  #onConfirm;

  #ws = null;
  #connected = false;
  #hasConnectedOnce = false;
  #closed = false;
  /** Why the connection is over for good (a KriyaError); null while it may come back. */
  #ended = null;
  #line = 0; // counts connections
  #firstState = null;
  #offlineSince = 0;
  #attempt = 0;
  #reconnectTimer = null;
  #connectPromise = null;
  #welcome = null;
  #workerState = 'off';
  #listeners = new Map();
  #tools = new Map();
  #thinking = new Map(); // per message: the filter of its pieces
  #pendingSends = new Map(); // id -> { resolve, reject, onDelta }
  #stateWaiters = [];

  constructor(opts = {}) {
    this.#url = normalizeBaseUrl(opts.url);
    this.#key = String(opts.key ?? '').trim();
    this.#version = opts.version ?? 1;
    this.#fetch = opts.fetch ?? globalThis.fetch?.bind(globalThis);
    this.#WebSocket = opts.WebSocket ?? globalThis.WebSocket;
    this.#reconnect = opts.reconnect !== false;
    this.#reconnectBaseMs = Math.max(20, Number(opts.reconnectBaseMs) || 300);
    this.#reconnectMaxMs = Math.max(this.#reconnectBaseMs, Number(opts.reconnectMaxMs) || 10_000);
    this.#connectTimeoutMs = Math.max(500, Number(opts.connectTimeoutMs) || 5000);
    this.#toolTimeoutMs = Math.max(1000, Math.min(29_000, Number(opts.toolTimeoutMs) || 28_000));
    this.#onConfirm = typeof opts.onConfirm === 'function' ? opts.onConfirm : null;

    this.worker = Object.freeze({
      get state() {
        return self.#workerState;
      },
      start: (config) => this.#workerStart(config),
      send: (text, sendOpts) => this.#workerSend(text, sendOpts),
      stop: () => this.#workerStop(),
    });
    const self = this;
  }

  get url() {
    return this.#url;
  }

  get connected() {
    return this.#connected;
  }

  get app() {
    return this.#welcome?.app ?? null;
  }

  get permissions() {
    return this.#welcome?.permissions ? [...this.#welcome.permissions] : [];
  }

  toJSON() {
    return { url: this.#url, connected: this.#connected, workerState: this.#workerState };
  }

  // ---- Events ----

  on(event, fn) {
    if (!this.#listeners.has(event)) this.#listeners.set(event, new Set());
    this.#listeners.get(event).add(fn);
    return () => this.off(event, fn);
  }

  once(event, fn) {
    const off = this.on(event, (payload) => {
      off();
      fn(payload);
    });
    return off;
  }

  off(event, fn) {
    this.#listeners.get(event)?.delete(fn);
  }

  #emit(event, payload) {
    const set = this.#listeners.get(event);
    if (!set) return;
    for (const fn of [...set]) {
      try {
        fn(payload);
      } catch {
        // Listener errors must not break client message handling.
      }
    }
  }

  // ---- HTTP ----

  async #request(path, init = {}) {
    if (typeof this.#fetch !== 'function') {
      throw new KriyaError('not_ready', 'fetch is not available in this runtime.');
    }
    const headers = new Headers(init.headers || {});
    if (this.#key) headers.set('Authorization', `Bearer ${this.#key}`);
    const res = await this.#fetch(`${this.#url}${path}`, { ...init, headers });
    if (!res.ok) {
      let body = null;
      try {
        body = await res.json();
      } catch {
        // Non-JSON error body
      }
      const errObj = body?.error;
      const code = errObj?.code || (res.status === 401 ? 'bad_key' : res.status === 403 ? 'not_allowed' : 'bad_request');
      const msg = errObj?.message || `Kriya answered with HTTP ${res.status}.`;
      throw new KriyaError(code, msg, res.status);
    }
    return res;
  }

  async status() {
    const res = await this.#request('/api/sdk/v1/status', { method: 'GET', cache: 'no-store' });
    return res.json();
  }

  async listen(audio, { lang } = {}) {
    const { body, contentType } = toBlobOrBytes(audio);
    const qs = lang ? `?lang=${encodeURIComponent(String(lang))}` : '';
    const res = await this.#request(`/api/sdk/v1/listen${qs}`, {
      method: 'POST',
      headers: { 'Content-Type': contentType },
      body,
    });
    return res.json();
  }

  async speak(textOrOpts, opts = {}) {
    const payload = typeof textOrOpts === 'string'
      ? { text: textOrOpts, ...(opts.lang ? { lang: opts.lang } : {}), ...(opts.voice ? { voice: opts.voice } : {}) }
      : {
          text: String(textOrOpts?.text ?? ''),
          ...(textOrOpts?.lang ? { lang: textOrOpts.lang } : {}),
          ...(textOrOpts?.voice ? { voice: textOrOpts.voice } : {}),
        };
    const res = await this.#request('/api/sdk/v1/speak', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const audio = await res.arrayBuffer();
    return {
      audio,
      contentType: res.headers.get('content-type') || 'audio/wav',
    };
  }

  async engines() {
    const res = await this.#request('/api/sdk/v1/engines', { method: 'GET', cache: 'no-store' });
    return res.json();
  }

  async saveLastEngine(choice) {
    const res = await this.#request('/api/sdk/v1/engines/last', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        engine: choice?.engine,
        model: choice?.model,
        effort: choice?.effort ?? '',
        auto: choice?.auto !== false,
      }),
    });
    await res.text().catch(() => {});
  }

  /** Adapter for <kriya-start>.source (CONTRACT.md). */
  startSource({ instructions = '' } = {}) {
    return {
      engines: () => this.engines(),
      save: (choice) => this.saveLastEngine(choice),
      start: async (choice) => {
        await this.worker.start({
          engine: choice.engine,
          model: choice.model,
          effort: choice.effort ?? '',
          instructions,
        });
      },
    };
  }

  // ---- Tools ----

  registerTool(spec, handler) {
    const full = handler ? { ...spec, handler } : spec;
    const valid = validateTool(full);
    if (!this.#tools.has(valid.name) && this.#tools.size >= MAX_TOOLS) {
      throw new KriyaError('bad_request', `At most ${MAX_TOOLS} tools can be declared.`);
    }
    this.#tools.set(valid.name, valid);
    if (this.#connected) this.#sendToolsDeclare();
    return this;
  }

  declareTools(list) {
    if (!Array.isArray(list) || list.length > MAX_TOOLS) {
      throw new KriyaError('bad_request', `declareTools expects an array of at most ${MAX_TOOLS} tools.`);
    }
    const next = new Map();
    for (const item of list) {
      const valid = validateTool(item);
      next.set(valid.name, valid);
    }
    this.#tools = next;
    if (this.#connected) this.#sendToolsDeclare();
    return this;
  }

  #sendToolsDeclare() {
    const tools = [...this.#tools.values()].map(({ name, description, inputSchema, confirm }) => ({
      name,
      description,
      inputSchema,
      ...(confirm ? { confirm: true } : {}),
    }));
    this.#sendRaw({ type: 'tools.declare', tools });
  }

  async #handleToolCall(msg, ws) {
    // Kriya has given up on a call whose connection is gone.
    const answer = (m) => {
      if (this.#ws === ws && ws.readyState === 1) this.#sendRaw({ type: 'tool.result', callId, ...m });
    };
    const callId = String(msg.callId ?? '');
    const name = String(msg.name ?? '');
    const args = msg.args ?? {};
    this.#emit('tool.call', { callId, name, args });

    const tool = this.#tools.get(name);
    if (!tool) {
      answer({ ok: false, error: `Unknown tool "${name}".` });
      return;
    }

    try {
      if (tool.confirm) {
        if (!this.#onConfirm) {
          answer({ ok: false, error: 'Action needs confirmation, which is not configured.' });
          return;
        }
        const ok = await this.#onConfirm({ callId, name, description: tool.description, args });
        if (!ok) {
          answer({ ok: false, error: 'Action was declined by the user.' });
          return;
        }
      }
      let toolTimer;
      const result = await Promise.race([
        Promise.resolve().then(() => tool.handler(args, { callId, name })),
        new Promise((_, reject) => {
          toolTimer = setTimeout(() => reject(new Error('Tool handler timed out.')), this.#toolTimeoutMs);
        }),
      ]).finally(() => clearTimeout(toolTimer));
      answer({ ok: true, result: result ?? null });
    } catch (err) {
      answer({ ok: false, error: err?.message || 'Tool failed.' });
    }
  }

  // ---- WebSocket connection & reconnect ----

  connect() {
    if (this.#connected && this.#welcome) return Promise.resolve(this.#welcome);
    if (this.#connectPromise) return this.#connectPromise;
    if (typeof this.#WebSocket !== 'function') {
      return Promise.reject(new KriyaError('not_ready', 'WebSocket is not available in this runtime.'));
    }

    this.#closed = false;
    this.#ended = null;
    clearTimeout(this.#reconnectTimer);
    this.#reconnectTimer = null;

    this.#connectPromise = new Promise((resolve, reject) => {
      let settled = false;
      let told = null; // Kriya's last error on this connection
      let gotState = () => {};
      this.#firstState = new Promise((r) => (gotState = r));
      const done = (fn, val) => {
        if (settled) return;
        settled = true;
        clearTimeout(helloTimer);
        this.#connectPromise = null;
        fn(val);
      };

      const ws = new this.#WebSocket(toWsUrl(this.#url));
      this.#ws = ws;

      const helloTimer = setTimeout(() => {
        const err = new KriyaError('timeout', 'Timed out waiting for Kriya welcome.');
        try { ws.close(); } catch {}
        done(reject, err);
      }, this.#connectTimeoutMs);

      ws.addEventListener('open', () => {
        this.#sendRaw({ type: 'hello', key: this.#key, version: this.#version });
      });

      ws.addEventListener('message', (ev) => {
        let msg;
        try {
          msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
        } catch {
          return;
        }
        if (!msg || typeof msg.type !== 'string') return;

        if (msg.type === 'welcome') {
          this.#connected = true;
          this.#attempt = 0;
          this.#offlineSince = 0;
          this.#line += 1;
          this.#welcome = { app: msg.app, permissions: msg.permissions ?? [], sdk: msg.sdk ?? 1 };
          if (this.#tools.size > 0) this.#sendToolsDeclare();
          const wasReconnect = this.#hasConnectedOnce;
          this.#hasConnectedOnce = true;
          this.#emit('open', this.#welcome);
          this.#emit('welcome', this.#welcome);
          if (wasReconnect) this.#emit('reconnected', this.#welcome);
          done(resolve, this.#welcome);
          return;
        }

        if (msg.type === 'error') {
          const err = new KriyaError(msg.code, msg.message);
          told = err;
          this.#emit('error', err);
          if (!settled) done(reject, err);
          this.#rejectStateWaiters(err);
          return;
        }

        if (msg.type === 'worker.state') {
          this.#workerState = String(msg.state || 'off');
          const payload = msg.message ? { state: this.#workerState, message: msg.message } : { state: this.#workerState };
          this.#emit('worker.state', payload);
          this.#notifyStateWaiters(payload);
          gotState();
          if (!['busy', 'starting'].includes(this.#workerState)) this.#dropLost();
          return;
        }

        if (msg.type === 'worker.text') {
          const id = String(msg.id ?? '');
          let filter = this.#thinking.get(id);
          if (!filter) this.#thinking.set(id, (filter = new ThinkingFilter()));
          const delta = filter.push(String(msg.delta ?? ''));
          if (!delta) return;
          this.#emit('worker.text', { id, delta });
          this.#pendingSends.get(id)?.onDelta?.(delta);
          return;
        }

        if (msg.type === 'worker.done') {
          const id = String(msg.id ?? '');
          const text = withoutThinking(String(msg.text ?? ''));
          this.#thinking.delete(id);
          this.#emit('worker.done', { id, text });
          const p = this.#pendingSends.get(id);
          if (p) {
            this.#pendingSends.delete(id);
            p.resolve({ id, text });
          }
          return;
        }

        if (msg.type === 'worker.failed') {
          const id = String(msg.id ?? '');
          const message = String(msg.message || 'Worker failed.');
          this.#thinking.delete(id);
          this.#emit('worker.failed', { id, message });
          const p = this.#pendingSends.get(id);
          if (p) {
            this.#pendingSends.delete(id);
            p.reject(new KriyaError('worker_failed', message));
          }
          return;
        }

        if (msg.type === 'tool.call') {
          void this.#handleToolCall(msg, ws);
        }
      });

      ws.addEventListener('error', () => {
        if (!settled) {
          done(reject, new KriyaError('disconnected', 'Could not connect to Kriya.'));
        }
      });

      ws.addEventListener('close', (ev) => {
        const wasCurrent = this.#ws === ws;
        const final = FINAL[ev.code];
        const err = final ? new KriyaError(final[0], (ev.code !== 4409 && told?.message) || final[1]) : new KriyaError('disconnected', 'Connection to Kriya closed.');
        if (wasCurrent) {
          this.#ws = null;
          this.#connected = false;
          if (final) (this.#ended = err), (this.#workerState = 'off');
        }
        if (!settled) done(reject, err);
        gotState();
        this.#rejectStateWaiters(err);

        // A first connection that fails is the caller's to try again; one that worked before comes back by itself.
        const willReconnect = wasCurrent && this.#reconnect && this.#hasConnectedOnce && !this.#closed && !final;
        if (willReconnect) {
          // Kriya keeps the answers for a while: they come with the next connection.
          this.#offlineSince ||= Date.now();
          if (Date.now() - this.#offlineSince > OFFLINE_MS) this.#failPending(err);
        } else this.#failPending(err);
        this.#emit('close', { code: ev.code ?? 1006, reason: ev.reason ?? '', willReconnect, ...(final ? { error: err } : {}) });
        if (willReconnect) this.#scheduleReconnect();
      });
    });

    return this.#connectPromise;
  }

  #failPending(err, f = () => true) {
    for (const [id, p] of this.#pendingSends) if (f(p)) this.#pendingSends.delete(id), p.reject(err);
  }

  /** The worker rests: what was sent on an earlier connection and is not answered now was lost with it. */
  #dropLost() {
    const line = this.#line;
    const old = (p) => p.line < line;
    if (![...this.#pendingSends.values()].some(old)) return;
    setTimeout(() => this.#failPending(new KriyaError('disconnected', 'The answer was lost when the connection broke. Send it again.'), old), 1000); // kept answers follow the state
  }

  #scheduleReconnect() {
    clearTimeout(this.#reconnectTimer);
    const delayMs = Math.min(this.#reconnectMaxMs, this.#reconnectBaseMs * 2 ** this.#attempt);
    this.#attempt += 1;
    this.#emit('reconnecting', { attempt: this.#attempt, delayMs });
    this.#reconnectTimer = setTimeout(() => {
      if (!this.#closed && !this.#ended) this.connect().catch(() => {}); // its close plans the next try
    }, delayMs);
  }

  #sendRaw(obj) {
    if (!this.#ws || this.#ws.readyState !== 1) {
      throw new KriyaError('disconnected', 'Not connected to Kriya.');
    }
    this.#ws.send(JSON.stringify(obj));
  }

  close() {
    this.#closed = true;
    clearTimeout(this.#reconnectTimer);
    this.#reconnectTimer = null;
    if (this.#ws) {
      const ws = this.#ws;
      this.#ws = null;
      this.#connected = false;
      try { ws.close(1000, 'client closed'); } catch {}
    }
  }

  disconnect() {
    this.close();
  }

  // ---- Worker ----

  #waitForState(predicate, timeoutMs) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#stateWaiters = this.#stateWaiters.filter((w) => w !== waiter);
        reject(new KriyaError('timeout', 'Timed out waiting for worker state.'));
      }, timeoutMs);
      const waiter = {
        predicate,
        resolve: (st) => {
          clearTimeout(timer);
          resolve(st);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      };
      this.#stateWaiters.push(waiter);
    });
  }

  #notifyStateWaiters(payload) {
    const keep = [];
    for (const w of this.#stateWaiters) {
      if (payload.state === 'error') {
        w.reject(new KriyaError('not_ready', payload.message || 'Worker entered error state.'));
      } else if (w.predicate(payload.state)) {
        w.resolve(payload);
      } else {
        keep.push(w);
      }
    }
    this.#stateWaiters = keep;
  }

  #rejectStateWaiters(err) {
    const waiters = this.#stateWaiters;
    this.#stateWaiters = [];
    for (const w of waiters) w.reject(err);
  }

  async #workerStart({ engine, model, effort = '', instructions = '' }) {
    await this.#withWorker();
    // How the worker was before (told right after the welcome) is not the answer to this start.
    await Promise.race([this.#firstState, new Promise((r) => setTimeout(r, 1000))]);
    const waitReady = this.#waitForState((s) => s === 'ready' || s === 'busy', START_MS);
    this.#sendRaw({
      type: 'worker.start',
      engine: String(engine ?? ''),
      model: String(model ?? ''),
      effort: String(effort ?? ''),
      instructions: String(instructions ?? ''),
    });
    return waitReady;
  }

  /** Connected, with a key that may use a worker. */
  async #withWorker() {
    await this.connect();
    if (!this.#welcome.permissions.includes('worker')) throw new KriyaError('not_allowed', 'This app key may not use an AI worker. Make a new key that allows it in Kriya’s Settings, under Connected apps.');
  }

  async #workerSend(text, { id, onDelta, signal } = {}) {
    if (this.#ended) throw this.#ended; // only start() or connect() tries again
    const msgId = id ? String(id) : makeId('w');
    if (!SEND_ID_RE.test(msgId)) throw new KriyaError('bad_request', 'id: at most 64 letters, digits or - _ . :');
    await this.#withWorker();
    if (signal?.aborted) throw new KriyaError('aborted', 'Request was aborted.');

    return new Promise((resolve, reject) => {
      const onAbort = () => {
        this.#pendingSends.delete(msgId);
        reject(new KriyaError('aborted', 'Request was aborted.'));
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });

      this.#pendingSends.set(msgId, {
        line: this.#line,
        onDelta,
        resolve: (val) => {
          signal?.removeEventListener('abort', onAbort);
          resolve(val);
        },
        reject: (err) => {
          signal?.removeEventListener('abort', onAbort);
          reject(err);
        },
      });

      try {
        this.#sendRaw({ type: 'worker.send', id: msgId, text: String(text ?? '') });
      } catch (err) {
        this.#pendingSends.delete(msgId);
        signal?.removeEventListener('abort', onAbort);
        reject(err);
      }
    });
  }

  async #workerStop() {
    if (!this.#connected) {
      this.#workerState = 'off';
      return { state: 'off' };
    }
    if (this.#workerState === 'off') return { state: 'off' };
    const waitOff = this.#waitForState((s) => s === 'off', 5000);
    this.#sendRaw({ type: 'worker.stop' });
    return waitOff;
  }
}

export const KriyaClient = Kriya;
export function createClient(opts) {
  return new Kriya(opts);
}
export default Kriya;
