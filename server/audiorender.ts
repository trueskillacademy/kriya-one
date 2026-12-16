import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { z } from 'zod';
import { bus } from './bus.ts';
import { config, paths } from './config.ts';
import { allowedFile } from './files.ts';
import { ensureSharedDir } from './shareddirs.ts';
import { enqueue } from './inbox.ts';
import { newId, store } from './store.ts';
import { service } from './services.ts';
import { pcmToWav, serverTtsOn, speakable, speakWav, wavPcm } from './voice.ts';

// "Make this an audio file" (docs/kriya-one/audio-files.md): a text (or a text file) rendered as speech and saved as
// MP3, M4A, WAV or Ogg in the user's Outputs folder, shown in the chat with a player and a download link.
//
// Two engines. "browser" (Kriya One's voice in the browser): a panel tab renders the parts with its in-browser model
// (web/audiorender.js), uploads each one as WAV, and the server stitches and encodes them. "server": this server asks
// the text-to-speech server (the voice servers, services.ts) part by part itself. Either way the parts are kept in
// state/audio-jobs/<id>/ as they come, so a job resumes where it stopped: a tab that closes mid-render stops renewing
// its claim (CLAIM_MS), another tab (or the same one, reloaded) takes the job over from the first missing part, and a
// job that no tab takes for WAIT_MS fails with a message in the chat (Retry renders the rest when a tab is open again).
//
// Encoding: ffmpeg (in the agent and Kriya One images): libmp3lame, AAC in MP4, Opus in Ogg; WAV needs nothing. A
// machine without ffmpeg gets WAV, and the chat says why.
//
// Routes (the panel only, never a canvas page; changes carry the panel's token):
//   GET  /api/audio/jobs                 { jobs: [view…] } (the open ones: a tab loading looks for one to resume)
//   POST /api/audio/jobs                 { text, format, voice, speed, engine, title } → view (the user starts one)
//   GET  /api/audio/jobs/<id>            view + parts (the texts) + have (the indices the server has)
//   POST /api/audio/jobs/<id>/claim      { tab } → view + parts + have | 409 (another tab renders it)
//   PUT  /api/audio/jobs/<id>/parts/<i>  WAV (16-bit mono PCM), x-upa-tab: the tab → { have, done }
//   POST /api/audio/jobs/<id>/fail       { tab, error }
//   POST /api/audio/jobs/<id>/retry | cancel
// Verbs (verbs.ts): render_audio, render_audio_status.

export const FORMATS = ['mp3', 'm4a', 'wav', 'ogg'] as const;
export type Format = (typeof FORMATS)[number];
export type Engine = 'browser' | 'server';
export type Status = 'waiting' | 'rendering' | 'encoding' | 'done' | 'failed' | 'cancelled';
export interface Job {
  id: string;
  title: string;
  name: string; // the file's base name
  format: Format;
  engine: Engine;
  voice: string;
  speed: number;
  language: string;
  parts: string[];
  have: number[];
  rate: number | null;
  status: Status;
  claim: { tab: string; until: number } | null;
  error: string | null;
  file: string | null;
  seconds: number | null;
  note: string | null; // e.g. "ffmpeg isn't installed: saved as WAV"
  chatId: string | null;
  by: 'agent' | 'user';
  created: number;
  updated: number;
  waitSince: number; // since when nobody renders it (a lapsed claim, or created)
}

export class AudioError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export const MAX_CHARS = 200_000; // ~4 h of speech
export const PART_CHARS = 400; // a part: ~25 s of speech, one model run (or a few) in the browser
export const CLAIM_MS = Number(process.env.UPA_AUDIO_CLAIM_MS ?? 20_000); // a rendering tab renews it with every part (and every 5 s)
export const WAIT_MS = Number(process.env.UPA_AUDIO_WAIT_MS ?? 10 * 60_000); // no tab for this long: failed
const GAP_S = 0.12; // silence between parts
const MAX_PART_BYTES = 16 * 1024 * 1024;

const dir = () => path.join(paths.state, 'audio-jobs');
const jobDir = (id: string) => path.join(dir(), id);
const outDir = () => path.join(config.sharedDir || paths.home, 'Outputs');
const jobs = new Map<string, Job>();
let loaded = false;

