// Shared Live Captions page logic for both shells:
//   (a) Electron desktop window (uses window.captionsBridge IPC exposed by desktop/preload.cjs)
//   (b) Kriya OS-view tool (uses relative HTTP fetch('api/...') + NDJSON stream fetch('api/events'))
//
// Security invariant: the app key is NEVER stored in JS variables after submission, NEVER written to
// localStorage / sessionStorage / IndexedDB / cookies / URLs, and NEVER returned by the backend.

import { createPhraseRecorder, micMessage } from './audio.js';

const $ = (id) => document.getElementById(id);

const params = new URLSearchParams(location.search);
if (params.get('os') === '1') document.body.classList.add('os-embedded');

// ---- Transport abstraction (Electron IPC vs relative HTTP backend) ----

function createHttpTransport() {
  async function call(path, init = {}) {
    const res = await fetch(path, { cache: 'no-store', ...init });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error?.message || data?.error || `Request failed (${res.status})`);
    }
    return data;
  }

  return {
    isDesktop: false,
    getState: () => call('api/state'),
    saveConfig: ({ url, key }) =>
      call('api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, key }),
      }),
    resetConfig: () => call('api/config', { method: 'DELETE' }),
    engines: () => call('api/engines'),
    saveLastEngine: (choice) =>
      call('api/engines/last', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(choice),
      }),
    startWorker: (choice) =>
      call('api/worker/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(choice),
      }),
    stopWorker: () => call('api/worker/stop', { method: 'POST' }),
    submitAudio: (wavBuffer, { lang = 'en', phraseEndedAt = Date.now() } = {}) =>
      call(`api/listen?lang=${encodeURIComponent(lang)}&endedAt=${encodeURIComponent(String(phraseEndedAt))}`, {
        method: 'POST',
        headers: { 'Content-Type': 'audio/wav' },
        body: wavBuffer,
      }),
    submitText: (text) =>
      call('api/text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      }),
    subscribe(onEvent) {
      let stopped = false;
      let ctrl = null;
      async function loop() {
        while (!stopped) {
          ctrl = new AbortController();
          try {
            const res = await fetch('api/events', { cache: 'no-store', signal: ctrl.signal });
            if (!res.ok || !res.body) throw new Error('Stream unavailable');
            const reader = res.body.getReader();
            const dec = new TextDecoder();
            let buf = '';
            while (!stopped) {
              const { value, done } = await reader.read();
              if (done) break;
              buf += dec.decode(value, { stream: true });
              let nl;
              while ((nl = buf.indexOf('\n')) >= 0) {
                const line = buf.slice(0, nl).trim();
                buf = buf.slice(nl + 1);
                if (!line) continue;
                try {
                  onEvent(JSON.parse(line));
                } catch {
                  // Ignore malformed event lines.
                }
              }
            }
          } catch {
            // Retry stream after brief pause.
          }
          if (!stopped) await new Promise((r) => setTimeout(r, 800));
        }
      }
      void loop();
      return () => {
        stopped = true;
        ctrl?.abort();
      };
    },
  };
}

function createDesktopTransport(bridge) {
  return {
    isDesktop: true,
    getState: () => bridge.getState(),
    saveConfig: ({ url, key }) => bridge.saveConfig({ url, key }),
    resetConfig: () => bridge.resetConfig(),
    engines: () => bridge.engines(),
    saveLastEngine: (choice) => bridge.saveLastEngine(choice),
    startWorker: (choice) => bridge.startWorker(choice),
    stopWorker: () => bridge.stopWorker(),
    submitAudio: (wavBuffer, opts) => bridge.submitAudio(wavBuffer, opts),
    submitText: (text) => bridge.submitText(text),
    setAlwaysOnTop: (on) => bridge.setAlwaysOnTop(on),
    getAlwaysOnTop: () => bridge.getAlwaysOnTop(),
    subscribe: (onEvent) => bridge.onEvent(onEvent),
  };
}

