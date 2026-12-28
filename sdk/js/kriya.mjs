// Kriya SDK v1 JavaScript client (Node 22+ and browsers, zero dependencies).
// Implements CONTRACT.md: Bearer HTTP endpoints + WebSocket /api/sdk/v1/connect.

const TOOL_NAME_RE = /^[a-z][a-z0-9_]{0,40}$/;
const MAX_TOOLS = 32;
const FATAL_AUTH_CODES = new Set(['no_key', 'bad_key', 'not_allowed']);

/** Error returned by Kriya SDK HTTP or WebSocket endpoints. Never includes the app key. */
export class KriyaError extends Error {
  constructor(code, message, status = null) {
    super(String(message || code || 'Kriya request failed.'));
    this.name = 'KriyaError';
    this.code = String(code || 'bad_request');
    if (status != null) this.status = status;
  }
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
  const u = new URL('/api/sdk/v1/connect', `${baseUrl}/`);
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
  #authFailed = false;
  #attempt = 0;
  #reconnectTimer = null;
  #connectPromise = null;
  #welcome = null;
  #workerState = 'off';
  #listeners = new Map();
  #tools = new Map();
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

  async #handleToolCall(msg) {
    const callId = String(msg.callId ?? '');
    const name = String(msg.name ?? '');
    const args = msg.args ?? {};
    this.#emit('tool.call', { callId, name, args });

    const tool = this.#tools.get(name);
    if (!tool) {
      this.#sendRaw({ type: 'tool.result', callId, ok: false, error: `Unknown tool "${name}".` });
      return;
    }

    try {
      if (tool.confirm) {
        if (!this.#onConfirm) {
          this.#sendRaw({ type: 'tool.result', callId, ok: false, error: 'Action needs confirmation, which is not configured.' });
          return;
        }
        const ok = await this.#onConfirm({ callId, name, description: tool.description, args });
        if (!ok) {
          this.#sendRaw({ type: 'tool.result', callId, ok: false, error: 'Action was declined by the user.' });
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
      this.#sendRaw({ type: 'tool.result', callId, ok: true, result: result ?? null });
    } catch (err) {
      this.#sendRaw({ type: 'tool.result', callId, ok: false, error: err?.message || 'Tool failed.' });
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
    this.#authFailed = false;
    clearTimeout(this.#reconnectTimer);
    this.#reconnectTimer = null;

    this.#connectPromise = new Promise((resolve, reject) => {
      let settled = false;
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
          if (FATAL_AUTH_CODES.has(err.code)) this.#authFailed = true;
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
          return;
        }

        if (msg.type === 'worker.text') {
          const id = String(msg.id ?? '');
          const delta = String(msg.delta ?? '');
          this.#emit('worker.text', { id, delta });
          this.#pendingSends.get(id)?.onDelta?.(delta);
          return;
        }

        if (msg.type === 'worker.done') {
          const id = String(msg.id ?? '');
          const text = String(msg.text ?? '');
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
          this.#emit('worker.failed', { id, message });
          const p = this.#pendingSends.get(id);
          if (p) {
            this.#pendingSends.delete(id);
            p.reject(new KriyaError('worker_failed', message));
          }
          return;
        }

        if (msg.type === 'tool.call') {
          void this.#handleToolCall(msg);
        }
      });

      ws.addEventListener('error', () => {
        if (!settled) {
          done(reject, new KriyaError('disconnected', 'Could not connect to Kriya.'));
        }
      });

      ws.addEventListener('close', (ev) => {
        const wasCurrent = this.#ws === ws;
        if (wasCurrent) {
          this.#ws = null;
          this.#connected = false;
        }
        const err = new KriyaError(
          this.#authFailed ? 'bad_key' : 'disconnected',
          this.#authFailed ? 'Connection closed because the app key is not valid.' : 'Connection to Kriya closed.',
        );
        if (!settled) done(reject, err);

        for (const [id, p] of this.#pendingSends) {
          this.#pendingSends.delete(id);
          p.reject(err);
        }
        this.#rejectStateWaiters(err);

        const willReconnect = wasCurrent && this.#reconnect && !this.#closed && !this.#authFailed;
        this.#emit('close', { code: ev.code ?? 1006, reason: ev.reason ?? '', willReconnect });
        if (willReconnect) this.#scheduleReconnect();
      });
    });

    return this.#connectPromise;
  }

  #scheduleReconnect() {
    clearTimeout(this.#reconnectTimer);
    const delayMs = Math.min(this.#reconnectMaxMs, this.#reconnectBaseMs * 2 ** this.#attempt);
    this.#attempt += 1;
    this.#emit('reconnecting', { attempt: this.#attempt, delayMs });
    this.#reconnectTimer = setTimeout(() => {
      if (this.#closed || this.#authFailed) return;
      this.connect().catch(() => {
        if (!this.#closed && !this.#authFailed && !this.#connected) {
          this.#scheduleReconnect();
        }
      });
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

  #waitForState(predicate, timeoutMs = 15_000) {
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
    await this.connect();
    const waitReady = this.#waitForState((s) => s === 'ready' || s === 'busy');
    this.#sendRaw({
      type: 'worker.start',
      engine: String(engine ?? ''),
      model: String(model ?? ''),
      effort: String(effort ?? ''),
      instructions: String(instructions ?? ''),
    });
    return waitReady;
  }

  async #workerSend(text, { id, onDelta, signal } = {}) {
    await this.connect();
    const msgId = id ? String(id) : makeId('w');
    if (signal?.aborted) throw new KriyaError('aborted', 'Request was aborted.');

    return new Promise((resolve, reject) => {
      const onAbort = () => {
        this.#pendingSends.delete(msgId);
        reject(new KriyaError('aborted', 'Request was aborted.'));
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });

      this.#pendingSends.set(msgId, {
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
