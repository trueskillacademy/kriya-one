import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { tellDriver } from './browserhandoff.ts';
import { workApi, vaultEnabled } from './localwork.ts';
import { paths } from './config.ts';
import { command, describe, parse, resolved, spellOut, type Parsed } from './dictategrammar.ts';
import { postTranscribe } from './asrclient.ts';
import { ofKind, byId, type Endpoint } from './services.ts';
import { browserState, cdp, JS_AFTER, JS_FOCUSED, page } from './vault.ts';
import { personalSessions, playPrivate } from './voicesession.ts';

// Secure dictation (docs/SECURE-DICTATION.md): the user says a password or a one-time code letter by letter and it is
// typed into the focused field of a browser session: never through the assistant.
//
//   panel   only the owner's own panel (the panel token, panelauth.ts; role owner or the password login) can start it:
//           a "Dictate secret" button when a password / code field is focused in a live view, the browser hand-off
//           banner, a clicker button, or saying "secure dictation";
//   speech  the panel posts each take here (POST /api/dictate/<id>/take, its own route: not /api/voice, not the chat);
//           it goes straight to the install's local speech-to-text service (Settings → Services, kind asr) without the
//           vocabulary, keywords or the "keep a failed long take" of voice.ts; the audio buffer is zeroed after;
//   parse   dictategrammar.ts first; only the words it couldn't place go to the local LLM (kind llm; temperature 0,
//           no tools, no history), each run of them on its own: the characters already placed never go there;
//   confirm the panel shows a masked preview ("11 characters: 2 capitals, 3 digits, 1 symbol"), reveals it only while
//           a button is held, and reads it back only on a phone (a device voice session), never on the panel / TV;
//   type    "enter": typed into the focused field over CDP exactly as vault_fill does (vault.ts: JS_FOCUSED, then
//           Input.insertText, then JS_AFTER masks the field), or set on a linked phone (set_text); the value is
//           zeroed at once; the assistant is told only "typed 11 characters"; an audit line without the value goes to
//           the launchpad's vault audit (and state/dictate-audit.jsonl);
//   options "save to the vault for this site" (a personal entry, launchpad /agent-api/vault/dictated), and next time
//           one click types the saved entry (no speaking).
//
// Never: the value in a log line, a bus event, the chat, the inbox, a file, an error message or a URL. Sites on the
// organisation's "never dictate" list (Launchpad settings, dictateNeverSites; UPA_DICTATE_NEVER_SITES standalone) are
// refused. Rate-limited per action. One dictation at a time; idle ones are wiped after IDLE_MS.

export class DictateError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const IDLE_MS = Number(process.env.UPA_DICTATE_IDLE_MS ?? 3 * 60_000);
const MAX_AUDIO = 4 * 1024 * 1024; // ~2 minutes of 16 kHz WAV: plenty for one password
const MAX_VALUE = 256;
const SESSION_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const TAKE_TYPES: Record<string, string> = { 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'mp4' };

// ---------------------------------------------------------------- rate limits (per action, sliding window)

const WINDOW_MS = 10 * 60_000;
const LIMITS: Record<string, number> = { start: 12, take: 40, enter: 10, reveal: 30, readback: 10, vault: 10 };
const hits = new Map<string, number[]>();
function limit(action: keyof typeof LIMITS) {
  const now = Date.now();
  const list = (hits.get(action) ?? []).filter((t) => now - t < WINDOW_MS);
  if (list.length >= LIMITS[action]!) throw new DictateError('too many tries in a short time: wait a few minutes', 429);
  list.push(now);
  hits.set(action, list);
}

// ---------------------------------------------------------------- the one dictation in progress

type Kind = 'password' | 'code' | 'text';
type Dictation = { id: string; session: string; target: string; host: string; kind: Kind; value: Buffer | null; timer: NodeJS.Timeout | null };
let current: Dictation | null = null;

function wipe(d: Dictation | null) {
  if (!d) return;
  d.value?.fill(0);
  d.value = null;
  if (d.timer) clearTimeout(d.timer);
  d.timer = null;
  if (current === d) current = null;
}