const transport = globalThis.captionsBridge ? createDesktopTransport(globalThis.captionsBridge) : createHttpTransport();

// ---- App UI state (no key ever stored here) ----

const state = {
  view: 'setup', // setup | start | captions
  config: { configured: false, url: '' },
  connection: 'disconnected',
  workerState: 'off',
  app: null,
  entries: [],
  showTiming: true,
  theme: params.get('theme') || 'auto', // auto | light | dark
  pinned: true,
  micOn: false,
  toastTimer: null,
};

const el = {
  statusPill: $('status-pill'),
  btnPin: $('btn-pin'),
  btnTiming: $('btn-timing'),
  btnTheme: $('btn-theme'),
  btnSetup: $('btn-setup'),
  viewSetup: $('view-setup'),
  viewStart: $('view-start'),
  viewCaptions: $('view-captions'),
  setupForm: $('setup-form'),
  setupError: $('setup-error'),
  inputUrl: $('input-url'),
  inputKey: $('input-key'),
  btnConnect: $('btn-connect'),
  btnSetupCancel: $('btn-setup-cancel'),
  btnForget: $('btn-forget'),
  startEl: $('start-el'),
  startServerLabel: $('start-server-label'),
  btnChangeServer: $('btn-change-server'),
  timingBar: $('timing-bar'),
  timingSummary: $('timing-summary'),
  appToast: $('app-toast'),
  appError: $('app-error'),
  captionStream: $('caption-stream'),
  emptyState: $('empty-state'),
  btnMic: $('btn-mic'),
  micMeter: $('mic-meter'),
  btnSaveNotes: $('btn-save-notes'),
  btnClear: $('btn-clear'),
  cmdForm: $('cmd-form'),
  cmdInput: $('cmd-input'),
  btnSend: $('btn-send'),
};

// ---- Theme & timing toggles ----

