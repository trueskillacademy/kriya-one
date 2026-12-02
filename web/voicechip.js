// Kriya One's title-bar voice warning (0.4.5 N4b): a chip that is there only while voice is on "Voice servers" and the
// default speech-to-text and/or text-to-speech service is down: "Speech recognition down", "Voice down" or "Voice servers
// down" (server/voicewarn.ts decides; GET /api/one/voice/warn). Tapping it opens Settings → Models & services →
// Services. Nothing in browser mode, nothing for a service that isn't the default, and the assistant isn't told.
// With the browser fallback on (0.4.7 U11) it says "Using this browser's voice: <server> is down" instead: from the
// server's warn, and at once from this page's voice (web/browservoice.js's 'kriya:voice-fallback' event) when a take or
// a reply falls back, until the server answers again.

import { icon } from './icons.js';
import { chip } from './kit/kit.js';

const EVERY_MS = 60_000; // the server checks the services every few minutes; asking each minute shows it soon after

/** The chip's words and tooltip from the server's warn ({text, asr, tts} or null). Pure, for the tests. */
export function voiceWarnText(w) {
  if (!w || typeof w.text !== 'string') return null;
  if (w.fallback) return { text: w.text, title: `${w.text}: speech runs in this browser until the server answers again. Open Settings → Services`, fallback: true };
  const part = (p, what) => (p ? `${what} “${p.label}” is down: ${p.error}` : null);
  const why = [part(w.asr, 'The default speech-to-text service'), part(w.tts, 'the default text-to-speech service')].filter(Boolean).join('; ');
  return { text: w.text, title: `${why.charAt(0).toUpperCase()}${why.slice(1)}. Open Settings → Services` };
}

/**
 * The chip for a header. call(path, init): the page's fetch with its panel token. open(): go to Settings → Services
 * (default: the settings page's #settings/models/services). Returns the element; it keeps itself up to date.
 */
export function voiceWarnChip({ call, open = () => (location.href = '/setup#settings/models/services'), cls = 'chip', every = EVERY_MS } = {}) {
  // The kit's chip (web/kit), status "down", as a button: a tap opens Settings → Services.
  const $c = chip('', 'down', { onClick: () => open() });
  $c.classList.add(...String(cls).split(/\s+/).filter(Boolean), 'one-voicewarn');
  $c.id = 'one-voicewarn';
  $c.hidden = true;
  let last = null; // the server's warn
  let local = ''; // this page's fallback, while it lasts
  const draw = (w) => {
    last = w;
    const t = local ? voiceWarnText({ text: local, fallback: true }) : voiceWarnText(w);
    $c.hidden = !t;
    if (!t) return;
    // The fallback: voice still works (amber, the browser's mic); a plain "down": red, the mic off.
    $c.dataset.status = t.fallback ? 'warn' : 'down';
    $c.replaceChildren(icon(t.fallback ? 'mic' : 'mic-off'), Object.assign(document.createElement('b'), { textContent: t.text }));
    $c.title = t.title;
    $c.setAttribute('aria-label', `${t.text}. Open Settings, Services`);
  };
  const load = async () => {
    try {
      const r = await call('/api/one/voice/warn', { credentials: 'same-origin', cache: 'no-store' });
      if (r.ok) draw((await r.json()).warn ?? null);
    } catch {
      /* offline: keep what it shows */
    }
  };
  addEventListener('kriya:voice-fallback', (e) => {
    const t = String(e.detail?.text ?? '');
    if (t === local) return;
    local = t;
    if (t) draw(last);
    else void load().then(() => draw(last)); // back on the server: what the server says now
  });
  void load();
  setInterval(() => document.visibilityState === 'visible' && void load(), every);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void load());
  return $c;
}
