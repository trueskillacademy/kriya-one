// Private sessions: browser_open({url, session, private: true}) gives the session its own browser context in the
// one Chromium (Target.createBrowserContext: its own cookies, storage and cache, nothing shared with the profile or
// other sessions), so parallel jobs can be signed in as different users. browser_close disposes the context: nothing
// is kept. With `profile: "<name>"` its cookies are kept in state/profiles/<name>.json (0600) when the session is
// closed (and after each verb), and put back the next time a private session opens with that profile.
// A context lives as long as the browser: after a restart the session is gone and must be opened again.
import fs from 'node:fs';
import path from 'node:path';
import { STATE, SESSION_RE, VIEWPORT, browserCdp, sessions } from './browser.mjs';

const PROFILES = () => path.join(STATE, 'profiles'); // lazily: browser.mjs and this module import each other
export const profileName = (p) => {
  const n = String(p).trim().toLowerCase();
  if (!SESSION_RE.test(n)) throw new Error(`bad profile name "${String(p).slice(0, 40)}" (a short slug: a-z 0-9 - _)`);
  return n;
};
const profileFile = (p) => path.join(PROFILES(), `${profileName(p)}.json`);

/** The private sessions' contexts (for the download behaviour). */
export const privateContexts = () => Object.values(sessions()).filter((s) => s.private && s.context).map((s) => s.context);

export async function contextAlive(id) {
  const { browserContextIds = [] } = await (await browserCdp()).send('Target.getBrowserContexts', {}, 5000);
  return browserContextIds.includes(id);
}

/** A new context (cookies of `profile` put back) and its first tab; returns { context, targetId }. */
export async function openContext({ profile = null } = {}) {
  const b = await browserCdp();
  const { browserContextId } = await b.send('Target.createBrowserContext', { disposeOnDetach: false });
  if (profile) {
    try {
      const cookies = JSON.parse(fs.readFileSync(profileFile(profile), 'utf8')).cookies ?? [];
      if (cookies.length) await b.send('Storage.setCookies', { cookies, browserContextId });
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  return { context: browserContextId, targetId: await newTab(browserContextId) };
}

/** Another tab in an existing context (the session's tab was closed). */
export async function newTab(context) {
  const { targetId } = await (await browserCdp()).send('Target.createTarget', { url: 'about:blank', newWindow: true, background: true, width: VIEWPORT.width, height: VIEWPORT.height, browserContextId: context });
  return targetId;
}

/** Keep the context's cookies in its profile file. */
export async function saveProfile(rec) {
  if (!rec?.private || !rec.profile || !rec.context) return;
  const { cookies = [] } = await (await browserCdp()).send('Storage.getCookies', { browserContextId: rec.context }, 5000);
  fs.mkdirSync(PROFILES(), { recursive: true, mode: 0o700 });
  const tmp = `${profileFile(rec.profile)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ cookies, at: Date.now() }), { mode: 0o600 });
  fs.renameSync(tmp, profileFile(rec.profile));
}

/** Dispose the context (its tabs, cookies, storage, cache), after saving its profile if it has one. */
export async function closeContext(rec) {
  if (!rec?.context) return;
  await saveProfile(rec).catch(() => {});
  await (await browserCdp()).send('Target.disposeBrowserContext', { browserContextId: rec.context }, 10000).catch(() => {});
}