function applyTheme(mode) {
  state.theme = mode;
  if (mode === 'light' || mode === 'dark') {
    document.documentElement.setAttribute('data-theme', mode);
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
  const labels = { auto: 'Theme: Auto', light: 'Theme: Light', dark: 'Theme: Dark' };
  el.btnTheme.textContent = labels[mode] || 'Theme';
  syncUpaState();
}

function applyTiming(on) {
  state.showTiming = Boolean(on);
  document.body.classList.toggle('hide-timing', !state.showTiming);
  el.timingBar.hidden = !state.showTiming;
  el.btnTiming.setAttribute('aria-pressed', String(state.showTiming));
  el.btnTiming.textContent = state.showTiming ? 'Speed: On' : 'Speed: Off';
  syncUpaState();
}

// Only what is new is told: Kriya sends every change back to all pages of the app, and an answer to that would never end.
let told = '';
let hearing = false;
function syncUpaState() {
  if (!globalThis.UPA?.setState || hearing) return;
  const now = { view: state.view, showTiming: state.showTiming, theme: state.theme, captionCount: state.entries.length };
  const text = JSON.stringify(now);
  if (text === told) return;
  told = text;
  Promise.resolve(globalThis.UPA.setState(now)).catch(() => {});
}

// ---- Status & notifications ----

function paintStatus() {
  let label = 'Not connected';
  let st = 'off';
  if (!state.config.configured) {
    label = 'Setup needed';
    st = 'off';
  } else if (state.connection === 'ended') {
    label = 'Not connected';
    st = 'error';
  } else if (state.connection === 'reconnecting') {
    label = 'Reconnecting…';
    st = 'reconnecting';
  } else if (state.workerState === 'error') {
    label = 'Worker error';
    st = 'error';
  } else if (state.micOn) {
    label = 'Listening';
    st = 'listening';
  } else if (state.workerState === 'busy') {
    label = 'Translating…';
    st = 'busy';
  } else if (state.workerState === 'ready') {
    label = 'Ready';
    st = 'ready';
  } else if (state.workerState === 'starting' || state.connection === 'connecting') {
    label = 'Starting…';
    st = 'starting';
  } else if (state.config.configured) {
    label = 'Connected';
    st = 'off';
  }
  el.statusPill.textContent = label;
  el.statusPill.dataset.state = st;
}

function showToast(msg) {
  clearTimeout(state.toastTimer);
  if (!msg) {
    el.appToast.hidden = true;
    return;
  }
  el.appToast.textContent = msg;
  el.appToast.hidden = false;
  state.toastTimer = setTimeout(() => {
    el.appToast.hidden = true;
  }, 5000);
}

function showAppError(msg) {
  if (!msg) {
    el.appError.hidden = true;
    el.appError.textContent = '';
    return;
  }
  el.appError.textContent = msg;
  el.appError.hidden = false;
}

// ---- View routing ----

function showView(next) {
  state.view = next;
  el.viewSetup.hidden = next !== 'setup';
  el.viewStart.hidden = next !== 'start';
  el.viewCaptions.hidden = next !== 'captions';

  if (next === 'setup') {
    el.setupError.hidden = true;
    el.inputUrl.value = state.config.url || state.suggestedUrl || 'http://127.0.0.1:8810';
    el.inputKey.value = ''; // Never pre-fill or retain any key
    el.btnSetupCancel.hidden = !state.config.configured;
    el.btnForget.hidden = !state.config.configured;
  }

  if (next === 'start') {
    el.startServerLabel.textContent = state.config.url ? `Kriya: ${state.config.url}` : '';
    // The first time it may count down and start by itself; shown again it waits for the user.
    if (el.startEl.source) void el.startEl.open({ wait: true });
    else {
      el.startEl.source = {
        engines: () => transport.engines(),
        save: (choice) => transport.saveLastEngine(choice),
        start: (choice) => transport.startWorker(choice),
      };
    }
  } else {
    el.startEl.hold(); // nothing starts from a screen that is not shown
  }

  paintStatus();
  syncUpaState();
}

// ---- Caption rendering (strictly ordered by seq) ----

function upsertEntry(entry) {
  const idx = state.entries.findIndex((e) => e.seq === entry.seq);
  if (idx >= 0) state.entries[idx] = { ...state.entries[idx], ...entry };
  else state.entries.push(entry);
  state.entries.sort((a, b) => a.seq - b.seq);
  renderCaptions();
}

function updateDelta({ seq, hindi }) {
  const item = state.entries.find((e) => e.seq === seq);
  if (!item) return;
  item.hindi = hindi;
  const node = el.captionStream.querySelector(`[data-seq="${seq}"] .caption-hi`);
  if (node) {
    node.classList.remove('pending');
    node.textContent = hindi;
  }
}

function removeEntry(seq) {
  const idx = state.entries.findIndex((e) => e.seq === seq);
  if (idx >= 0) {
    state.entries.splice(idx, 1);
    renderCaptions();
  }
}

function formatTiming(e) {
  const parts = [];
  if (e.listenMs != null) parts.push(`EN ${e.listenMs} ms`);
  if (e.totalMs != null) parts.push(`HI ${e.totalMs} ms`);
  return parts.join(' · ');
}

// The newest caption stays in view, also when the notice opens or the window changes its size, unless the user scrolled up.
let atEnd = true;
const toEnd = () => (el.captionStream.scrollTop = el.captionStream.scrollHeight);
el.captionStream.addEventListener('scroll', () => {
  const s = el.captionStream;
  atEnd = s.scrollHeight - s.scrollTop - s.clientHeight < 64;
});
new ResizeObserver(() => atEnd && toEnd()).observe(el.captionStream);

function renderCaptions() {
  const stream = el.captionStream;
  const nearBottom = atEnd;

  el.emptyState.hidden = state.entries.length > 0;
  for (const child of [...stream.querySelectorAll('.caption-card')]) {
    const seq = Number(child.dataset.seq);
    if (!state.entries.some((e) => e.seq === seq)) child.remove();
  }

  let latestSpoken = null;
  let latestDone = null;
  for (const entry of state.entries) {
    if (entry.status === 'done' && entry.totalMs != null) {
      latestDone = entry;
      if ((entry.listenMs ?? 0) > 0) latestSpoken = entry;
    }
    let card = stream.querySelector(`.caption-card[data-seq="${entry.seq}"]`);
    if (!card) {
      card = document.createElement('article');
      card.className = 'caption-card';
      card.dataset.seq = String(entry.seq);

      const meta = document.createElement('div');
      meta.className = 'caption-meta';

      const enWrap = document.createElement('div');
      enWrap.className = 'caption-en-wrap';

      const seqSpan = document.createElement('span');
      seqSpan.className = 'caption-seq';

      const enSpan = document.createElement('span');
      enSpan.className = 'caption-en';

      enWrap.append(seqSpan, enSpan);

      const timingSpan = document.createElement('span');
      timingSpan.className = 'caption-timing';

      meta.append(enWrap, timingSpan);

      const hiP = document.createElement('p');
      hiP.className = 'caption-hi';
      hiP.setAttribute('lang', 'hi');

      card.append(meta, hiP);
      stream.append(card);
    }

    card.dataset.status = entry.status;
    // Its place among the captions: a command or a silent phrase leaves no gap.
    card.querySelector('.caption-seq').textContent = `#${state.entries.indexOf(entry) + 1}`;
    const enSpan = card.querySelector('.caption-en');
    const timingSpan = card.querySelector('.caption-timing');
    const hiP = card.querySelector('.caption-hi');

    enSpan.textContent = entry.english || (entry.status === 'listening' ? 'Listening to phrase…' : '');
    timingSpan.textContent = formatTiming(entry);

    if (entry.status === 'error') {
      hiP.classList.add('pending');
      hiP.textContent = entry.error || 'Could not translate this phrase.';
    } else if (entry.hindi) {
      hiP.classList.remove('pending');
      hiP.textContent = entry.hindi;
    } else if (entry.status === 'listening') {
      hiP.classList.add('pending');
      hiP.textContent = 'Transcribing English…';
    } else {
      hiP.classList.add('pending');
      hiP.textContent = 'Translating to Hindi…';
    }
  }

  // Keep DOM strictly in sequence order
  const ordered = state.entries
    .map((e) => stream.querySelector(`.caption-card[data-seq="${e.seq}"]`))
    .filter(Boolean);
  for (const node of ordered) stream.append(node);

  const shownDelay = latestSpoken || latestDone;
  if (shownDelay) {
    el.timingSummary.textContent = `EN ${shownDelay.listenMs ?? 0} ms · HI ${shownDelay.totalMs} ms (translate ${shownDelay.translateMs ?? 0} ms)`;
  } else if (state.entries.length === 0) {
    el.timingSummary.textContent = 'Waiting for speech…';
  }

  if (nearBottom) {
    toEnd();
    requestAnimationFrame(toEnd);
  }
  syncUpaState();
}

// ---- Microphone capture ----

const pauseMs = Math.max(200, Math.min(3000, Number(params.get('pauseMs')) || 550));
const recorder = createPhraseRecorder({
  pauseMs,
  onLevel(lvl) {
    el.micMeter.style.width = `${Math.round(lvl * 100)}%`;
  },
  onPhrase({ wav, endedAt }) {
    showAppError('');
    transport.submitAudio(wav, { lang: 'en', phraseEndedAt: endedAt }).catch((err) => {
      showAppError(err?.message || 'Could not send audio to Kriya.');
    });
  },
  onError(err) {
    state.micOn = false;
    updateMicButton();
    showAppError(micMessage(err));
  },
  onEnded(words) {
    state.micOn = false;
    updateMicButton();
    showAppError(words);
  },
});

function updateMicButton() {
  el.btnMic.textContent = state.micOn ? 'Stop mic' : 'Start mic';
  el.btnMic.setAttribute('aria-pressed', String(state.micOn));
  el.btnMic.classList.toggle('mic-active', state.micOn);
  el.btnMic.classList.toggle('primary', !state.micOn);
  paintStatus();
}

async function toggleMic() {
  showAppError('');
  if (state.micOn) {
    await recorder.stop();
    state.micOn = false;
    updateMicButton();
    return;
  }
  try {
    await recorder.start();
    if (state.view === 'setup') return void (await recorder.stop()); // the key was removed, or forgotten, while it started
    state.micOn = true;
    updateMicButton();
  } catch (err) {
    state.micOn = false;
    updateMicButton();
    showAppError(micMessage(err));
  }
}

// ---- Event wiring ----

el.btnTiming.addEventListener('click', () => applyTiming(!state.showTiming));

el.btnTheme.addEventListener('click', () => {
  const order = ['auto', 'light', 'dark'];
  const next = order[(order.indexOf(state.theme) + 1) % order.length];
  applyTheme(next);
});

el.btnSetup.addEventListener('click', () => {
  if (state.view === 'setup' && state.config.configured) {
    showView(state.workerState === 'ready' || state.workerState === 'busy' ? 'captions' : 'start');
  } else {
    showView('setup');
  }
});

el.btnChangeServer.addEventListener('click', () => showView('setup'));

el.btnSetupCancel.addEventListener('click', () => {
  showView(state.workerState === 'ready' || state.workerState === 'busy' ? 'captions' : 'start');
});

el.setupForm.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  el.setupError.hidden = true;
  const url = el.inputUrl.value.trim();
  const key = el.inputKey.value.trim();
  // Immediately clear key field from DOM before awaiting network
  el.inputKey.value = '';
  el.btnConnect.disabled = true;
  el.btnConnect.textContent = 'Connecting…';
  try {
    const res = await transport.saveConfig({ url, key });
    state.config = res.config || { configured: true, url };
    showView('start');
  } catch (err) {
    el.setupError.textContent = err?.message || 'Could not connect to Kriya with that key.';
    el.setupError.hidden = false;
  } finally {
    el.btnConnect.disabled = false;
    el.btnConnect.textContent = 'Save and connect';
  }
});

