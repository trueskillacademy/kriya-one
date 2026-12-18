// Tab-level audio capture over CDP (no PulseAudio, PipeWire or ffmpeg required — works on Linux, macOS and Windows).
// Used by lib/audiostream.mjs whenever PulseAudio is unavailable (Kriya Native hosts):
// - audioTrackerScript(): a tiny, zero-overhead passive hook injected into each page by lib/guard.mjs (and ensured on
//   attach). While sound is off it creates no AudioContext, calls no captureStream() and encodes nothing; it only keeps
//   WeakRefs to AudioNodes connected to an AudioContext.destination and to HTMLMediaElements (<audio>/<video>).
// - captureTab(): when a live view listens, connects a dedicated CDP session to the session's tab, registers a binding,
//   and activates the in-page tap with userGesture: true:
//     * HTMLMediaElement (<audio>, <video>, including MSE/MediaSource, Shadow DOM, detached and late-created elements)
//       are tapped via captureStream() into a 48 kHz stereo mixer AudioContext;
//     * tracked AudioContexts are tapped via MediaStreamAudioDestinationNode into the same mixer;
//     * a ScriptProcessorNode feeds WebCodecs AudioEncoder (Opus, 48 kHz, stereo, 20 ms frames, 96 kbps) — no worklet
//       blob URL, so strict CSP on sites like music.youtube.com never blocks it;
//     * OpusHead + 2-packet (40 ms) batches go to Node over Runtime.addBinding, feeding lib/audiostream.mjs's wire
//       protocol directly.
// - When the last live view disconnects or mutes, stop() tears down the encoder and capture AudioContext so idle CPU is 0.

export const BINDING = '__kriyaAudioPkt';

