// What the app's page gets as `app`. Everything else a web page could reach the outside with is taken away first, in
// every frame. The program checks each call again: this file is comfort, not the fence.
(() => {
  for (const k of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'WebTransport', 'WebSocket', 'EventSource', 'SharedWorker']) {
    try { delete window[k]; Object.defineProperty(window, k, { value: undefined, configurable: false, writable: false }); } catch {}
  }
  for (const k of ['mediaDevices', 'getUserMedia', 'webkitGetUserMedia', 'serviceWorker', 'geolocation', 'usb', 'hid', 'serial', 'bluetooth', 'sendBeacon']) {
    try { Object.defineProperty(Navigator.prototype, k, { get: () => undefined, configurable: false }); } catch {}
  }
  if (window !== window.top) return;
  const T = window.__TAURI_INTERNALS__;
  const call = (c, a) => T.invoke(c, a);
  const on = (event, f) => {
    if (typeof f !== 'function') return;
    call('plugin:event|listen', { event, target: { kind: 'Any' }, handler: T.transformCallback((e) => f(e.payload)) });
  };
  const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const to64 = async (d) => {
    const u = new Uint8Array(await new Blob([d]).arrayBuffer());
    let s = '';
    for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768));
    return btoa(s);
  };
  const app = {
    about: () => call('about'),
    ask: (what) => call('ask', { what }),
    record: {
      start: (o = {}) => call('record_start', { microphone: o.microphone === true, computer: o.computer === true }),
      stop: async () => (await call('record_stop')).map((t) => ({ ...t, url: `/_recordings/${t.file}` })),
      level: () => call('record_level'),
      list: async () => (await call('record_list')).map((file) => ({ file, url: `/_recordings/${file}` })),
      remove: (file) => call('record_remove', { file }),
    },
    notify: (title, text = '') => call('notify', { title, text }),
    shortcut: async (keys, f) => (on('shortcut', (k) => k === keys && f()), call('shortcut_set', { keys })),
    tray: async (items, f) => (on('tray', f), call('tray_set', { items })),
    startWithComputer: (yes) => call('autostart_set', { yes: yes === true }),
    files: {
      open: () => call('file_open'),
      save: async (name, data) => call('file_save', { name, data: await to64(data) }),
      folder: () => call('folder_open'),
      list: (handle) => call('folder_list', { handle }),
      read: async (handle, name = null) => b64(await call('file_read', { handle, name })),
      write: async (handle, name, data) => call('file_write', { handle, name, data: await to64(data) }),
    },
  };
  const freeze = (o) => (Object.values(o).forEach((v) => typeof v === 'object' && freeze(v)), Object.freeze(o));
  Object.defineProperty(window, 'app', { value: freeze(app), configurable: false, writable: false });
})();