el.btnForget.addEventListener('click', async () => {
  if (state.micOn) await toggleMic();
  await transport.resetConfig().catch(() => {});
  state.config = { configured: false, url: '' };
  state.workerState = 'off';
  state.entries = [];
  renderCaptions();
  showView('setup');
});

el.startEl.addEventListener('kriya-started', () => {
  showAppError('');
  showView('captions');
  paintStatus();
});

el.btnMic.addEventListener('click', () => void toggleMic());

el.btnSaveNotes.addEventListener('click', () => {
  showAppError('');
  transport.submitText('save as notes').catch((err) => showAppError(err?.message || 'Could not save notes.'));
});

el.btnClear.addEventListener('click', () => {
  showAppError('');
  transport.submitText('clear captions').catch((err) => showAppError(err?.message || 'Could not clear captions.'));
});

el.cmdForm.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const text = el.cmdInput.value.trim();
  if (!text) return;
  el.cmdInput.value = '';
  showAppError('');
  try {
    await transport.submitText(text);
  } catch (err) {
    showAppError(err?.message || 'Could not send message.');
  }
});

if (transport.isDesktop) {
  el.btnPin.hidden = false;
  el.btnPin.addEventListener('click', async () => {
    state.pinned = !state.pinned;
    await transport.setAlwaysOnTop?.(state.pinned);
    el.btnPin.setAttribute('aria-pressed', String(state.pinned));
    el.btnPin.textContent = state.pinned ? 'Pinned' : 'Pin';
  });
}

