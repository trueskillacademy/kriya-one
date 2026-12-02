// "Make this an audio file" in this tab (server/audiorender.ts, docs/kriya-one/audio-files.md): when the server has
// an audio job for the in-browser voice ('audio.job' events, and the open jobs at load), one tab claims it, makes its
// parts with the speech model here (web/browservoice.js synth: WebGPU, else WASM), and uploads each one as WAV. The
// server keeps the parts, stitches them and encodes the file. A tab that closes stops renewing its claim; another tab
// (or this one after a reload) goes on from the first part the server doesn't have. Spoken replies come first: a
// part is made only while nothing is being said here, so a reply is never held up by a long render.
import { panelFetch } from './panelauth.js';
import * as browser from './browservoice.js';
import { wavBytes } from './browservoicelib.js';
import { isSpeaking } from './voice.js';

const BEAT_MS = 5000;
let deps = { tab: '', onProgress: () => {} };
let busy = null; // the job id this tab renders

const json = async (r) => {
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error ?? `HTTP ${r.status}`), { status: r.status });
  return j;
};
const post = (p, body) => panelFetch(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) }).then(json);

/** app.js: once, with this tab's id (its x-upa-origin). */
export function initAudioRender(o) {
  deps = { ...deps, ...o };
  void lookForWork();
}

/** app.js: an 'audio.job' event. */
export function onAudioJob(job) {
  if (job?.engine === 'browser' && (job.status === 'waiting' || (job.status === 'rendering' && !job.claimed))) void lookForWork();
}

async function lookForWork() {
  if (busy || !browser.browserOn()) {
    // The voice settings may not be known yet at load: ask again once they are.
    if (!busy && !browser.browserOn()) setTimeout(() => browser.browserOn() && void lookForWork(), 3000);
    return;
  }
  let jobs = [];
  try {
    jobs = (await panelFetch('/api/audio/jobs').then(json)).jobs ?? [];
  } catch {
    return;
  }
  // The server lists only jobs nobody renders (waiting, or a claim that lapsed); two tabs racing: one gets a 409.
  const j = jobs.find((x) => !x.claimed);
  if (j) await render(j.id);
}

/** Claim job `id` and make its missing parts here. */
export async function render(id) {
  if (busy) return false;
  busy = id;
  let beat = null;
  let claimed = false;
  try {
    let job;
    try {
      job = await post(`/api/audio/jobs/${id}/claim`, { tab: deps.tab });
    } catch {
      return false; // another tab has it (it gives it back if it goes away: an 'audio.job' event then)
    }
    claimed = true;
    beat = setInterval(() => void post(`/api/audio/jobs/${id}/claim`, { tab: deps.tab }).catch(() => {}), BEAT_MS);
    const have = new Set(job.have);
    for (let i = 0; i < job.texts.length; i++) {
      if (have.has(i)) continue;
      // A spoken reply first: wait while one is playing (the model is shared).
      while (isSpeaking()) await new Promise((r) => setTimeout(r, 300));
      let r;
      try {
        r = await browser.synth(job.texts[i], { voice: job.voice || undefined, speed: job.speed });
      } catch (e) {
        await post(`/api/audio/jobs/${id}/fail`, { tab: deps.tab, error: `Speech in this browser failed on part ${i + 1}: ${e.message}` }).catch(() => {});
        return false;
      }
      const wav = new Blob([wavBytes(r.audio, r.rate)], { type: 'audio/wav' });
      const put = () => panelFetch(`/api/audio/jobs/${id}/parts/${i}`, { method: 'PUT', headers: { 'content-type': 'audio/wav', 'x-upa-tab': deps.tab }, body: wav }).then(json);
      let res;
      try {
        res = await put();
      } catch (e) {
        // The claim lapsed while this part was made (a slow device: a part took longer than the claim): take it again
        // and send the part made, rather than making it twice. Another tab has it meanwhile: the claim says 409, stop.
        if (e.status !== 409) throw e;
        await post(`/api/audio/jobs/${id}/claim`, { tab: deps.tab });
        res = await put();
      }
      deps.onProgress(id, res);
      // Cancelled or taken over meanwhile: stop.
      if (res.status !== 'rendering' && res.status !== 'encoding' && res.status !== 'done') return false;
    }
    return true;
  } catch (e) {
    // The server said no (cancelled, another tab took over after a long pause): leave it.
    console.warn(`audio file ${id}: ${e.message}`);
    return false;
  } finally {
    clearInterval(beat);
    busy = null;
    // Another job may be waiting.
    if (claimed) setTimeout(() => void lookForWork(), 500);
  }
}

/** Is this tab rendering one now? (tests) */
export const rendering = () => busy;
