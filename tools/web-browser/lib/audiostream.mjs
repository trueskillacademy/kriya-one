// GET /api/audio?session=: the session's sound for the live views, as a binary stream (app/audio-wire.js) instead of
// base64 JSON over SSE. One encoder per session (lib/audio.mjs capture) while at least one live view listens; its Opus
// packets go out in batches of BATCH (40 ms), each numbered, so a viewer that fell behind (more than BACKLOG bytes
// unsent: ~2.5 s at 96 kb/s) skips batches instead of piling up delay, and its player sees which ones it missed.
// onListeners(session, n) tells server.mjs when a session's listener count changes (it eases the screencast then).
import fs from 'node:fs';
import path from 'node:path';
import { capture, ensurePulse, ensureSink } from './audio.mjs';
import { AUDIO, HEAD, PING, STATE, pack, packAudio } from '../app/audio-wire.js';

export const BATCH = 2;
export const BACKLOG = 32 * 1024;
const json = (o) => new TextEncoder().encode(JSON.stringify(o));

export function audioStreams(state, { onListeners, tabCapture } = {}) {
  const audios = new Map(); // session -> { listeners: Set<res>, cap, head, pending: [Buffer], seq }
  const write = (res, m) => { if (!res.writableEnded) res.write(m); };
  const changed = (name, A) => onListeners?.(name, A.listeners.size);

  async function listen(name, res) {
    let A = audios.get(name);
    if (!A) audios.set(name, (A = { listeners: new Set(), cap: null, head: null, pending: [], seq: 0, skipped: 0 }));
    A.listeners.add(res);
    changed(name, A);
    if (A.head) write(res, pack(HEAD, A.head));
    if (A.cap) return;
    const hasPulse = (await ensurePulse(state)) && (await ensureSink(state, name));
    if (A.cap || !A.listeners.size) return;
    const callbacks = {
      onHead: (h) => { A.head = h; for (const r of A.listeners) write(r, pack(HEAD, h)); },
      onPackets: (p) => {
        A.pending.push(...p);
        while (A.pending.length >= BATCH) {
          const m = packAudio(A.seq, A.pending.splice(0, BATCH));
          A.seq += BATCH;
          for (const r of A.listeners) if (r.writableLength < BACKLOG) write(r, m); else A.skipped++;
        }
      },
      onExit: (code, err) => {
        A.cap = null;
        A.head = null;
        for (const r of A.listeners) write(r, pack(STATE, json({ error: `the audio encoder stopped${err ? `: ${err}` : ` (${code})`}` })));
      },
    };
    if (hasPulse) {
      A.seq = 0; A.pending = [];
      A.cap = capture(state, name, callbacks);
      return;
    }
    // If state/run exists but isn't accessible (e.g. wrong owner / EACCES), report it clearly.
    const runDir = path.join(state, 'run');
    if (fs.existsSync(runDir)) {
      try { fs.accessSync(runDir, fs.constants.R_OK | fs.constants.W_OK); } catch (e) {
        return write(res, pack(STATE, json({ error: `no audio output (PulseAudio is not installed; ${e.code || e.message} on state/run)` })));
      }
    }
    // Fallback for native hosts without PulseAudio/ffmpeg: CDP tab-level audio capture.
    if (tabCapture) {
      A.seq = 0; A.pending = [];
      const cap = await tabCapture(name, callbacks);
      if (cap) {
        if (A.cap || !A.listeners.size) { cap.stop(); return; }
        A.cap = cap;
        return;
      }
    }
    return write(res, pack(STATE, json({ error: 'no audio output (PulseAudio is not installed or did not start)' })));
  }

  function unlisten(name, res) {
    const A = audios.get(name);
    if (!A || !A.listeners.delete(res)) return;
    if (!A.listeners.size) { A.cap?.stop(); A.cap = null; A.head = null; } // the live view closed or muted: nothing is encoded
    changed(name, A);
  }

  return {
    /** Serve one live view's stream until it closes. */
    async serve(name, req, res) {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no', 'x-content-type-options': 'nosniff', connection: 'keep-alive' });
      res.flushHeaders?.();
      const ping = setInterval(() => write(res, pack(PING)), 15000);
      req.on('close', () => { clearInterval(ping); unlisten(name, res); });
      // A failure here (PulseAudio cannot start: e.g. its runtime folder is not ours) is told to the view, which shows
      // "No audio" with the reason, rather than the stream just ending.
      try { await listen(name, res); } catch (e) { write(res, pack(STATE, json({ error: `no audio output: ${e.message}` }))); }
    },
    listeners: (name) => audios.get(name)?.listeners.size ?? 0,
    encoding: (name) => !!audios.get(name)?.cap,
    skipped: (name) => audios.get(name)?.skipped ?? 0,
  };
}