// ---- Backend event stream ----

function handleBackendEvent(ev) {
  if (!ev || typeof ev.type !== 'string') return;
  if (ev.type === 'state' && ev.state) {
    applySnapshot(ev.state);
    return;
  }
  if (ev.type === 'connection') {
    state.connection = ev.connection;
    if (ev.app) state.app = ev.app;
    if (ev.workerState) state.workerState = ev.workerState;
    if (ev.connection === 'ended') void showEnded(ev.message);
    paintStatus();
    return;
  }
  if (ev.type === 'worker.state') {
    state.workerState = ev.state;
    if (ev.message && ev.state === 'error') showAppError(ev.message);
    paintStatus();
    return;
  }
  if (ev.type === 'entry.upsert' && ev.entry) {
    upsertEntry(ev.entry);
    return;
  }
  if (ev.type === 'entry.delta') {
    updateDelta(ev);
    return;
  }
  if (ev.type === 'entry.removed') {
    removeEntry(ev.seq);
    return;
  }
  if (ev.type === 'captions.cleared') {
    state.entries = state.entries.filter((e) => e.seq > ev.upTo);
    renderCaptions();
    showToast('Captions cleared.');
    return;
  }
  if (ev.type === 'notes.saved' && ev.note) {
    showToast(`Saved notes: ${ev.note.filename} (${ev.note.count} lines)`);
    return;
  }
  if (ev.type === 'error' && ev.message) {
    showAppError(ev.message);
  }
}