function load() {
  if (loaded) return;
  loaded = true;
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir());
  } catch {
    return;
  }
  for (const n of names) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(jobDir(n), 'job.json'), 'utf8')) as Job;
      // A server restart in the middle: the claim is gone with the tab's connection; encoding starts again.
      if (j.status === 'rendering' || j.status === 'encoding') Object.assign(j, { status: 'waiting', claim: null, waitSince: Date.now() });
      jobs.set(j.id, j);
    } catch {
      /* not a job */
    }
  }
}

function save(j: Job, chat = true) {
  j.updated = Date.now();
  fs.mkdirSync(jobDir(j.id), { recursive: true });
  fs.writeFileSync(path.join(jobDir(j.id), 'job.json'), JSON.stringify(j));
  if (chat && j.chatId) store.updateChat(j.chatId, { text: chatText(j), meta: { kind: 'audio', audio: view(j) } });
  bus.publish({ type: 'audio.job', job: view(j) });
}

export const view = (j: Job) => ({
  id: j.id,
  title: j.title,
  format: j.format,
  engine: j.engine,
  voice: j.voice,
  speed: j.speed,
  status: j.status,
  parts: j.parts.length,
  done: j.have.length,
  chars: j.parts.reduce((a, p) => a + p.length, 0),
  file: j.file,
  name: j.file ? path.basename(j.file) : null,
  seconds: j.seconds,
  error: j.error,
  note: j.note,
  claimed: !!(j.claim && j.claim.until > Date.now()),
});

function chatText(j: Job) {
  const what = `Audio file “${j.title}” (${j.format.toUpperCase()})`;
  if (j.status === 'done') return `${what}: ready, ${fmtDuration(j.seconds ?? 0)}.`;
  if (j.status === 'failed') return `${what}: failed. ${j.error ?? ''}`.trim();
  if (j.status === 'cancelled') return `${what}: cancelled.`;
  if (j.status === 'encoding') return `${what}: encoding…`;
  return `${what}: ${j.have.length} of ${j.parts.length} parts made.`;
}

export const fmtDuration = (s: number) => {
  const t = Math.round(s);
  return t >= 3600 ? `${Math.floor(t / 3600)} h ${Math.floor((t % 3600) / 60)} min` : t >= 60 ? `${Math.floor(t / 60)} min ${t % 60} s` : `${t} s`;
};

// ---------------------------------------------------------------- the text

