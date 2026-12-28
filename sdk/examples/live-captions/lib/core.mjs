// Shared Live Captions backend controller (used by both the Electron main process and the OS-view tool backend).
// Owns the Kriya SDK client and private app key; never exposes the key to the UI page.

import { Kriya } from './kriya.mjs'; // a copy of sdk/js/kriya.mjs: a tool of Kriya sees only its own folder
import { readCaptions, writeCaptions } from './captions.mjs';
import { clearConfig, publicConfig, readConfig, writeConfig } from './config.mjs';
import { TOOL_SPECS, WORKER_INSTRUCTIONS } from './instructions.mjs';
import { listSavedNotes, saveTranscriptNotes } from './notes.mjs';

/** What is said or typed as a command, and nothing else around it: "Save as notes.", "please clear the captions". */
const COMMANDS = [
  ['save_notes', /^(please )?save (this |these |it |all )?(as |the |my |to )*notes?( please)?$/],
  ['clear_captions', /^(please )?clear (all |the |my )*(captions?|screen)( please)?$/],
];
export function commandOf(text) {
  const t = String(text ?? '').toLowerCase().replace(/[^a-z ]+/g, ' ').replace(/ +/g, ' ').trim();
  return COMMANDS.find(([, re]) => re.test(t))?.[0] ?? null;
}

/** Kriya takes four recordings of an app at a time; one place is left for a second try. */
const LISTENING_AT_ONCE = 3;
const RUN = Math.random().toString(36).slice(2, 8); // the ids of this run: a late answer to an earlier one is not taken for ours