/** Kriya ended the connection for good: the key was removed, or the app is open somewhere else. */
async function showEnded(message) {
  if (state.micOn) await toggleMic();
  showView('setup');
  el.setupError.textContent = message || 'Kriya ended the connection.';
  el.setupError.hidden = false;
}

function applySnapshot(snap) {
  state.config = snap.config || { configured: false, url: '' };
  state.suggestedUrl = snap.suggestedUrl || '';
  state.connection = snap.connection || 'disconnected';
  state.workerState = snap.workerState || 'off';
  state.app = snap.app || null;
  state.entries = Array.isArray(snap.entries) ? [...snap.entries].sort((a, b) => a.seq - b.seq) : [];
  renderCaptions();
  paintStatus();
}

// ---- Kriya OS-view live bridge integration (optional, when running inside Kriya) ----

if (globalThis.UPA) {
  globalThis.UPA.onData?.(async () => {
    const snap = await transport.getState().catch(() => null);
    if (snap) applySnapshot(snap);
  });
  globalThis.UPA.onState?.((s) => {
    if (!s || typeof s !== 'object') return;
    hearing = true;
    if (typeof s.showTiming === 'boolean') applyTiming(s.showTiming);
    if (typeof s.theme === 'string') applyTheme(s.theme);
    hearing = false;
  });
}

// ---- Boot ----

async function boot() {
  applyTheme(state.theme);
  applyTiming(state.showTiming);
  if (transport.isDesktop && transport.getAlwaysOnTop) {
    state.pinned = await transport.getAlwaysOnTop().catch(() => true);
    el.btnPin.setAttribute('aria-pressed', String(state.pinned));
    el.btnPin.textContent = state.pinned ? 'Pinned' : 'Pin';
  }
  transport.subscribe(handleBackendEvent);
  try {
    const snap = await transport.getState();
    applySnapshot(snap);
    if (!state.config.configured) {
      showView('setup');
    } else if (state.workerState === 'ready' || state.workerState === 'busy') {
      showView('captions');
    } else {
      showView('start');
    }
    // In Kriya’s desktop app the first yes to the microphone loads this page once more: it goes on listening by itself.
    globalThis.UPA?.onMic?.(() => state.view === 'captions' && !state.micOn && void toggleMic());
  } catch (err) {
    showView('setup');
    el.setupError.textContent = err?.message || 'Could not reach the Live Captions backend.';
    el.setupError.hidden = false;
  }
}

void boot();