function touch(d: Dictation) {
  if (d.timer) clearTimeout(d.timer);
  d.timer = setTimeout(() => wipe(d), IDLE_MS);
  d.timer.unref?.();
}

function get(id: string): Dictation {
  if (!current || current.id !== id) throw new DictateError('that dictation has ended: start again', 404);
  touch(current);
  return current;
}

const preview = (d: Dictation) => {
  const v = d.value ? d.value.toString('utf8') : '';
  return { id: d.id, session: d.session, host: d.host, kind: d.kind, length: [...v].length, preview: describe(v) };
};

// ---------------------------------------------------------------- the browser session's tab and its focused field

/** The CDP target a browser session drives (the web-browser tool's state/sessions/<name>.json; main: active.json). */
export function targetOf(session: string): string | null {
  const read = (f: string) => {
    try {
      const id = JSON.parse(fs.readFileSync(f, 'utf8')).id;
      return typeof id === 'string' && /^[A-Za-z0-9]{8,64}$/.test(id) ? id : null;
    } catch {
      return null;
    }
  };
  return read(path.join(browserState(), 'sessions', `${session}.json`)) ?? (session === 'main' ? read(path.join(browserState(), 'active.json')) : null);
}

// In the page: what the focused field is (through same-origin frames), without touching it.
const JS_KIND = `(() => {
  let el = document.activeElement;
  while (el && el.tagName === 'IFRAME') { let d = null; try { d = el.contentDocument; } catch {} if (!d) return null; el = d.activeElement; }
  if (!el) return null;
  const input = el.tagName === 'INPUT' && !/^(button|submit|checkbox|radio|image|reset|file|hidden|range|color)$/i.test(el.type);
  if (!input && el.tagName !== 'TEXTAREA' && !el.isContentEditable) return null;
  if (el.type === 'password') return 'password';
  const hint = [el.autocomplete, el.name, el.id, el.placeholder, el.getAttribute('aria-label'), el.inputMode].join(' ');
  if (/one-time-code|otp|one.?time|passcode|verification|\\bcode\\b|\\bpin\\b|2fa|mfa|security.?code/i.test(hint)) return 'code';
  if (/current-password|new-password|password|passwd|secret/i.test(hint)) return 'password';
  return 'text';
})()`;

async function focusOf(session: string): Promise<{ target: string; host: string; kind: Kind | null }> {
  const target = targetOf(session);
  if (!target) throw new DictateError(`browser session "${session}" has no page open`, 409);
  const pg = await page(target);
  const c = await cdp(pg.ws);
  try {
    const kind = (await c.send('Runtime.evaluate', { expression: JS_KIND, returnByValue: true })).result?.value ?? null;
    return { target, host: pg.host, kind };
  } finally {
    c.close();
  }
}

// ---------------------------------------------------------------- never dictate

async function neverSites(): Promise<string[]> {
  return String(process.env.UPA_DICTATE_NEVER_SITES ?? '').split(/[\s,]+/).filter(Boolean);
}

export function hostOn(host: string, sites: string[]) {
  const h = host.toLowerCase().replace(/\.$/, '');
  return !!h && sites.some((s) => {
    const base = s.toLowerCase().trim().replace(/^\*\./, '');
    return !!base && (h === base || h.endsWith(`.${base}`));
  });
}

async function checkSite(host: string) {
  if (hostOn(host, await neverSites())) throw new DictateError(`${host} is on the “never dictate” list: type it yourself or use the vault`, 403);
}

// ---------------------------------------------------------------- speech → text (the local recogniser, nothing kept)

const authHeaders = (s: Endpoint): Record<string, string> => (s.token ? { authorization: `Bearer ${s.token}` } : {});

/** The recognisers on offer (Settings → Services, kind asr), the default first. */
export const recognisers = () => ofKind('asr').map((s) => ({ id: s.id, label: s.label }));