export function createCaptionsCore({
  configFile,
  notesDir,
  captionsFile = null, // what was said and shown, kept over a restart
  suggestedUrl = '',
  fetch: customFetch,
  WebSocket: customWs,
  reconnect = true,
} = {}) {
  let config = readConfig(configFile);
  let client = null;
  let connection = 'disconnected'; // disconnected | connecting | connected | reconnecting | ended
  let workerState = 'off';
  let appInfo = null;
  let permissions = [];
  let lastError = '';
  const kept = readCaptions(captionsFile);
  let nextSeq = kept.at(-1)?.seq ?? 0;
  let draining = false;
  let current = null; // the entry the worker is on
  let listening = 0;
  const listenLine = [];
  const entries = kept.map((e) => ({ ...e, id: `p_${RUN}_k${e.seq}`, error: e.error ?? null })); // what is shown and saved
  const queue = []; // not translated yet, commands too
  const listeners = new Set();

  let saving = null;
  function save() {
    clearTimeout(saving);
    saving = null;
    writeCaptions(captionsFile, entries.map(snapshotEntry));
  }
  const KEPT = new Set(['entry.upsert', 'entry.removed', 'captions.cleared']);

  function emit(event) {
    if (captionsFile && KEPT.has(event.type)) saving ??= setTimeout(save, 250);
    for (const fn of [...listeners]) {
      try {
        fn(event);
      } catch {
        // Subscriber errors must not break event fanout.
      }
    }
  }

  function snapshotEntry(e) {
    return {
      seq: e.seq,
      id: e.id,
      createdAt: e.createdAt,
      english: e.english,
      hindi: e.hindi,
      status: e.status,
      listenMs: e.listenMs,
      translateMs: e.translateMs,
      totalMs: e.totalMs,
      error: e.error,
    };
  }

  function getPublicState() {
    return {
      config: publicConfig(config),
      suggestedUrl,
      connection,
      workerState,
      app: appInfo,
      permissions: [...permissions],
      lastError,
      entries: entries.map(snapshotEntry),
      savedNotes: listSavedNotes(notesDir),
    };
  }

  function broadcastState() {
    emit({ type: 'state', state: getPublicState() });
  }

  /** Carries out a command on the captions said before it. */
  function run(name, seq, args) {
    if (name === 'clear_captions') {
      for (let i = entries.length - 1; i >= 0; i--) if (entries[i].seq <= seq) entries.splice(i, 1);
      emit({ type: 'captions.cleared', upTo: Number.isFinite(seq) ? seq : nextSeq });
      return { cleared: true };
    }
    const title = typeof args?.title === 'string' && args.title.trim() ? args.title.trim() : 'Live Captions';
    const saved = saveTranscriptNotes({ notesDir, title, entries: entries.filter((e) => e.seq < seq).map(snapshotEntry) });
    emit({ type: 'notes.saved', note: saved, savedNotes: listSavedNotes(notesDir) });
    return { saved: true, filename: saved.filename, count: saved.count };
  }

  function show(entry) {
    if (entries.includes(entry)) emit({ type: 'entry.upsert', entry: snapshotEntry(entry) });
  }
  function hide(entry) {
    const i = entries.indexOf(entry);
    if (i < 0) return;
    entries.splice(i, 1);
    emit({ type: 'entry.removed', seq: entry.seq, id: entry.id });
  }

  function makeClient(cfg) {
    const c = new Kriya({
      url: cfg.url,
      key: cfg.key,
      reconnect,
      fetch: customFetch,
      WebSocket: customWs,
    });

    // The worker found a command in what was said: that phrase is no caption.
    for (const spec of TOOL_SPECS) {
      c.registerTool(spec, async (args) => {
        const by = current;
        if (by) (by.ran = true), hide(by);
        return run(spec.name, by?.seq ?? Infinity, args);
      });
    }

    c.on('welcome', (w) => {
      connection = 'connected';
      appInfo = w.app;
      permissions = [...(w.permissions ?? [])];
      lastError = '';
      emit({ type: 'connection', connection, app: appInfo, permissions });
    });

    c.on('reconnecting', ({ attempt, delayMs }) => {
      connection = 'reconnecting';
      emit({ type: 'connection', connection, attempt, delayMs });
    });

    c.on('reconnected', (w) => {
      connection = 'connected';
      appInfo = w.app;
      permissions = [...(w.permissions ?? [])];
      lastError = '';
      emit({ type: 'connection', connection, app: appInfo, permissions });
    });

    c.on('close', ({ willReconnect, error }) => {
      connection = willReconnect ? 'reconnecting' : error ? 'ended' : 'disconnected';
      if (!willReconnect) workerState = 'off';
      emit({ type: 'connection', connection, workerState, ...(error ? { message: error.message } : {}) });
    });

    c.on('worker.state', (st) => {
      workerState = st.state;
      emit({ type: 'worker.state', state: st.state, message: st.message || '' });
    });

    c.on('error', (err) => {
      lastError = err?.message || 'Kriya error.';
      emit({ type: 'error', code: err?.code || 'error', message: lastError });
    });

    return c;
  }

  function attachClient(cfg) {
    if (client) {
      client.close();
      client = null;
    }
    connection = 'disconnected';
    workerState = 'off';
    appInfo = null;
    permissions = [];
    lastError = '';
    if (cfg) client = makeClient(cfg);
  }

  if (config) attachClient(config);

  function requireClient() {
    if (!client || !config) {
      throw Object.assign(new Error('Connect to Kriya first with your address and app key.'), { code: 'no_key', status: 400 });
    }
    return client;
  }

  async function saveConfig({ url, key }) {
    const temp = makeClient({ url: String(url ?? '').trim(), key: String(key ?? '').trim() });
    let status;
    try {
      status = await temp.status();
    } finally {
      temp.close();
    }
    const missing = [['listen', 'Listen'], ['worker', 'AI worker']].filter(([p]) => !status.permissions?.includes(p)).map(([, label]) => `“${label}”`);
    if (missing.length) throw Object.assign(new Error(`This key does not allow ${missing.join(' and ')}. Make a new key with it in Kriya’s Settings, under Connected apps.`), { code: 'not_allowed', status: 400 });
    config = writeConfig(configFile, { url, key });
    attachClient(config);
    appInfo = status.app ?? null;
    permissions = [...(status.permissions ?? [])];
    broadcastState();
    return { ok: true, config: publicConfig(config), status };
  }

  function resetConfig() {
    clearConfig(configFile);
    config = null;
    entries.length = 0; // Forget: what was said goes too
    if (captionsFile) save();
    attachClient(null);
    broadcastState();
    return { ok: true, config: publicConfig(null) };
  }

  async function status() {
    const c = requireClient();
    const st = await c.status();
    appInfo = st.app ?? appInfo;
    permissions = [...(st.permissions ?? permissions)];
    return st;
  }

  async function engines() {
    const c = requireClient();
    return c.engines();
  }

  async function saveLastEngine(choice) {
    const c = requireClient();
    await c.saveLastEngine(choice);
    return { ok: true };
  }

  async function startWorker(choice) {
    const c = requireClient();
    if (!c.connected) {
      connection = 'connecting';
      emit({ type: 'connection', connection });
      try {
        await c.connect();
      } catch (err) {
        if (connection === 'connecting') emit({ type: 'connection', connection: (connection = 'disconnected') });
        throw err;
      }
    }
    await c.worker.start({
      engine: choice.engine,
      model: choice.model,
      effort: choice.effort ?? '',
      instructions: WORKER_INSTRUCTIONS,
    });
    workerState = c.worker.state;
    return { ok: true, workerState };
  }

  async function stopWorker() {
    if (!client) return { ok: true, workerState: 'off' };
    await client.worker.stop();
    workerState = client.worker.state;
    return { ok: true, workerState };
  }

  /** Recordings go to Kriya a few at a time, first come first served. */
  async function listen(c, wavBytes, lang) {
    if (listening >= LISTENING_AT_ONCE) await new Promise((go) => listenLine.push(go));
    else listening += 1;
    try {
      for (let again = 0; ; again++) {
        try {
          return await c.listen(wavBytes, { lang });
        } catch (err) {
          if (err?.code !== 'busy' || again === 3) throw err;
          await new Promise((r) => setTimeout(r, 1000));
        }
      }
    } finally {
      const next = listenLine.shift();
      if (next) next();
      else listening -= 1;
    }
  }

  /** One phrase after the other, in the order they were said. */
  async function drainTranslations() {
    if (draining) return;
    draining = true;
    try {
      while (queue[0]?.heard) {
        const entry = queue.shift();
        if (entry.english && entry.status !== 'error') await translate(entry);
        entry.finish(snapshotEntry(entry));
      }
    } finally {
      draining = false;
    }
  }

  async function translate(entry) {
    const startedAt = Date.now();
    current = entry;
    try {
      const reply = await requireClient().worker.send(entry.english, {
        id: entry.id,
        onDelta: (delta) => {
          entry.hindi += delta;
          if (entries.includes(entry)) emit({ type: 'entry.delta', seq: entry.seq, id: entry.id, delta, hindi: entry.hindi });
        },
      });
      entry.hindi = reply.text;
      entry.translateMs = Math.max(1, Date.now() - startedAt);
      entry.totalMs = Math.max(1, Date.now() - entry.phraseEndedAt);
      entry.status = 'done';
    } catch (err) {
      entry.status = 'error';
      entry.error = err?.message || 'Translation failed.';
    } finally {
      current = null;
    }
    // A plain command is carried out in any case, also when the worker did not call the tool or did not answer.
    if (entry.command && !entry.ran) run(entry.command, entry.seq);
    show(entry);
  }

  function add(phraseEndedAt, english, status) {
    const seq = ++nextSeq;
    const entry = {
      seq,
      id: `p_${RUN}_${seq}`,
      createdAt: Date.now(),
      phraseEndedAt,
      english,
      hindi: '',
      status,
      listenMs: english ? 0 : null,
      translateMs: null,
      totalMs: null,
      error: null,
      command: commandOf(english),
      ran: false,
      heard: Boolean(english),
    };
    const promise = new Promise((r) => (entry.finish = r));
    queue.push(entry);
    if (!entry.command) entries.push(entry), show(entry);
    return { entry, promise };
  }

  function submitAudio(wavBytes, { lang = 'en', phraseEndedAt = Date.now() } = {}) {
    const c = requireClient();
    const { entry, promise } = add(Number(phraseEndedAt) || Date.now(), '', 'listening');
    void (async () => {
      try {
        const text = String((await listen(c, wavBytes, lang))?.text ?? '').trim();
        entry.listenMs = Math.max(1, Date.now() - entry.phraseEndedAt);
        entry.english = text;
        entry.status = text ? 'translating' : 'done';
        entry.command = commandOf(text);
        if (!text || entry.command) hide(entry);
      } catch (err) {
        entry.status = 'error';
        entry.error = err?.message || 'Speech recognition failed.';
      }
      show(entry);
      entry.heard = true;
      await drainTranslations();
    })();
    return { seq: entry.seq, id: entry.id, promise };
  }

  function submitText(text) {
    requireClient();
    const clean = String(text ?? '').trim();
    if (!clean) throw Object.assign(new Error('Enter text or a command.'), { code: 'bad_request', status: 400 });
    const { entry, promise } = add(Date.now(), clean, 'translating');
    void drainTranslations();
    return { seq: entry.seq, id: entry.id, promise };
  }

  function subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function dispose() {
    if (saving) save();
    if (client) {
      client.close();
      client = null;
    }
    listeners.clear();
  }

  return {
    getPublicState,
    saveConfig,
    resetConfig,
    status,
    engines,
    saveLastEngine,
    startWorker,
    stopWorker,
    submitAudio,
    submitText,
    listNotes: () => listSavedNotes(notesDir),
    subscribe,
    dispose,
  };
}