/** The speakable text cut into parts of at most `max` characters, at sentence ends (then commas, then spaces). */
export function renderParts(text: string, max = PART_CHARS): string[] {
  const clean = speakable(text);
  if (!clean) return [];
  const sentences = clean.match(/[^.!?…]+(?:[.!?…]+["')\]]*|$)\s*/g)?.map((s) => s.trim()).filter(Boolean) ?? [clean];
  const out: string[] = [];
  for (let s of sentences) {
    while (s.length > max) {
      let at = s.lastIndexOf(', ', max - 1);
      if (at < max / 2) at = s.lastIndexOf(' ', max - 1);
      if (at <= 0) at = max - 1;
      pushPart(out, s.slice(0, at + 1).trim(), max);
      s = s.slice(at + 1).trim();
    }
    if (s) pushPart(out, s, max);
  }
  return out;
}
function pushPart(out: string[], s: string, max: number) {
  const last = out.at(-1);
  if (last !== undefined && last.length + 1 + s.length <= max) out[out.length - 1] = `${last} ${s}`;
  else out.push(s);
}

// Scripts the in-browser voices can't read (they speak English): the language a speech server would be asked for.
const SCRIPTS: [RegExp, string, string][] = [
  [/\p{Script=Devanagari}/gu, 'hi', 'Hindi (Devanagari)'],
  [/\p{Script=Kannada}/gu, 'kn', 'Kannada'],
  [/\p{Script=Tamil}/gu, 'ta', 'Tamil'],
  [/\p{Script=Telugu}/gu, 'te', 'Telugu'],
  [/\p{Script=Malayalam}/gu, 'ml', 'Malayalam'],
  [/\p{Script=Bengali}/gu, 'bn', 'Bengali'],
  [/\p{Script=Gujarati}/gu, 'gu', 'Gujarati'],
  [/\p{Script=Arabic}/gu, 'ar', 'Arabic'],
  [/\p{Script=Cyrillic}/gu, 'ru', 'Cyrillic'],
  [/\p{Script=Han}/gu, 'zh', 'Chinese'],
  [/[\p{Script=Hiragana}\p{Script=Katakana}]/gu, 'ja', 'Japanese'],
  [/\p{Script=Hangul}/gu, 'ko', 'Korean'],
];
/** The text's script when it isn't mostly Latin: {code, name}; null for English (or other Latin text). */
export function foreignScript(text: string): { code: string; name: string } | null {
  const letters = (text.match(/\p{L}/gu) ?? []).length;
  if (!letters) return null;
  let best: { code: string; name: string; n: number } | null = null;
  for (const [re, code, name] of SCRIPTS) {
    const n = (text.match(re) ?? []).length;
    if (n && (!best || n > best.n)) best = { code, name, n };
  }
  return best && best.n / letters >= 0.2 ? { code: best.code, name: best.name } : null;
}

const fileName = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/[^\w\s.-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 60)
    .replace(/^[-.]+|[-.]+$/g, '') || 'audio';

/** A text file's text (Markdown, plain text, HTML with the tags taken out), 1 MB at most. */
function readText(p: string): string {
  const f = allowedFile(p);
  if (!f) throw new AudioError(`${p} is outside the folders this assistant may read`);
  let st: fs.Stats;
  try {
    st = fs.statSync(f);
  } catch {
    throw new AudioError(`there is no file ${p}`, 404);
  }
  if (!st.isFile()) throw new AudioError(`${p} is not a file`);
  if (st.size > 1024 * 1024) throw new AudioError(`${p} is over 1 MB: give the text (or a summary) instead`);
  if (/\.(pdf|docx?|pptx?|xlsx?|epub|zip|png|jpe?g|mp3|m4a|wav)$/i.test(f)) throw new AudioError(`${path.basename(f)} is not a text file: extract its text first (e.g. pdftotext) and pass that`);
  const raw = fs.readFileSync(f, 'utf8');
  return /\.html?$/i.test(f) ? raw.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>') : raw;
}

// ---------------------------------------------------------------- making a job

export type StartInput = { text?: string; file?: string; format?: string; voice?: string; speed?: number; engine?: string; title?: string; language?: string };

/** Which engines this assistant has: the browser (Kriya One's voice in the browser) and/or a speech server. */
export const engines = () => ({ browser: !!config.browserVoice, server: serverTtsOn() });

export function start(a: StartInput, by: Job['by'] = 'agent'): Job {
  load();
  const text = a.text ?? (a.file ? readText(a.file) : '');
  if (!text.trim()) throw new AudioError('give the text (text) or a text file (file)');
  if (text.length > MAX_CHARS) throw new AudioError(`the text is ${text.length} characters: at most ${MAX_CHARS} (about four hours of speech)`);
  const format = (a.format ?? 'mp3').toLowerCase().replace(/^\./, '').replace(/^opus$/, 'ogg') as Format;
  if (!FORMATS.includes(format)) throw new AudioError(`the format is one of ${FORMATS.join(', ')}`);
  const speed = a.speed ?? 1;
  if (!(speed >= 0.5 && speed <= 2)) throw new AudioError('speed is between 0.5 and 2');
  const have = engines();
  if (!have.browser && !have.server) throw new AudioError('there is no voice to render it with: turn on voice in the browser or add a text-to-speech server (Settings → Voice)');
  const want = a.engine && a.engine !== 'auto' ? a.engine : have.browser ? 'browser' : 'server';
  if (want !== 'browser' && want !== 'server') throw new AudioError('engine is "browser", "server" or "auto"');
  const foreign = foreignScript(text);
  const svcLang = want === 'server' ? service('tts')?.language : undefined;
  const language = a.language?.trim() || foreign?.code || svcLang || 'en';
  if (want === 'browser') {
    if (!have.browser) throw new AudioError(have.server ? 'voice in the browser is off here: use engine "server" (the speech server)' : 'there is no voice to render it with: turn on voice in the browser or add a text-to-speech server (Settings → Voice)');
    // The in-browser voices speak English (docs/kriya-one/browser-voice.md, Limits).
    if (foreign || (a.language && !/^en\b/i.test(a.language)))
      throw new AudioError(`the voices in this browser speak English only, and this text is ${foreign?.name ?? a.language}. ${have.server ? 'Use engine "server": the speech server set up in Settings may speak it (language is sent as "' + language + '").' : 'Add a text-to-speech server that speaks it in Settings → Models & services (then voice on servers), and render it with engine "server".'}`);
  }
  if (want === 'server' && !have.server) throw new AudioError(have.browser ? 'no text-to-speech server is set up: use engine "browser"' : 'there is no text-to-speech server set up (Settings → Voice)');
  const parts = renderParts(text);
  if (!parts.length) throw new AudioError('nothing to say once the markdown, code and links are taken out');
  const title = (a.title ?? text.replace(/[#*_`>[\]()]/g, ' ').replace(/\s+/g, ' ').trim().split(' ').slice(0, 8).join(' ')).slice(0, 80) || 'Audio';
  const now = Date.now();
  const j: Job = { id: newId('au'), title, name: fileName(title), format, engine: want, voice: a.voice ?? '', speed, language, parts, have: [], rate: null, status: 'waiting', claim: null, error: null, file: null, seconds: null, note: null, chatId: null, by, created: now, updated: now, waitSince: now };
  jobs.set(j.id, j);
  j.chatId = store.postChat('event', chatText(j), { kind: 'audio', audio: view(j) }).id;
  save(j, false);
  if (j.engine === 'server') void serverRender(j);
  return j;
}

export function get(id: string): Job {
  load();
  const j = jobs.get(id);
  if (!j) throw new AudioError(`there is no audio job ${id}`, 404);
  return j;
}

/** The jobs a browser tab may render now (waiting, or with a lapsed claim). */
export function open(now = Date.now()): Job[] {
  load();
  return [...jobs.values()].filter((j) => j.engine === 'browser' && (j.status === 'waiting' || (j.status === 'rendering' && (!j.claim || j.claim.until <= now))));
}

// ---------------------------------------------------------------- a tab renders it

const missing = (j: Job) => j.parts.map((_, i) => i).filter((i) => !j.have.includes(i));

export function claim(id: string, tab: string, now = Date.now()) {
  const j = get(id);
  if (!tab) throw new AudioError('tab is required');
  if (j.engine !== 'browser') throw new AudioError('the speech server renders this one', 409);
  if (j.status !== 'waiting' && j.status !== 'rendering') throw new AudioError(`the job is ${j.status}`, 409);
  if (j.claim && j.claim.tab !== tab && j.claim.until > now) throw new AudioError('another tab is rendering it', 409);
  const fresh = !j.claim || j.claim.tab !== tab;
  j.claim = { tab, until: now + CLAIM_MS };
  j.status = 'rendering';
  if (fresh) save(j);
  else fs.writeFileSync(path.join(jobDir(j.id), 'job.json'), JSON.stringify(j)); // a heartbeat: no chat update
  return { ...view(j), texts: j.parts, have: j.have, language: j.language };
}

const partFile = (j: Job, i: number) => path.join(jobDir(j.id), `part-${String(i).padStart(5, '0')}.pcm`);

/** One part's audio (WAV). The last one starts the encoding. */
export async function putPart(id: string, i: number, wav: Buffer, tab: string, now = Date.now()) {
  const j = get(id);
  if (j.status !== 'rendering' || !j.claim || j.claim.tab !== tab) throw new AudioError('this tab is not rendering the job (claim it first)', 409);
  if (!Number.isInteger(i) || i < 0 || i >= j.parts.length) throw new AudioError(`no part ${i}: the job has ${j.parts.length}`);
  addPart(j, i, wav);
  j.claim.until = now + CLAIM_MS;
  save(j);
  if (!missing(j).length) await finish(j);
  return { have: j.have.length, parts: j.parts.length, status: j.status };
}

function addPart(j: Job, i: number, wav: Buffer) {
  const w = wavPcm(wav);
  if (!w) throw new AudioError('a part is 16-bit mono PCM WAV');
  if (j.rate && w.rate !== j.rate) throw new AudioError(`part ${i} is at ${w.rate} Hz, the others at ${j.rate} Hz`);
  j.rate = w.rate;
  fs.mkdirSync(jobDir(j.id), { recursive: true });
  fs.writeFileSync(partFile(j, i), w.pcm);
  if (!j.have.includes(i)) j.have.push(i);
}

export function fail(id: string, error: string, tab?: string) {
  const j = get(id);
  if (tab && j.claim && j.claim.tab !== tab) throw new AudioError('another tab is rendering it', 409);
  j.status = 'failed';
  j.claim = null;
  j.error = String(error || 'it failed').slice(0, 300);
  save(j);
  tell(j);
  return view(j);
}

export function retry(id: string) {
  const j = get(id);
  if (j.status !== 'failed' && j.status !== 'cancelled') throw new AudioError(`the job is ${j.status}`, 409);
  Object.assign(j, { status: 'waiting', error: null, claim: null, waitSince: Date.now() });
  save(j);
  if (j.engine === 'server') void serverRender(j);
  return view(j);
}

export function cancel(id: string) {
  const j = get(id);
  if (j.status === 'done') throw new AudioError('the file is made already', 409);
  Object.assign(j, { status: 'cancelled', claim: null });
  save(j);
  return view(j);
}

/** Every few seconds: a claim that lapsed puts the job back for another tab; one nobody takes for WAIT_MS fails. */
export function sweep(now = Date.now()) {
  load();
  for (const j of jobs.values()) {
    if (j.engine !== 'browser') continue;
    if (j.status === 'rendering' && j.claim && j.claim.until <= now) {
      Object.assign(j, { status: 'waiting', claim: null, waitSince: now });
      save(j);
    } else if (j.status === 'waiting' && now - j.waitSince > WAIT_MS) {
      fail(j.id, `No browser tab was open to render it (${missing(j).length} of ${j.parts.length} parts left). Open Kriya in a browser and press Retry: it goes on from where it stopped.`);
    }
  }
}
let timer: NodeJS.Timeout | null = null;
export function startSweep(ms = Number(process.env.UPA_AUDIO_SWEEP_MS ?? 5000)) {
  if (timer) clearInterval(timer);
  timer = ms > 0 ? setInterval(() => sweep(), ms) : null;
  timer?.unref();
}

// ---------------------------------------------------------------- the speech server renders it

const serverRuns = new Set<string>();
async function serverRender(j: Job) {
  if (serverRuns.has(j.id)) return;
  serverRuns.add(j.id);
  try {
    j.status = 'rendering';
    save(j);
    for (const i of missing(j)) {
      if (j.status !== 'rendering') return;
      const wav = await speakWav(j.parts[i]!, j.voice || undefined, { language: j.language });
      addPart(j, i, wav);
      save(j);
    }
    await finish(j);
  } catch (e) {
    if (j.status === 'rendering') fail(j.id, `The speech server failed: ${(e as Error).message}`);
  } finally {
    serverRuns.delete(j.id);
  }
}

// ---------------------------------------------------------------- stitching and encoding

let ffmpegSeen: boolean | null = null;
export const hasFfmpeg = () => (ffmpegSeen ??= spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0);
export const _setFfmpeg = (v: boolean | null) => void (ffmpegSeen = v);

/** ffmpeg's arguments for 16-bit mono PCM at `rate` on stdin → `format` in `out`. */
export function ffmpegArgs(format: Format, rate: number, out: string): string[] {
  const codec: Record<Format, string[]> = {
    mp3: ['-c:a', 'libmp3lame', '-q:a', '4'],
    m4a: ['-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart'],
    ogg: ['-c:a', 'libopus', '-b:a', '48k', '-application', 'voip'],
    wav: ['-c:a', 'pcm_s16le'],
  };
  const muxer: Record<Format, string> = { mp3: 'mp3', m4a: 'ipod', ogg: 'ogg', wav: 'wav' };
  return ['-v', 'error', '-nostdin', '-y', '-f', 's16le', '-ar', String(rate), '-ac', '1', '-i', 'pipe:0', ...codec[format], '-f', muxer[format], out];
}

function stitch(j: Job): Buffer {
  const gap = Buffer.alloc(Math.round((j.rate ?? 24000) * GAP_S) * 2);
  const bufs: Buffer[] = [];
  j.parts.forEach((_, i) => {
    if (i) bufs.push(gap);
    bufs.push(fs.readFileSync(partFile(j, i)));
  });
  return Buffer.concat(bufs);
}

function encode(pcm: Buffer, format: Format, rate: number, out: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = execFile('ffmpeg', ffmpegArgs(format, rate, out), { timeout: 30 * 60_000, maxBuffer: 1024 * 1024 }, (err, _o, stderr) => (err ? reject(new Error(String(stderr || err.message).trim().slice(0, 300))) : resolve()));
    p.stdin?.on('error', () => {});
    p.stdin?.end(pcm);
  });
}

/** A name in Outputs that isn't taken: name.mp3, name-2.mp3… Outputs is made, or opened, for the server (shareddirs.ts). */
async function freeName(base: string, ext: string) {
  await ensureSharedDir(outDir());
  for (let n = 1; ; n++) {
    const f = path.join(outDir(), `${base}${n > 1 ? `-${n}` : ''}.${ext}`);
    if (!fs.existsSync(f)) return f;
  }
}

async function finish(j: Job) {
  j.status = 'encoding';
  j.claim = null;
  save(j);
  try {
    const rate = j.rate ?? 24000;
    const pcm = stitch(j);
    j.seconds = Math.round((pcm.length / 2 / rate) * 10) / 10;
    let format = j.format;
    if (format !== 'wav' && !hasFfmpeg()) {
      format = 'wav';
      j.note = `ffmpeg isn't installed here, so it was saved as WAV instead of ${j.format.toUpperCase()}`;
    }
    const out = await freeName(j.name, format);
    const tmp = `${out}.part`;
    if (format === 'wav') fs.writeFileSync(tmp, pcmToWav(pcm, rate));
    else await encode(pcm, format, rate, tmp);
    fs.renameSync(tmp, out);
    j.file = out;
    j.status = 'done';
    save(j);
    // The parts aren't needed any more (the job's record stays, for the chat card and the status verb).
    for (const f of fs.readdirSync(jobDir(j.id))) if (f.endsWith('.pcm')) fs.rmSync(path.join(jobDir(j.id), f), { force: true });
    tell(j);
  } catch (e) {
    fail(j.id, `Encoding failed: ${(e as Error).message}`);
  }
}

/** A job the agent started: it hears how it ended (it tells the user; the chat shows the player already). */
function tell(j: Job) {
  if (j.by !== 'agent') return;
  if (j.status === 'done') enqueue('audio file', `The audio file "${j.title}" is ready: ${j.file} (${fmtDuration(j.seconds ?? 0)}${j.note ? `; ${j.note}` : ''}). The chat shows it with a player and a download link: tell the user in one short line, don't repeat the path.`);
  else if (j.status === 'failed') enqueue('audio file', `The audio file "${j.title}" (job ${j.id}) failed: ${j.error}`);
}

// ---------------------------------------------------------------- verbs and routes

export const VERBS = {
  render_audio: {
    description:
      'Turn a text (or a text file) into an audio file the user can play and download: MP3 by default, or M4A, WAV, Ogg. ' +
      'It is spoken with Kriya\'s voice in the user\'s browser (engine "browser", chosen voice and speed; English only) or by the text-to-speech server set up in Settings (engine "server"; other languages). ' +
      'Markdown, code and links are left out, so write the text as it should be heard. Long texts are rendered in parts with progress in the chat. ' +
      'It returns at once with the job; the file lands in the Outputs folder and the chat shows it with a player and a download link, and you get an inbox message when it is ready. ' +
      'For non-English text with only the browser voices, it says so: suggest a server voice.',
    input: {
      text: z.string().max(MAX_CHARS).optional().describe('The text to speak (plain sentences; give this or file)'),
      file: z.string().max(4000).optional().describe('Absolute path of a text, Markdown or HTML file to speak'),
      format: z.enum(['mp3', 'm4a', 'wav', 'ogg', 'opus']).optional().describe('mp3 (default), m4a, wav or ogg'),
      voice: z.string().max(80).optional().describe('A voice id (the browser model\'s, e.g. F1/M1 for Supertonic, or the server\'s); default: the one in Settings'),
      speed: z.number().min(0.5).max(2).optional().describe('1 is normal'),
      engine: z.enum(['auto', 'browser', 'server']).optional().describe('auto (default): the browser when voice is in the browser, else the server'),
      title: z.string().max(80).optional().describe('A short title: the chat card and the file name'),
      language: z.string().max(12).optional().describe('The language code when it is not English (server engine)'),
    },
    run: (a: StartInput) => {
      const j = start(a, 'agent');
      return { job_id: j.id, status: j.status, engine: j.engine, parts: j.parts.length, note: j.engine === 'browser' ? 'Rendering in the user\'s open Kriya tab; the file appears in the chat (player + download) and in Outputs when done. Don\'t wait for it: finish your reply.' : 'The speech server is rendering it; the file appears in the chat and in Outputs when done.' };
    },
  },
  render_audio_status: {
    description: 'How an audio file job (render_audio) is doing: status, parts done, and the file when it is ready.',
    input: { job_id: z.string().max(64) },
    run: (a: { job_id: string }) => view(get(a.job_id)),
  },
};

type Ctx = { json: (res: http.ServerResponse, status: number, body: unknown) => void; readJson: (req: http.IncomingMessage) => Promise<any>; readBody: (req: http.IncomingMessage, limit?: number) => Promise<Buffer>; fromPanel: boolean };

export async function panelRoute(req: http.IncomingMessage, res: http.ServerResponse, p: string, method: string, ctx: Ctx): Promise<boolean> {
  if (!p.startsWith('/api/audio/')) return false;
  try {
    if (p === '/api/audio/jobs' && method === 'GET') return ctx.json(res, 200, { jobs: open().map(view), engines: engines() }), true;
    if (p === '/api/audio/jobs' && method === 'POST') {
      if (!ctx.fromPanel) throw new AudioError('only the panel itself starts audio files', 403);
      const b = await ctx.readJson(req);
      const pick = (k: string) => (typeof b[k] === 'string' ? b[k] : undefined);
      return ctx.json(res, 200, view(start({ text: pick('text'), format: pick('format'), voice: pick('voice'), engine: pick('engine'), title: pick('title'), language: pick('language'), ...(typeof b.speed === 'number' ? { speed: b.speed } : {}) }, 'user'))), true;
    }
    const m = p.match(/^\/api\/audio\/jobs\/([\w-]{1,64})(?:\/(claim|fail|retry|cancel|parts\/(\d{1,6})))?$/);
    if (!m) return false;
    const id = m[1]!;
    if (!m[2] && method === 'GET') {
      const j = get(id);
      return ctx.json(res, 200, { ...view(j), texts: j.parts, have: j.have }), true;
    }
    if (method === 'GET') return false;
    if (!ctx.fromPanel) throw new AudioError('only the panel itself renders audio files', 403);
    if (m[2] === 'claim' && method === 'POST') return ctx.json(res, 200, claim(id, String((await ctx.readJson(req)).tab ?? '').slice(0, 64))), true;
    if (m[3] && method === 'PUT') {
      const tab = String(req.headers['x-upa-tab'] ?? '').slice(0, 64);
      return ctx.json(res, 200, await putPart(id, Number(m[3]), await ctx.readBody(req, MAX_PART_BYTES), tab)), true;
    }
    if (m[2] === 'fail' && method === 'POST') {
      const b = await ctx.readJson(req);
      return ctx.json(res, 200, fail(id, String(b.error ?? ''), String(b.tab ?? ''))), true;
    }
    if (m[2] === 'retry' && method === 'POST') return ctx.json(res, 200, retry(id)), true;
    if (m[2] === 'cancel' && method === 'POST') return ctx.json(res, 200, cancel(id)), true;
    return false;
  } catch (e) {
    if (e instanceof AudioError) return ctx.json(res, e.status, { error: e.message }), true;
    throw e;
  }
}

/** For tests. */
export function _reset() {
  jobs.clear();
  loaded = false;
  serverRuns.clear();
  ffmpegSeen = null;
}
