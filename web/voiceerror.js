// Voice failures in plain words (0.4.9 R10b). A voice message that wasn't sent, or a reply that wasn't spoken, never
// shows what the engine threw ("memory access out of bounds", "OrtRun(): …", "HTTP 503"): voiceProblem() says what
// happened and what to do, and keeps the engine's words as `detail`, which the page puts behind a small "details"
// toggle (web/voicefailed.js in the chat, web/app/voice-ui.js in the voice overlay).
// Where the failure came from is told by the caller (web/voice.js tags its errors: where 'browser' | 'server', half
// 'asr' | 'tts', status); an untagged error that reads like an engine's is counted as this browser's engine. Pure: no
// DOM (test/voiceerror.test.ts runs it in Node).

/** Settings → Voice & speech (the settings page's own deep link, web/one/sections.js). */
export const VOICE_SETTINGS_HREF = '/setup#settings/voice';
export const VOICE_SETTINGS_LABEL = 'Settings → Voice & speech';

/**
 * Words only an engine says: a WebAssembly trap, ONNX Runtime, WebGPU, a worker that died, Transformers.js. Wider than
 * browservoicelib asrTrap (which decides on a restart): this only decides that the words aren't for people.
 */
const ENGINE = /memory access out of bounds|unreachable|RuntimeError|Aborted\(|\bOrt[A-Z]\w*|onnx|ort-wasm|wasm|WebAssembly|WebGPU|GPUBuffer|mapAsync|device.{0,20}lost|out of memory|table index|null function|voice engine (?:restarted|stopped)|speech recognition gave no answer|failed in this browser|got stuck in this browser|stopped working in this browser|Speech in this browser failed|EncodingError|Unable to decode audio data|unknown speech-to-text model|needs WebGPU|Can't create a session|ERROR_CODE|\bat [\w$.]+ \(/i;
/** An error a person shouldn't be shown as it is. */
export const engineWords = (s) => ENGINE.test(String(s ?? ''));

/** "Granite on build-box:8150" from the status's servers entry ({label, machine}), or ''. */
export function serverWho(s) {
  if (!s || typeof s !== 'object') return '';
  const label = typeof s.label === 'string' ? s.label.trim() : '';
  const machine = typeof s.machine === 'string' ? s.machine.trim() : '';
  return label && machine ? `${label} on ${machine}` : label || machine;
}

const raw = (e) => String(e?.message ?? e ?? '').trim();

/**
 * A voice failure → { kind, text, short, detail, settings, resend }.
 * - e: the error. Tags read from it: where ('browser' | 'server'), half ('asr' | 'tts'), status (the HTTP status of
 *   a server call; 0: the request never got an answer), down (a 503/504).
 * - opts: half (when e doesn't say; 'asr' by default), servers ({asr: {label, machine}, tts: …} from
 *   /api/voice/status), kept (a recording is kept on this device: Resend can send it; true for a take).
 * kind: 'browser' (this browser's speech engine), 'server' (a voice server), 'network' (Kriya One itself wasn't
 * reached), 'other' (anything else: its own words when they are plain).
 * text: the sentence for the chat; short: a few words for the voice overlay; detail: the engine's own words (for
 * "details"; '' when they add nothing); settings: offer the link to Settings → Voice & speech; resend: offer Resend.
 */
export function voiceProblem(e, { half, servers = null, kept = true } = {}) {
  const msg = raw(e);
  const part = e?.half === 'tts' || e?.cause === 'tts' ? 'tts' : e?.half === 'asr' ? 'asr' : half ?? 'asr';
  const status = Number.isFinite(e?.status) ? e.status : null;
  // Untagged: an engine's words are this browser's engine; a status alone doesn't say which server (the chat's own).
  const where = e?.where ?? (engineWords(msg) || e?.stuck || e?.trap ? 'browser' : null);
  const saved = kept ? 'Your recording is saved: ' : '';
  // The technical words: the engine's own (an error that is already plain words carries them as e.detail).
  const tech = typeof e?.detail === 'string' && e.detail ? e.detail : msg;
  const out = (kind, text, short, extra = {}) => ({ kind, text, short, detail: tech && tech !== text ? tech : '', settings: false, resend: kept && part === 'asr', ...extra });

  if (where === 'browser') {
    if (part === 'tts') {
      return out('browser', `Speech stopped working in this browser, so the reply wasn’t spoken. Try again, or switch the voice in ${VOICE_SETTINGS_LABEL}.`, 'Speech stopped working in this browser', { settings: true, resend: false });
    }
    return out('browser', `Speech recognition stopped working in this browser. ${kept ? 'Your recording is saved: Resend, or switch' : 'Switch'} the speech model in ${VOICE_SETTINGS_LABEL}.`, 'Speech recognition stopped working in this browser', { settings: true });
  }

  if (where === 'server') {
    // status 0 / no status with a network failure: the request didn't reach Kriya One (or its answer didn't come back).
    if (status === 0 || /^Upload stopped \(network\)$|Failed to fetch|NetworkError|Load failed/i.test(msg)) {
      const next = part === 'tts' ? 'The reply wasn’t spoken.' : kept ? `${saved}it goes again by itself when Kriya One answers, or Resend.` : 'Try again when the connection is back.';
      return out('network', `Kriya One couldn’t be reached (the connection dropped). ${next}`, 'The connection dropped');
    }
    const who = serverWho(servers?.[part]);
    const name = `The ${part === 'tts' ? 'voice' : 'speech'} server${who ? ` (${who})` : ''}`;
    const then = (asr) => (part === 'tts' ? ', so the reply wasn’t spoken.' : kept ? `. ${saved}${asr}` : '.');
    if (e?.down || status === 503 || status === 504) return out('server', `${name} isn’t answering${then('Resend when it’s back.')}`, `${name} isn’t answering`);
    if (status !== null && status >= 500) return out('server', `${name} couldn’t ${part === 'tts' ? 'speak the reply' : 'hear this recording'}${part === 'tts' ? '.' : then('Resend to try again.')}`, `${name} had a problem`);
    // A 4xx: the server's own words are meant to be shown ("Unsupported audio type …"), unless they are an engine's.
    if (msg && !engineWords(msg)) return out('other', msg, msg, { detail: '' });
    return out('server', `${name} didn’t take this ${part === 'tts' ? 'reply' : 'recording'}.`, `${name} had a problem`);
  }

  // Anything else (the chat didn't take the message, nothing was heard): its own words, when they are plain.
  if (msg && !engineWords(msg)) return out('other', msg, msg, { detail: '' });
  return out('other', part === 'tts' ? 'The reply couldn’t be spoken.' : `The voice message couldn’t be sent. ${saved}${kept ? 'Resend to try again.' : ''}`.trim(), part === 'tts' ? 'The reply couldn’t be spoken' : 'Not sent');
}

/** Tag an error with where it came from (kept on the error, so a caller further up can tell). */
export function tagVoice(e, tags) {
  const err = e instanceof Error ? e : new Error(String(e ?? 'failed'));
  for (const [k, v] of Object.entries(tags)) if (err[k] === undefined) err[k] = v;
  return err;
}