/** Passive per-page audio tracker + on-demand Opus capture controller (idempotent; safe to run multiple times). */
export function audioTrackerScript() {
  return `(() => {
  const KEY = Symbol.for('kriya.audio');
  if (window[KEY]) return;

  const contexts = new Set(); // Set<WeakRef<AudioContext>>
  const ctxNodes = new WeakMap(); // AudioContext -> Set<WeakRef<AudioNode>>
  const mediaRefs = new Set(); // Set<WeakRef<HTMLMediaElement>>
  const seenMedia = new WeakSet();
  const internalCtx = new WeakSet();

  const b64 = (u8) => {
    let s = '';
    for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
    return btoa(s);
  };

  // Standard 19-byte OpusHead (v1, 2 ch, pre-skip 312, 48000 Hz, gain 0, mapping 0) if AudioEncoder omits description.
  const DEFAULT_HEAD = new Uint8Array([
    0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64,
    0x01, 0x02, 0x38, 0x01, 0x80, 0xbb, 0x00, 0x00, 0x00, 0x00, 0x00,
  ]);

  let active = null; // { ctx, mixer, sp, mute, enc, send, headSent, batch, ts, timer, taps, mediaTaps }

  function recordMedia(el) {
    if (!el || !(el instanceof HTMLMediaElement)) return;
    if (!seenMedia.has(el)) {
      seenMedia.add(el);
      mediaRefs.add(new WeakRef(el));
    }
    if (active) tapMedia(el);
  }

  function recordNode(node) {
    const c = node && node.context;
    if (!c || !(c instanceof AudioContext) || internalCtx.has(c)) return;
    let set = ctxNodes.get(c);
    if (!set) {
      set = new Set();
      ctxNodes.set(c, set);
      contexts.add(new WeakRef(c));
    }
    for (const ref of set) if (ref.deref() === node) return;
    set.add(new WeakRef(node));
    if (active) tapContextNode(c, node);
  }

  // Proxy AudioNode.prototype.connect / disconnect (native toString preserved).
  const AN = window.AudioNode && AudioNode.prototype;
  if (AN && AN.connect) {
    const origConnect = AN.connect;
    AN.connect = new Proxy(origConnect, {
      apply(t, self, args) {
        const res = Reflect.apply(t, self, args);
        try {
          const dest = args[0];
          if (dest && self && self.context && dest === self.context.destination) recordNode(self);
        } catch {}
        return res;
      },
    });
    if (AN.disconnect) {
      const origDisconnect = AN.disconnect;
      AN.disconnect = new Proxy(origDisconnect, {
        apply(t, self, args) {
          const res = Reflect.apply(t, self, args);
          try {
            const c = self && self.context;
            if (active && c && active.taps.has(c)) {
              const tap = active.taps.get(c);
              if (!args.length || args[0] === c.destination) {
                try { origDisconnect.call(self, tap.msDest); } catch {}
              }
            }
          } catch {}
          return res;
        },
      });
    }
  }

  // Proxy HTMLMediaElement.prototype.play + capture play/playing events for autoplay & controls.
  const M = window.HTMLMediaElement && HTMLMediaElement.prototype;
  if (M && M.play) {
    M.play = new Proxy(M.play, {
      apply(t, self, args) {
        try { recordMedia(self); } catch {}
        return Reflect.apply(t, self, args);
      },
    });
    window.addEventListener('play', (e) => { if (e.target instanceof HTMLMediaElement) recordMedia(e.target); }, true);
    window.addEventListener('playing', (e) => { if (e.target instanceof HTMLMediaElement) recordMedia(e.target); }, true);
  }

  function tapContextNode(c, node) {
    if (!active || internalCtx.has(c)) return;
    let tap = active.taps.get(c);
    if (!tap) {
      try {
        const msDest = c.createMediaStreamDestination();
        const src = active.ctx.createMediaStreamSource(msDest.stream);
        src.connect(active.mixer);
        tap = { msDest, src, nodes: new WeakSet() };
        active.taps.set(c, tap);
      } catch {
        return;
      }
    }
    if (!tap.nodes.has(node)) {
      tap.nodes.add(node);
      try { node.connect(tap.msDest); } catch {}
    }
  }

  function tapMedia(el) {
    if (!active || !el) return;
    let entry = active.mediaTaps.get(el);
    if (entry && entry.connected) return;
    const capFn = el.captureStream || el.mozCaptureStream;
    if (typeof capFn !== 'function') return;

    const tryAttach = () => {
      if (!active) return;
      const cur = active.mediaTaps.get(el);
      if (cur && cur.connected) return;
      let stream;
      try { stream = capFn.call(el); } catch { return; }
      if (!stream) return;
      const tracks = stream.getAudioTracks();
      if (!tracks.length) {
        if (!cur || !cur.waitingStream) {
          const onAdd = () => tryAttach();
          stream.addEventListener('addtrack', onAdd, { once: true });
          active.mediaTaps.set(el, { ...(cur || {}), waitingStream: stream, onAdd });
        }
        return;
      }
      try {
        const src = active.ctx.createMediaStreamSource(stream);
        src.connect(active.mixer);
        const onEnded = () => {
          try { src.disconnect(); } catch {}
          if (active && active.mediaTaps.get(el)?.src === src) {
            active.mediaTaps.set(el, { connected: false, onPlay: cur?.onPlay });
          }
        };
        for (const tr of tracks) tr.addEventListener('ended', onEnded, { once: true });
        active.mediaTaps.set(el, { connected: true, src, stream, tracks, onEnded, onPlay: cur?.onPlay });
      } catch {}
    };

    if (!entry) {
      const onPlay = () => tryAttach();
      el.addEventListener('playing', onPlay);
      el.addEventListener('loadeddata', onPlay);
      entry = { connected: false, onPlay };
      active.mediaTaps.set(el, entry);
    }
    tryAttach();
  }

  function walkMedia(root) {
    if (!root || !root.querySelectorAll) return;
    try {
      for (const el of root.querySelectorAll('audio, video')) recordMedia(el);
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) walkMedia(el.shadowRoot);
      }
    } catch {}
  }

  function scanAll() {
    if (!active) return;
    // Tap all tracked AudioContexts.
    for (const ref of [...contexts]) {
      const c = ref.deref();
      if (!c) { contexts.delete(ref); continue; }
      const nodes = ctxNodes.get(c);
      if (!nodes) continue;
      for (const nref of [...nodes]) {
        const n = nref.deref();
        if (!n) { nodes.delete(nref); continue; }
        tapContextNode(c, n);
      }
    }
    // Tap all tracked + DOM + open Shadow DOM media elements.
    for (const ref of [...mediaRefs]) {
      const el = ref.deref();
      if (!el) { mediaRefs.delete(ref); continue; }
      tapMedia(el);
    }
    walkMedia(document);
  }

  function stop() {
    if (!active) return;
    const cur = active;
    active = null;
    clearInterval(cur.timer);
    for (const [, tap] of cur.taps) {
      try { tap.src.disconnect(); } catch {}
    }
    for (const [el, entry] of cur.mediaTaps) {
      try { entry.src?.disconnect(); } catch {}
      try { if (entry.onPlay) { el.removeEventListener('playing', entry.onPlay); el.removeEventListener('loadeddata', entry.onPlay); } } catch {}
      try { if (entry.waitingStream && entry.onAdd) entry.waitingStream.removeEventListener('addtrack', entry.onAdd); } catch {}
    }
    try { cur.sp.onaudioprocess = null; cur.sp.disconnect(); } catch {}
    try { cur.mixer.disconnect(); cur.mute.disconnect(); } catch {}
    try { cur.enc.close(); } catch {}
    try { cur.ctx.close().catch(() => {}); } catch {}
  }

  function start(bindingName) {
    stop();
    const send = window[bindingName];
    if (typeof send !== 'function') return;
    if (typeof AudioEncoder === 'undefined' || typeof AudioData === 'undefined') {
      send('E:WebCodecs AudioEncoder is not available on this page (needs HTTPS or localhost)');
      return;
    }
    const ctx = new AudioContext({ sampleRate: 48000 });
    internalCtx.add(ctx);
    ctx.resume().catch(() => {});
    const mixer = ctx.createGain();
    const sp = ctx.createScriptProcessor(1024, 2, 2);
    const mute = ctx.createGain();
    mute.gain.value = 0;
    mixer.connect(sp);
    sp.connect(mute);
    mute.connect(ctx.destination);

    const state = {
      ctx, mixer, sp, mute, enc: null, send,
      headSent: false, batch: [], ts: 0, timer: null,
      taps: new Map(), mediaTaps: new Map(),
    };
    const enc = new AudioEncoder({
      output(chunk, meta) {
        if (active !== state) return;
        if (!state.headSent) {
          state.headSent = true;
          const desc = meta?.decoderConfig?.description ? new Uint8Array(meta.decoderConfig.description) : DEFAULT_HEAD;
          send('H:' + b64(desc));
        }
        const buf = new Uint8Array(chunk.byteLength);
        chunk.copyTo(buf);
        state.batch.push(b64(buf));
        if (state.batch.length >= 2) {
          send('P:' + state.batch.join(','));
          state.batch = [];
        }
      },
      error(e) {
        if (active === state) send('E:' + (e?.message || String(e)));
      },
    });
    enc.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 2, bitrate: 96000, opus: { frameDuration: 20000 } });
    state.enc = enc;

    sp.onaudioprocess = (ev) => {
      if (active !== state || enc.state !== 'configured') return;
      if (enc.encodeQueueSize > 8) return; // drop rather than build latency if encoder falls behind
      const l = ev.inputBuffer.getChannelData(0);
      const r = ev.inputBuffer.numberOfChannels > 1 ? ev.inputBuffer.getChannelData(1) : l;
      const planar = new Float32Array(l.length * 2);
      planar.set(l, 0);
      planar.set(r, l.length);
      const ad = new AudioData({
        format: 'f32-planar',
        sampleRate: ctx.sampleRate,
        numberOfFrames: l.length,
        numberOfChannels: 2,
        timestamp: state.ts,
        data: planar,
      });
      state.ts += Math.round((l.length / ctx.sampleRate) * 1e6);
      try { enc.encode(ad); } catch {}
      ad.close();
    };

    active = state;
    scanAll();
    state.timer = setInterval(scanAll, 1000);
  }

  Object.defineProperty(window, KEY, { value: { start, stop }, enumerable: false, configurable: false });
})();`;
}