async function recognise(audio: Buffer, type: string, asrId?: string): Promise<string> {
  const list = ofKind('asr');
  const asr = (asrId && list.find((s) => s.id === asrId)) || list[0];
  if (!asr) throw new DictateError('no speech-to-text service is set up (Launchpad: Settings → Services)', 503);
  const form = new FormData();
  form.set('punctuation', 'false');
  form.set('file', new Blob([new Uint8Array(audio)], { type }), `take.${TAKE_TYPES[type]}`);
  let r: Response;
  try {
    r = await postTranscribe(asr, form, { signal: AbortSignal.timeout(Math.max(60_000, asr.timeout_ms ?? 0)) });
  } catch {
    throw new DictateError(`the speech server (${asr.label}) isn't reachable`, 503);
  }
  // Never its body (it could repeat what was said): the status only.
  if (!r.ok) throw new DictateError(`speech recognition failed (${r.status})`, 502);
  const j = (await r.json().catch(() => ({}))) as { text?: unknown };
  return typeof j.text === 'string' ? j.text : '';
}

// ---------------------------------------------------------------- leftovers → the local LLM (only those words)

const LLM_SYSTEM =
  'You turn a few spoken words from someone dictating a password or code, character by character, into the exact characters they mean. ' +
  'Examples: "to" → 2, "won" → 1, "ate" → 8, "for" → 4, "and percent" → &%, "hashtack" → #. ' +
  'Answer with JSON only: {"chars": "<the characters>"}. If you cannot tell, answer {"chars": null}.';

