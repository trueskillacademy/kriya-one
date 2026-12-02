// browser_audio (item 55): the agent turns the live view's sound on or off for one session.
// - The request: state/sound[-<session>].json = {on, volume, at}, written by the MCP server. While it is on, that
//   session's sound streams to its live views even with Launchpad settings → browser & gpu → "Stream audio to the live
//   view" off (audioOn: the install's setting OR the session's request), and the guard routes the pages' audio.
//   It is this agent's own state (the tool's folder): the install's setting is not changed.
// - Launchpad settings → browser & gpu → "Agents may turn on browser sound" (settings.agentAudio, default on): off, a
//   request counts for nothing and the verb answers "sound is turned off by your admin".
// - The live view gets the request through its state events ({sound}) and starts playing. A browser only starts an
//   AudioContext after a gesture on that device, so it shows a big "Tap to hear" button; one tap starts the sound.
// - What the views did: state/soundview[-<session>].json = [{id, device, playing, waiting, at}], written by the
//   canvas backend (server.mjs) from POST /api/sound; the verb waits briefly for it and answers in one line.
// No imports from browser.mjs (the guard and browser.mjs import this file).
import fs from 'node:fs';
import path from 'node:path';

const file = (state, base, session) => path.join(state, !session || session === 'main' ? `${base}.json` : `${base}-${session}.json`);
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const writeJson = (f, v) => {
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(v));
  fs.renameSync(tmp, f);
};

let lastAt = 0;
/** Record the agent's request for `session`: {on, volume?: 0–100}. Returns it, with a strictly increasing `at`. */
export function setSound(state, session, { on, volume }) {
  if (volume != null && !(Number.isFinite(volume) && volume >= 0 && volume <= 100)) throw new Error('volume is 0–100');
  const prev = readSound(state, session);
  const at = (lastAt = Math.max(Date.now(), lastAt + 1, (prev?.at ?? 0) + 1));
  const r = { on: !!on, volume: volume == null ? null : Math.round(volume), at };
  writeJson(file(state, 'sound', session), r);
  return r;
}
export const readSound = (state, session) => readJson(file(state, 'sound', session));
export function clearSound(state, session) {
  for (const b of ['sound', 'soundview']) fs.rmSync(file(state, b, session), { force: true });
}

/** Whether `session`'s sound may stream: the install's setting (orgAudio) or the session's request, when agents may
 *  turn sound on (agentAudio). No session: any. */
export function audioOn(state, session, orgAudio, agentAudio = true) {
  if (orgAudio) return true;
  if (!agentAudio) return false;
  if (session) return readSound(state, session)?.on === true;
  try {
    return fs.readdirSync(state).some((f) => /^sound(-[a-z0-9][a-z0-9_-]*)?\.json$/.test(f) && readJson(path.join(state, f))?.on === true);
  } catch { return false; }
}

export const readViews = (state, session) => readJson(file(state, 'soundview', session)) ?? [];
export const writeViews = (state, session, views) => writeJson(file(state, 'soundview', session), views);

/** A short name for the device a live view runs on, from its user agent. */
export function deviceName(ua) {
  ua = String(ua ?? '');
  if (/Android/.test(ua)) return /; wv\)/.test(ua) ? 'Kriya app (Android)' : /Mobile/.test(ua) ? 'Android phone' : 'Android tablet';
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/CrOS/.test(ua)) return 'Chromebook';
  if (/Macintosh/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows PC';
  if (/Linux|X11/.test(ua)) return 'Linux PC';
  return 'a browser';
}

/** The verb's answer: "sound off", "playing", or which devices a tap is waited for on. */
export function soundLine(req, views) {
  if (!req.on) return 'sound off';
  if (views.some((v) => v.playing)) return `playing${req.volume != null ? ` (volume ${req.volume})` : ''}`;
  if (!views.length) return 'sound on; waiting for a tap on the live view (not open: browser_show puts it on the canvas)';
  // A view that is on but gets no sound says why ("Sound is off in Settings", "No audio from this page"; it retries).
  const stuck = views.filter((v) => v.problem);
  if (stuck.length) return `sound on, but no sound reaches ${[...new Set(stuck.map((v) => v.device))].join(' or ')}: ${stuck[0].problem} (the live view keeps trying)`;
  return `sound on; waiting for a tap on ${[...new Set(views.map((v) => v.device))].join(' or ')}`;
}

/** After a request: wait (≤ ms) until every open live view has answered it (its `req` is the request's `at`), then
 *  the views. None open: a short wait, in case one is connecting. */
export async function awaitViews(state, session, req, ms = 3000) {
  const start = Date.now();
  for (;;) {
    const views = readViews(state, session);
    const waited = Date.now() - start;
    if (waited > ms || (views.length ? views.every((v) => (v.req ?? 0) >= req.at) : waited > 600)) return views;
    await new Promise((r) => setTimeout(r, 100));
  }
}

export const ADMIN_OFF = 'sound is turned off by your admin';
/** The browser_audio verb, given the tool's settings: record the request and answer in one line. */
export async function soundVerb(state, session, { on, volume }, settings, wait = awaitViews) {
  if (on && settings?.agentAudio === false) return ADMIN_OFF;
  const req = setSound(state, session, { on, volume });
  return soundLine(req, await wait(state, session, req));
}
