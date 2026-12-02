// Voice takes kept on this device until they are sent (item 65). A take's audio is written to IndexedDB as it is
// recorded (the MediaRecorder's 1 s parts, or the PCM as 16 kHz 16-bit when WAV is the upload format), so a dropped
// connection, a failed upload or an ASR error, even a closed tab, never loses what was said: it can be sent again
// (web/voicefailed.js) without recording it again. A take is deleted once it is sent, and anything older than 7 days.
//
// Stores: `takes` {id (the take id the server dedupes on), createdAt, updatedAt, mime, secs, size, label, kind,
//                  status 'recording' | 'sending' | 'failed', error, tries, text (the transcript, once there was one)}
//         `chunks` {id, seq, data (Blob)}, keyed [id, seq].

const DB = 'kriya-voice-takes';
export const KEEP_DAYS = 7;
const DAY = 24 * 60 * 60_000;
/** A 'recording' or 'sending' take not written for this long belongs to a page that is gone: it failed. */
const STALE_MS = 60_000;
const PCM_RATE = 16000;

let dbp = null;
function db() {
  return (dbp ??= new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('takes', { keyPath: 'id' });
      d.createObjectStore('chunks', { keyPath: ['id', 'seq'] });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => (reject(r.error), (dbp = null));
  }));
}

const done = (tx) => new Promise((resolve, reject) => ((tx.oncomplete = () => resolve()), (tx.onerror = tx.onabort = () => reject(tx.error))));
const req = (r) => new Promise((resolve, reject) => ((r.onsuccess = () => resolve(r.result)), (r.onerror = () => reject(r.error))));
const range = (id) => IDBKeyRange.bound([id, 0], [id, Infinity]);

const listeners = new Set();
/** Called (no arguments) whenever the kept takes change, here or in another tab of this panel. */
export const onKept = (f) => (listeners.add(f), () => listeners.delete(f));
let bc = null;
try {
  // Only in a page (Node imports voice.js in the unit tests: an open channel would keep it running).
  if (typeof window !== 'undefined') {
    bc = new BroadcastChannel('kriya-voice-takes');
    bc.onmessage = () => listeners.forEach((f) => f());
  }
} catch {}
function changed() {
  listeners.forEach((f) => f());
  try {
    bc?.postMessage(1);
  } catch {}
}

// Writes for a take go one after another (its parts in order); seal() and audio() wait for them.
const chains = new Map(); // id → { p: Promise, seq }
function queue(id, fn) {
  const c = chains.get(id) ?? { p: Promise.resolve(), seq: 0 };
  chains.set(id, c);
  c.p = c.p.then(fn).catch((e) => console.warn('voice take not kept:', e?.message ?? e));
  return c.p;
}

/** A new take: its record, before any audio. */
export function keepStart(id, { mime, label, kind } = {}) {
  chains.set(id, { p: Promise.resolve(), seq: 0 });
  const at = Date.now();
  return queue(id, async () => {
    const tx = (await db()).transaction('takes', 'readwrite');
    tx.objectStore('takes').put({ id, createdAt: at, updatedAt: at, mime: mime || 'audio/wav', secs: 0, size: 0, label: label ?? 'Assistant', kind: kind ?? 'assistant', status: 'recording', error: '', tries: 0, text: '' });
    await done(tx);
  });
}

/** One more part of a take's audio (a Blob or an ArrayBuffer view), written now. */
export function keepChunk(id, data) {
  const c = chains.get(id);
  if (!c) return Promise.resolve();
  const seq = c.seq++;
  const blob = data instanceof Blob ? data : new Blob([data]);
  return queue(id, async () => {
    const tx = (await db()).transaction(['takes', 'chunks'], 'readwrite');
    tx.objectStore('chunks').put({ id, seq, data: blob });
    const t = tx.objectStore('takes');
    const r = await req(t.get(id));
    if (r) t.put({ ...r, size: r.size + blob.size, updatedAt: Date.now() });
    await done(tx);
  });
}

/** Float PCM at `rate` → 16 kHz 16-bit little endian (box filter, as voice.js's encodeWav). */
export function pcm16(chunks, rate) {
  let len = 0;
  for (const c of chunks) len += c.length;
  const ratio = rate / PCM_RATE;
  const n = Math.floor(len / ratio);
  const out = new Int16Array(n);
  let ci = 0;
  let co = 0;
  const at = (j) => {
    while (j >= co + chunks[ci].length) co += chunks[ci++].length;
    return chunks[ci][j - co];
  };
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * ratio);
    const b = Math.min(len, Math.floor((i + 1) * ratio));
    let s = 0;
    for (let j = a; j < b; j++) s += at(j);
    const v = Math.max(-1, Math.min(1, s / Math.max(1, b - a)));
    out[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  return out;
}