/** The local model's reading of one run of unknown words; null when it can't tell. Temperature 0, no tools, no history. */
async function askLlm(words: string[]): Promise<string | null> {
  const s = (process.env.UPA_DICTATE_LLM && byId(process.env.UPA_DICTATE_LLM)) || ofKind('llm')[0];
  if (!s) return null;
  const model = s.model ?? s.models?.[0] ?? '';
  let r: Response;
  try {
    r = await fetch(`${s.url}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', ...(s.token ? { authorization: `Bearer ${s.token}`, 'x-api-key': s.token } : {}) },
      body: JSON.stringify({ model, max_tokens: 64, temperature: 0, system: LLM_SYSTEM, messages: [{ role: 'user', content: words.join(' ') }] }),
      signal: AbortSignal.timeout(Math.max(20_000, s.timeout_ms ?? 0)),
    });
  } catch {
    return null;
  }
  if (!r.ok) return null;
  const j = (await r.json().catch(() => ({}))) as { content?: { type?: string; text?: string }[] };
  const text = (j.content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('');
  const m = text.match(/\{[\s\S]*\}/);
  let chars: unknown = null;
  try {
    chars = m ? JSON.parse(m[0]).chars : null;
  } catch {}
  // Printable ASCII only, and not much more than was said.
  return typeof chars === 'string' && /^[\x20-\x7e]{1,32}$/.test(chars) && chars.length <= words.length * 4 ? chars : null;
}

async function valueOf(p: Parsed): Promise<{ value: string; unclear: number }> {
  const fills: string[] = [];
  let unclear = 0;
  for (const u of p.unknown) {
    const got = await askLlm(u.words);
    if (got === null) unclear += u.words.length;
    fills.push(got ?? '');
  }
  return { value: resolved(p, fills), unclear };
}

// ---------------------------------------------------------------- typing (the vault's path) and the audit

async function typeInto(target: string, value: string): Promise<{ ok: boolean; why?: string; typed?: boolean; host: string }> {
  const pg = await page(target);
  await checkSite(pg.host);
  const c = await cdp(pg.ws);
  try {
    const focused = (await c.send('Runtime.evaluate', { expression: JS_FOCUSED, returnByValue: true })).result?.value;
    if (!focused?.ok) return { ok: false, why: String(focused?.why ?? 'no field is focused'), host: pg.host };
    await c.send('Input.insertText', { text: value });
    const typed = (await c.send('Runtime.evaluate', { expression: `${JS_AFTER}(${value.length})`, returnByValue: true })).result?.value === true;
    return { ok: true, typed, host: pg.host };
  } finally {
    c.close();
  }
}

/** One audit line, never the value: the vault's audit (the launchpad's, or Kriya One's own onevault) and state/dictate-audit.jsonl. */
async function audit(row: { session: string; host: string; kind: string; result: string }) {
  try {
    fs.mkdirSync(paths.state, { recursive: true });
    fs.appendFileSync(path.join(paths.state, 'dictate-audit.jsonl'), JSON.stringify({ ts: new Date().toISOString(), ...row }) + '\n', { mode: 0o600 });
  } catch {}
  if (vaultEnabled()) await workApi('POST', '/vault/outcome', { entry: '(secure dictation)', field: row.kind, session: 'panel', browser_session: row.session, host: row.host, result: row.result }).catch(() => {});
}

const plural = (n: number) => `${n} character${n === 1 ? '' : 's'}`;

// ---------------------------------------------------------------- the actions

export async function status(session: string) {
  const out: Record<string, unknown> = { recognisers: recognisers(), llm: ofKind('llm').length > 0, phones: [] as unknown[], readback: personalSessions() > 0, active: current ? preview(current) : null };
  try {
    const f = await focusOf(session);
    out.focus = { kind: f.kind, host: f.host };
    out.never = hostOn(f.host, await neverSites());
    if (vaultEnabled() && f.host) {
      const v = await workApi('GET', '/vault', undefined, 3000).catch(() => ({ entries: [] }));
      out.saved = (v.entries ?? []).filter((e: any) => hostOn(f.host, e.domains ?? e.sites ?? [])).flatMap((e: any) => (e.fields ?? []).filter((x: string) => !(e.totp ?? []).includes(x)).map((field: string) => ({ entry: e.name, field })));
    }
  } catch (e) {
    out.focus = null;
    out.why = (e as Error).message;
  }
  return out;
}

export async function start(session: string) {
  if (!SESSION_RE.test(session)) throw new DictateError('bad browser session name');
  limit('start');
  const f = await focusOf(session);
  if (!f.kind) throw new DictateError('no text field is focused in the browser: tap the password or code box first', 409);
  await checkSite(f.host);
  wipe(current);
  const d: Dictation = { id: `dc${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, session, target: f.target, host: f.host, kind: f.kind, value: null, timer: null };
  current = d;
  touch(d);
  return { ...preview(d), note: 'Anyone in the room can hear what you say.' };
}

/** One take: audio in, a preview (or a command) out. `append` adds to what is there; else it replaces it. */
export async function take(id: string, audio: Buffer, type: string, opts: { append?: boolean; asr?: string } = {}) {
  const d = get(id);
  limit('take');
  if (!TAKE_TYPES[type]) throw new DictateError('send the take as audio/wav, audio/webm, audio/ogg or audio/mp4', 415);
  if (!audio.length || audio.length > MAX_AUDIO) throw new DictateError('the recording is empty or too long', 413);
  let text: string;
  try {
    text = await recognise(audio, type, opts.asr);
  } finally {
    audio.fill(0);
  }
  const cmd = command(text);
  if (cmd === 'again') (d.value?.fill(0), (d.value = null));
  if (cmd === 'cancel') return (wipe(d), { ...preview(d), command: cmd });
  if (cmd) return { ...preview(d), command: cmd };
  const p = parse(text);
  text = '';
  const { value, unclear } = await valueOf(p);
  if (!value && unclear) return { ...preview(d), unclear, heard: false };
  const before = opts.append && d.value ? d.value.toString('utf8') : '';
  const next = before + value;
  if ([...next].length > MAX_VALUE) throw new DictateError('that is too long for a password or code');
  d.value?.fill(0);
  d.value = Buffer.from(next, 'utf8');
  return { ...preview(d), unclear, heard: true };
}

/** The value itself, for the panel's hold-to-reveal (only while the button is held; nothing kept there). */
export function reveal(id: string) {
  const d = get(id);
  limit('reveal');
  return { value: d.value ? d.value.toString('utf8') : '' };
}

/** Read it back, spelled, on the user's phone (a device voice session): never on the panel or the TV's speakers. */
export async function readback(id: string) {
  const d = get(id);
  limit('readback');
  if (!d.value?.length) throw new DictateError('nothing to read back yet');
  if (!personalSessions()) throw new DictateError('no phone is connected: open the Kriya app on your phone (the read-back never plays on this screen)', 409);
  const tts = ofKind('tts')[0];
  if (!tts) throw new DictateError('no text-to-speech service is set up', 503);
  let r: Response;
  try {
    r = await fetch(`${tts.url}/v1/tts`, { method: 'POST', headers: { 'content-type': 'application/json', ...authHeaders(tts) }, body: JSON.stringify({ text: spellOut(d.value.toString('utf8')), format: 'mp3', language: tts.language || 'en' }), signal: AbortSignal.timeout(tts.timeout_ms ?? 60_000) });
  } catch {
    throw new DictateError('the speech server is not reachable', 503);
  }
  if (!r.ok) throw new DictateError(`the speech server answered ${r.status}`, 502);
  const audio = Buffer.from(await r.arrayBuffer());
  const n = playPrivate({ audio, type: r.headers.get('content-type') ?? 'audio/mpeg' });
  audio.fill(0);
  return { ok: true, phones: n };
}

export function cancel(id: string) {
  if (current?.id === id) wipe(current);
  return { ok: true };
}

/** "Enter": type it (the browser session's focused field, or a phone), wipe it, tell the driver only the length. */
export async function enter(id: string, opts: { phone?: string; save?: boolean } = {}) {
  const d = get(id);
  limit('enter');
  if (!d.value?.length) throw new DictateError('nothing to type yet: say it first');
  let value: string | null = d.value.toString('utf8');
  const n = [...value].length;
  try {
    if (opts.phone) throw new DictateError('typing on a phone is not available here', 409);
    const r = await typeInto(d.target, value);
    if (!r.ok) {
      await audit({ session: d.session, host: r.host, kind: d.kind, result: `not typed: ${r.why}` });
      // Kept: the user can focus the field and say "enter" again.
      return { ok: false, text: `nothing typed: ${r.why}` };
    }
    let saved = '';
    if (opts.save && d.kind !== 'code') {
      try {
        const s = await workApi('POST', '/vault/dictated', { host: r.host, field: 'Password', value, session: d.session });
        saved = ` and saved to the vault as “${String(s.entry ?? r.host)}”`;
      } catch (e) {
        saved = `; not saved to the vault (${(e as Error).message})`;
      }
    }
    await audit({ session: d.session, host: r.host, kind: d.kind, result: `typed ${plural(n)}${r.typed ? '' : ' (length not confirmed)'}${saved.startsWith(' and saved') ? ', saved to the vault' : ''}` });
    tellDriver(d.session, `secure dictation · ${d.session}`, `The user typed ${plural(n)} into the focused field on ${r.host} (browser session ${d.session}) by secure dictation; you never see the value. Carry on (submit the form if that is next).`);
    return { ok: true, text: `typed ${plural(n)}${saved}${r.typed ? '' : '; the field may have changed it: check the page'}` };
  } finally {
    value = null;
    wipe(d);
  }
}

/** One click, no speaking: type a vault entry saved for this site into the focused field (the owner's own click). */
export async function vaultFill(session: string, entry: string, field: string) {
  if (!SESSION_RE.test(session)) throw new DictateError('bad browser session name');
  limit('vault');
  const target = targetOf(session);
  if (!target) throw new DictateError(`browser session "${session}" has no page open`, 409);
  const pg = await page(target);
  await checkSite(pg.host);
  const who = { session: 'panel', browser_session: session, host: pg.host };
  const got = await workApi('POST', '/vault/reveal', { entry, field, ...who });
  let value: string | null = String(got.value ?? '');
  const n = [...value].length;
  try {
    const r = await typeInto(target, value);
    await workApi('POST', '/vault/outcome', { entry, field, ...who, result: r.ok ? 'typed (one click from the panel)' : `not typed: ${r.why}` }).catch(() => {});
    if (!r.ok) return { ok: false, text: `nothing typed: ${r.why}` };
    tellDriver(session, `secure dictation · ${session}`, `The user typed the saved ${field} of “${String(got.entry ?? entry)}” (${plural(n)}) into the focused field on ${r.host} from the panel; you never see the value.`);
    return { ok: true, text: `typed ${plural(n)}` };
  } finally {
    value = null;
    got.value = null;
  }
}

// ---------------------------------------------------------------- routes (the panel only: http.ts checks who)

type Json = (res: http.ServerResponse, status: number, body: unknown) => void;
type ReadBody = (req: http.IncomingMessage, limit?: number) => Promise<Buffer>;

/**
 * /api/dictate/… for the owner's own panel. `allowed` is http.ts's verdict (owner, the panel token, not a canvas
 * page). Errors are answered here, sanitised (nothing of a take or a value), and never reach the server log.
 */
export async function route(req: http.IncomingMessage, res: http.ServerResponse, url: URL, allowed: boolean, json: Json, readBody: ReadBody): Promise<boolean> {
  const p = url.pathname;
  if (!p.startsWith('/api/dictate')) return false;
  const method = req.method ?? 'GET';
  try {
    if (!allowed) throw new DictateError('secure dictation is only for the owner, from their own panel', 403);
    const body = async () => {
      try {
        return JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}');
      } catch {
        throw new DictateError('invalid JSON');
      }
    };
    if (p === '/api/dictate/status' && method === 'GET') return json(res, 200, await status(url.searchParams.get('session') || 'main')), true;
    if (p === '/api/dictate/start' && method === 'POST') return json(res, 200, await start(String((await body()).session ?? 'main'))), true;
    if (p === '/api/dictate/vault-fill' && method === 'POST') {
      const b = await body();
      return json(res, 200, await vaultFill(String(b.session ?? 'main'), String(b.entry ?? ''), String(b.field ?? ''))), true;
    }
    const m = p.match(/^\/api\/dictate\/(dc[a-z0-9]{4,20})\/(take|reveal|readback|enter|cancel)$/);
    if (m && method === 'POST') {
      const [, id, act] = m as unknown as [string, string, string];
      if (act === 'take') {
        const type = String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
        if (Number(req.headers['content-length'] ?? 0) > MAX_AUDIO) throw new DictateError('the recording is too long', 413);
        const audio = await readBody(req, MAX_AUDIO).catch(() => {
          throw new DictateError('the recording is too long', 413);
        });
        return json(res, 200, await take(id, audio, type, { append: url.searchParams.get('append') === '1', asr: url.searchParams.get('asr') ?? undefined })), true;
      }
      if (act === 'reveal') return json(res, 200, reveal(id)), true;
      if (act === 'readback') return json(res, 200, await readback(id)), true;
      if (act === 'cancel') return json(res, 200, cancel(id)), true;
      const b = await body();
      return json(res, 200, await enter(id, { phone: typeof b.phone === 'string' ? b.phone : undefined, save: b.save === true })), true;
    }
    throw new DictateError('not found', 404);
  } catch (e) {
    // Known errors say what to do; anything else is answered without its message (it could quote a page or a value).
    const known = e instanceof DictateError ? e : null;
    const status = known?.status ?? ((e as { status?: number }).status && Number((e as { status?: number }).status) < 600 ? Number((e as { status?: number }).status) : 500);
    const msg = known?.message ?? (status < 500 && (e as Error).message && (e as Error).message.length < 200 ? (e as Error).message : 'secure dictation failed: try again');
    if (!res.headersSent) json(res, status, { error: msg });
    else res.end();
    return true;
  }
}

/** Tests. */
export function _reset() {
  wipe(current);
  hits.clear();
}
export const _current = () => current;
