// Shared Live Captions backend controller (used by both the Electron main process and the OS-view tool backend).
// Owns the Kriya SDK client and private app key; never exposes the key to the UI page.

import { Kriya } from '../../../js/kriya.mjs';
import { clearConfig, publicConfig, readConfig, writeConfig } from './config.mjs';
import { TOOL_SPECS, WORKER_INSTRUCTIONS } from './instructions.mjs';
import { listSavedNotes, saveTranscriptNotes } from './notes.mjs';

export function createCaptionsCore({
  configFile,
  notesDir,
  fetch: customFetch,
  WebSocket: customWs,
  reconnect = true,
} = {}) {
  let config = readConfig(configFile);
  let client = null;
  let connection = 'disconnected'; // disconnected | connecting | connected | reconnecting | error
  let workerState = 'off';
  let appInfo = null;
  let permissions = [];
  let lastError = '';
  let nextSeq = 0;
  let nextTranslateSeq = 1;
  let draining = false;
  const entries = [];
  const listeners = new Set();

  function emit(event) {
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

  function makeClient(cfg) {
    const c = new Kriya({
      url: cfg.url,
      key: cfg.key,
      reconnect,
      fetch: customFetch,
      WebSocket: customWs,
    });

    c.registerTool(TOOL_SPECS[0], async (args) => {
      const title = typeof args?.title === 'string' && args.title.trim() ? args.title.trim() : 'Live Captions';
      const saved = saveTranscriptNotes({
        notesDir,
        title,
        entries: entries.map(snapshotEntry),
      });
      emit({ type: 'notes.saved', note: saved, savedNotes: listSavedNotes(notesDir) });
      return { saved: true, filename: saved.filename, count: saved.count };
    });

    c.registerTool(TOOL_SPECS[1], async () => {
      entries.length = 0;
      emit({ type: 'captions.cleared' });
      return { cleared: true };
    });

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

    c.on('close', ({ willReconnect }) => {
      connection = willReconnect ? 'reconnecting' : 'disconnected';
      emit({ type: 'connection', connection });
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
    connection = 'connecting';
    emit({ type: 'connection', connection });
    await c.connect();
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

  async function drainTranslations() {
    if (draining) return;
    draining = true;
    try {
      while (true) {
        const entry = entries.find((e) => e.seq === nextTranslateSeq);
        if (!entry) {
          // If an earlier entry was cleared (e.g. via clear_captions), advance to the oldest pending entry.
          const pending = entries.find((e) => e.seq > nextTranslateSeq && !e._translated);
          if (!pending) break;
          nextTranslateSeq = pending.seq;
          continue;
        }
        if (!entry._readyForTranslate) break;
        nextTranslateSeq += 1;
        entry._translated = true;

        if (entry.status === 'error' || !entry.english) continue;

        const c = requireClient();
        const translateStartAt = Date.now();
        entry.status = 'translating';
        emit({ type: 'entry.upsert', entry: snapshotEntry(entry) });

        try {
          const reply = await c.worker.send(entry.english, {
            id: entry.id,
            onDelta: (delta) => {
              if (!entries.includes(entry)) return;
              entry.hindi += delta;
              emit({ type: 'entry.delta', seq: entry.seq, id: entry.id, delta, hindi: entry.hindi });
            },
          });
          const now = Date.now();
          entry.hindi = reply.text;
          entry.translateMs = Math.max(1, now - translateStartAt);
          entry.totalMs = Math.max(1, now - entry.phraseEndedAt);
          entry.status = 'done';
          if (entries.includes(entry)) {
            emit({ type: 'entry.upsert', entry: snapshotEntry(entry) });
          }
        } catch (err) {
          entry.status = 'error';
          entry.error = err?.message || 'Translation failed.';
          if (entries.includes(entry)) {
            emit({ type: 'entry.upsert', entry: snapshotEntry(entry) });
          }
        }
      }
    } finally {
      draining = false;
    }
  }

  function submitAudio(wavBytes, { lang = 'en', phraseEndedAt = Date.now() } = {}) {
    const c = requireClient();
    const seq = ++nextSeq;
    const entry = {
      seq,
      id: `p_${seq}`,
      createdAt: Date.now(),
      phraseEndedAt: Number(phraseEndedAt) || Date.now(),
      english: '',
      hindi: '',
      status: 'listening',
      listenMs: null,
      translateMs: null,
      totalMs: null,
      error: null,
      _readyForTranslate: false,
      _translated: false,
    };
    entries.push(entry);
    emit({ type: 'entry.upsert', entry: snapshotEntry(entry) });

    const donePromise = (async () => {
      try {
        const heard = await c.listen(wavBytes, { lang });
        const english = String(heard?.text ?? '').trim();
        entry.listenMs = Math.max(1, Date.now() - entry.phraseEndedAt);
        entry.english = english;
        if (!english) {
          entry.status = 'done';
          entry.hindi = '';
          const idx = entries.indexOf(entry);
          if (idx >= 0) entries.splice(idx, 1);
          emit({ type: 'entry.removed', seq: entry.seq, id: entry.id });
        } else {
          entry.status = 'translating';
          if (entries.includes(entry)) emit({ type: 'entry.upsert', entry: snapshotEntry(entry) });
        }
      } catch (err) {
        entry.status = 'error';
        entry.error = err?.message || 'Speech recognition failed.';
        if (entries.includes(entry)) emit({ type: 'entry.upsert', entry: snapshotEntry(entry) });
      } finally {
        entry._readyForTranslate = true;
        await drainTranslations();
      }
      return snapshotEntry(entry);
    })();

    return { seq, id: entry.id, promise: donePromise };
  }

  function submitText(text) {
    requireClient();
    const clean = String(text ?? '').trim();
    if (!clean) throw Object.assign(new Error('Enter text or a command.'), { code: 'bad_request', status: 400 });
    const seq = ++nextSeq;
    const now = Date.now();
    const entry = {
      seq,
      id: `p_${seq}`,
      createdAt: now,
      phraseEndedAt: now,
      english: clean,
      hindi: '',
      status: 'translating',
      listenMs: 0,
      translateMs: null,
      totalMs: null,
      error: null,
      _readyForTranslate: true,
      _translated: false,
    };
    entries.push(entry);
    emit({ type: 'entry.upsert', entry: snapshotEntry(entry) });
    const promise = drainTranslations().then(() => snapshotEntry(entry));
    return { seq, id: entry.id, promise };
  }

  function subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function dispose() {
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