function wav(pcm) {
  const h = new ArrayBuffer(44);
  const dv = new DataView(h);
  const w = (p, s) => [...s].forEach((c, i) => dv.setUint8(p + i, c.charCodeAt(0)));
  w(0, 'RIFF');
  dv.setUint32(4, 36 + pcm.size, true);
  w(8, 'WAVE');
  w(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true);
  dv.setUint32(24, PCM_RATE, true);
  dv.setUint32(28, PCM_RATE * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  w(36, 'data');
  dv.setUint32(40, pcm.size, true);
  return new Blob([h, pcm], { type: 'audio/wav' });
}

/** Change a take's record (status, error, tries, text, secs…). */
export function keepUpdate(id, patch) {
  const run = async () => {
    const tx = (await db()).transaction('takes', 'readwrite');
    const t = tx.objectStore('takes');
    const r = await req(t.get(id));
    if (r) t.put({ ...r, ...patch, updatedAt: Date.now() });
    await done(tx);
    changed();
  };
  return chains.has(id) ? queue(id, run) : run();
}

/** The take is all recorded: every part written, then marked as being sent. Resolves once that is on disk. */
export const keepSeal = (id, patch = {}) => keepUpdate(id, { status: 'sending', ...patch });

/** Sent (or not wanted): its record and audio are deleted. */
export async function keepDrop(id) {
  const c = chains.get(id);
  chains.delete(id);
  await c?.p;
  try {
    const tx = (await db()).transaction(['takes', 'chunks'], 'readwrite');
    tx.objectStore('takes').delete(id);
    tx.objectStore('chunks').delete(range(id));
    await done(tx);
  } catch {
    return; // no IndexedDB here: nothing was kept
  }
  changed();
}

/** One take's record, or null. */
export async function keptTake(id) {
  return (await req((await db()).transaction('takes').objectStore('takes').get(id))) ?? null;
}

/** A take's audio as one Blob (WAV for a PCM take), after its pending writes. */
export async function keptAudio(id) {
  await chains.get(id)?.p;
  const tx = (await db()).transaction(['takes', 'chunks']);
  const r = await req(tx.objectStore('takes').get(id));
  const parts = (await req(tx.objectStore('chunks').getAll(range(id)))).sort((a, b) => a.seq - b.seq).map((c) => c.data);
  if (!r) return null;
  if (r.mime === 'audio/wav') return wav(new Blob(parts));
  return new Blob(parts, { type: r.mime });
}

/**
 * Every kept take, newest last. A take still 'recording' or 'sending' that no page has written to for a minute was cut
 * off (the tab closed, the device slept): it is reported (and stored) as failed.
 */
export async function keptTakes(now = Date.now()) {
  const all = await req((await db()).transaction('takes').objectStore('takes').getAll());
  const out = [];
  for (const r of all) {
    if ((r.status === 'recording' || r.status === 'sending') && !chains.has(r.id) && now - r.updatedAt > STALE_MS) {
      const failed = { ...r, status: 'failed', error: r.status === 'recording' ? 'The recording was cut off' : r.error || 'Not sent' };
      await keepUpdate(r.id, { status: failed.status, error: failed.error });
      out.push(failed);
    } else out.push(r);
  }
  return out.sort((a, b) => a.createdAt - b.createdAt);
}

/** Delete takes older than KEEP_DAYS. Returns how many went. */
export async function keepSweep(now = Date.now()) {
  const all = await req((await db()).transaction('takes').objectStore('takes').getAll());
  const live = (r) => chains.has(r.id) && (r.status === 'recording' || r.status === 'sending'); // being recorded or sent here
  const old = all.filter((r) => now - r.createdAt > KEEP_DAYS * DAY && !live(r));
  for (const r of old) await keepDrop(r.id);
  return old.length;
}

/** The file name a kept take downloads as: kriya-voice-2026-11-11-1432.webm */
export function keptFileName(r) {
  const d = new Date(r.createdAt);
  const p = (n) => String(n).padStart(2, '0');
  const ext = r.mime.includes('wav') ? 'wav' : r.mime.includes('mp4') ? 'm4a' : r.mime.includes('ogg') ? 'ogg' : 'webm';
  return `kriya-voice-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.${ext}`;
}