/** Capture a session tab's audio over CDP (Opus packets via WebCodecs AudioEncoder).
 *  Returns { stop } or null if no tab is available. */
export async function captureTab(session, { getPage, connect, onHead, onPackets, onExit }) {
  const pg = await getPage(session);
  if (!pg?.webSocketDebuggerUrl) return null;
  const c = await connect(pg.webSocketDebuggerUrl);
  let stopped = false;
  let headSent = false;

  const activate = async () => {
    if (stopped || c.closed) return;
    await c.send('Runtime.addBinding', { name: BINDING }, 5000).catch(() => {});
    const expr = `${audioTrackerScript()}\nwindow[Symbol.for('kriya.audio')]?.start(${JSON.stringify(BINDING)});`;
    await c.send('Runtime.evaluate', { expression: expr, userGesture: true }, 5000).catch(() => {});
  };

  c.on('Runtime.bindingCalled', (p) => {
    if (stopped || p.name !== BINDING || typeof p.payload !== 'string') return;
    const msg = p.payload;
    if (msg.startsWith('H:')) {
      if (!headSent) {
        headSent = true;
        onHead?.(Buffer.from(msg.slice(2), 'base64'));
      }
    } else if (msg.startsWith('P:')) {
      const parts = msg.slice(2).split(',').filter(Boolean).map((s) => Buffer.from(s, 'base64'));
      if (parts.length) onPackets?.(parts);
    } else if (msg.startsWith('E:')) {
      if (!stopped) {
        stopped = true;
        c.close();
        onExit?.(1, msg.slice(2));
      }
    }
  });

  // Top-level navigation: re-activate capture on the new document.
  c.on('Page.frameNavigated', (p) => {
    if (stopped || p.frame?.parentId) return;
    setTimeout(() => activate(), 150);
  });

  c.on('close', () => {
    if (!stopped) {
      stopped = true;
      onExit?.(1, 'the tab closed');
    }
  });

  await c.send('Runtime.enable', {}, 5000);
  await c.send('Page.enable', {}, 5000);
  await activate();

  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      c.send('Runtime.evaluate', { expression: "window[Symbol.for('kriya.audio')]?.stop?.();" }, 2000)
        .catch(() => {})
        .finally(() => c.close());
    },
  };
}
