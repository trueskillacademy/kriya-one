// The live view's sound (Launchpad settings → browser & gpu → "Stream audio to the live view", off by default).
// Off until the speaker is pressed (a user gesture, so the AudioContext may start). Then GET api/audio streams the
// session's sound as binary messages (app/audio-wire.js: Opus packets in 40 ms batches), read with fetch; WebCodecs
// decodes them and an AudioWorklet (app/audio-worklet.js) plays them from an adaptive jitter buffer (200 ms to start,
// up to 500 ms on a bad network), fading out and in instead of clicking when the network stalls longer than that.
// Stopping aborts the fetch, and the backend stops encoding once nobody listens. A stream that fails, is refused (403:
// the sound is off in the settings) or says there is no audio output keeps the speaker on: the view shows why
// (problem(), onStatus) and the stream is tried again until it plays or the user mutes.
// window.__audioStats(): for the tests and tuning (test/engine-browser-test.mjs, test/audio-jitter-test.mjs);
// ?audiodebug=1 shows the same numbers in a small overlay.
import { AUDIO, HEAD, STATE, WireReader, unpackAudio } from './audio-wire.js';

const A = { on: false, abort: null, retry: null, retryMs: 1000, kick: null, problem: null, ctx: null, gain: null, node: null, dec: null, frames: 0, rms: 0, freq: 0, jb: {}, late: 0, lost: 0, batches: 0, bytes: 0, next: null, base: null, jitterMs: 0, delays: [] };
let overlay = null;

window.__audioStats = () => ({ on: A.on, problem: A.problem?.short ?? null, frames: A.frames, rms: A.rms, freq: A.freq, state: A.ctx?.state ?? null,
  bufferMs: A.jb.bufferMs ?? 0, targetMs: A.jb.targetMs ?? 0, underruns: A.jb.underruns ?? 0, gapMs: A.jb.gapMs ?? 0, fades: A.jb.fades ?? 0,
  trims: A.jb.trims ?? 0, late: A.late, lost: A.lost, jitterMs: A.jitterMs, batches: A.batches, bytes: A.bytes,
  outputLatencyMs: A.ctx ? Math.round(((A.ctx.outputLatency || 0) + (A.ctx.baseLatency || 0)) * 1000) : 0 });

export const playing = () => A.on;
export const running = () => A.ctx?.state === 'running'; // started with a gesture (or where none is needed)
export const problem = () => A.problem; // why no sound comes while it is on (retrying), or null
export const setVolume = (v) => { if (A.gain) A.gain.gain.value = v; };

export function stop() {
  A.on = false;
  clearTimeout(A.retry); A.retry = null; A.kick = null; A.problem = null;
  A.abort?.abort(); A.abort = null;
  try { A.dec?.close(); } catch {}
  A.dec = null;
  A.node?.port.close(); A.node = null;
  A.ctx?.close().catch(() => {}); A.ctx = null;
  overlay?.remove(); overlay = null;
}

// Why no sound comes. `short` is the label next to the speaker, `text` the detail. fatal: this browser can't play it
// (the view mutes); otherwise the speaker stays on and the stream is tried again (1 s, doubling to 10 s).
export const OFF = 'Sound is off in Settings', NONE = 'No audio from this page';
const problemOf = (status, error) => (status === 403 ? { kind: 'off', short: OFF, text: error || 'the backend refused the stream' } : { kind: 'none', short: NONE, text: error || `HTTP ${status}` });

/** Start playing the stream at `url`. onStatus(problem | null): no sound comes, and why (null: it comes again).
 *  Returns false when this browser can't play it at all (onStatus got a fatal problem). */
export function start(url, volume, onStatus) {
  const fatal = (text) => { stop(); onStatus({ kind: 'browser', short: 'No audio in this browser', text, fatal: true }); };
  if (!('AudioDecoder' in window) || !window.AudioWorkletNode) { fatal('Sound needs a browser with WebCodecs (Chrome, Edge, Safari 17+).'); return false; }
  stop();
  Object.assign(A, { on: true, frames: 0, late: 0, lost: 0, batches: 0, bytes: 0, next: null, base: null, jitterMs: 0, delays: [], jb: {}, retryMs: 1000 });
  A.ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
  A.gain = A.ctx.createGain();
  A.gain.gain.value = volume;
  A.gain.connect(A.ctx.destination);
  const ctx = A.ctx;
  ctx.audioWorklet.addModule(new URL('audio-worklet.js', import.meta.url)).then(() => {
    if (A.ctx !== ctx) return;
    A.node = new AudioWorkletNode(ctx, 'kriya-jitter', { numberOfInputs: 0, outputChannelCount: [2] });
    A.node.port.onmessage = (e) => { A.jb = e.data; showOverlay(); };
    A.node.connect(A.gain);
    connect(url, onStatus);
  }, (e) => { if (A.ctx === ctx) fatal(e.message); });
  if (new URLSearchParams(location.search).has('audiodebug')) {
    overlay = Object.assign(document.createElement('div'), { className: 'audiodebug' });
    document.body.append(overlay);
  }
  return true;
}

/** Try the stream again now (the settings changed), or report `p` first and then try again. */
export function kick(p) { A.kick?.(p); }

async function connect(url, onStatus) {
  const ac = (A.abort = new AbortController());
  let failed = false;
  const fail = (p) => {
    if (failed || A.abort !== ac || !A.on) return;
    failed = true;
    ac.abort();
    A.problem = p;
    onStatus(p);
    clearTimeout(A.retry);
    A.retry = setTimeout(() => { if (A.on && A.abort === ac) connect(url, onStatus); }, A.retryMs);
    A.retryMs = Math.min(A.retryMs * 2, 10000);
  };
  A.kick = (p) => { if (p) return fail(p); A.retryMs = 1000; if (failed) { clearTimeout(A.retry); if (A.on && A.abort === ac) connect(url, onStatus); } };
  const ok = () => { A.retryMs = 1000; if (A.problem) { A.problem = null; onStatus(null); } };
  const wire = new WireReader();
  try {
    const r = await fetch(url, { signal: ac.signal, cache: 'no-store' });
    if (!r.ok) return fail(problemOf(r.status, (await r.json().catch(() => ({}))).error));
    const rd = r.body.getReader();
    for (;;) {
      const { value, done } = await rd.read();
      if (done) break;
      A.bytes += value.length;
      for (const m of wire.push(value)) {
        const err = onMessage(m);
        if (err) return fail({ kind: 'none', short: NONE, text: err });
        if (m.type === HEAD || m.type === AUDIO) ok();
      }
    }
    fail({ kind: 'none', short: NONE, text: 'the stream ended' });
  } catch (e) {
    if (e.name !== 'AbortError') fail({ kind: 'none', short: NONE, text: e.message });
  }
}

/** One message; returns the error of a STATE message (no sound will come on this stream). */
function onMessage({ type, payload }) {
  if (type === HEAD) {
    try { A.dec?.close(); } catch {}
    A.dec = new AudioDecoder({ output, error: () => {} });
    A.dec.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 2, description: payload });
    A.next = null; A.base = null;
  } else if (type === AUDIO) {
    if (!A.dec || A.dec.state !== 'configured') return null;
    const { seq, packets } = unpackAudio(payload);
    A.batches++;
    if (A.next !== null && seq > A.next) A.lost += seq - A.next; // the server skipped them (this viewer fell behind)
    A.next = seq + packets.length;
    arrival(seq + packets.length);
    packets.forEach((p, i) => A.dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: (seq + i) * 20000, data: p })));
  } else if (type === STATE) {
    const s = JSON.parse(new TextDecoder().decode(payload));
    if (s.error) return s.error;
  }
  return null;
}

// How late a batch is against the steadiest arrival so far (its last packet's end at 20 ms per packet). Late: later
// than the buffer could cover.
function arrival(end) {
  const off = performance.now() - end * 20;
  if (A.base === null || off < A.base) A.base = off;
  const d = off - A.base;
  A.delays.push(d);
  if (A.delays.length > 100) A.delays.shift();
  A.jitterMs = Math.round(Math.max(...A.delays));
  if (d > (A.jb.targetMs || 200)) A.late++;
}

function output(frame) {
  if (!A.node) return frame.close();
  const n = frame.numberOfFrames, ch = frame.numberOfChannels;
  const l = new Float32Array(n), r = ch > 1 ? new Float32Array(n) : null;
  frame.copyTo(l, { planeIndex: 0, format: 'f32-planar' });
  if (r) frame.copyTo(r, { planeIndex: 1, format: 'f32-planar' });
  frame.close();
  let sq = 0, zc = 0;
  for (let i = 0; i < n; i++) { sq += l[i] * l[i]; if (i && (l[i - 1] < 0) !== (l[i] < 0)) zc++; }
  A.rms = Math.sqrt(sq / n);
  A.freq = Math.round((zc / 2) * (48000 / n));
  A.frames++;
  A.node.port.postMessage({ l, r }, r ? [l.buffer, r.buffer] : [l.buffer]);
}

function showOverlay() {
  if (!overlay) return;
  const s = window.__audioStats();
  overlay.textContent = `buffer ${s.bufferMs}/${s.targetMs} ms · underruns ${s.underruns} (${s.gapMs} ms) · late ${s.late} · jitter ${s.jitterMs} ms · lost ${s.lost}`;
}
