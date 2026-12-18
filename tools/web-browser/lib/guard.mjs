// The guard: one small process per running Chromium (started by ensureBrowser, detached, state/guard.pid). It holds a
// browser connection with Target.setAutoAttach (waitForDebuggerOnStart), so every page, frame and worker of every
// context gets, before its first script runs:
// - the honest identity (lib/engine.mjs): Emulation.setUserAgentOverride on pages and frames (navigator.userAgent,
//   navigator.platform, userAgentData and the Sec-CH-UA headers), Network.setUserAgentOverride on workers;
// - with audio on (Launchpad settings → browser & gpu), the session's sink script (lib/audio.mjs) and the
//   speaker-selection permission it needs to find its sink;
// - the permission overrides (lib/permissions.mjs): every kind denied, the per-site rules, and speaker-selection.
// CDP overrides live as long as the connection that set them, hence one long-lived process rather than each MCP server
// or the canvas backend. Worse, when a connection that set a permission override closes, Chromium resets every
// permission override of that browser context, whoever set it: so the guard is the only process that sets them (an
// MCP server that did so wiped the speaker-selection grant whenever it exited, and every page's sound went to the
// default sink, "main"'s, while the live view played silence). It also sets the grant again every few seconds, in
// case another client (a test, a debugger) wiped it. It exits with the browser; ensureBrowser starts it again if it is gone.
//   node lib/guard.mjs        (WEB_BROWSER_STATE etc. as the tool's other processes)
import fs from 'node:fs';
import path from 'node:path';
import { CDP, STATE, http, sessions } from './browser.mjs';
import { ensureSink, sinkLabel, sinkScript } from './audio.mjs';
import { audioTrackerScript } from './tabaudio.mjs';
import { readSettings } from './settings.mjs';
import { audioOn } from './sound.mjs';
import { APPLIED, rulesKey, setOverrides } from './permissions.mjs';

const PID = path.join(STATE, 'guard.pid');
const ROUTED = path.join(STATE, 'audio-routed');
const engine = JSON.parse(fs.readFileSync(path.join(STATE, 'engine.json'), 'utf8'));
const id = engine.identity;
const log = (...a) => console.log(new Date().toISOString(), ...a);

const b = await CDP.connect((await http('/json/version')).webSocketDebuggerUrl);
b.on('close', () => { fs.rmSync(PID, { force: true }); process.exit(0); });

const attached = new Map(); // targetId -> { sid, type, context, sink }
const granted = new Set(); // browser contexts given speaker-selection ('default': the default context)
let audio = audioOn(STATE, null, readSettings(STATE).audio, readSettings(STATE).agentAudio);

const override = { userAgent: id.userAgent, acceptLanguage: id.acceptLanguage, platform: id.platform, userAgentMetadata: id.userAgentMetadata };

async function setup(p) {
  const { sessionId: sid, targetInfo: t, waitingForDebugger } = p;
  try {
    attached.set(t.targetId, { sid, type: t.type, context: t.browserContextId, sink: null });
    if (t.type === 'page' || t.type === 'iframe') {
      await b.send('Emulation.setUserAgentOverride', override, 5000, sid);
      await b.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, 5000, sid).catch(() => {});
      if (t.type === 'page') {
        // Passive audio tracker (zero overhead while sound is off) so tab-level CDP capture can tap AudioContexts
        // and media elements created before browser_audio({on:true}) is called. Sent without waiting for the answers:
        // one session's commands run in order, so it is in place before the tab resumes, and a pop-up isn't held
        // for the round trips (or, by an evaluate in a tab that waits for the debugger, until its timeout).
        const tracker = audioTrackerScript();
        b.send('Page.addScriptToEvaluateOnNewDocument', { source: tracker, runImmediately: !waitingForDebugger }, 5000, sid).catch(() => {});
        if (!waitingForDebugger) b.send('Runtime.evaluate', { expression: tracker }, 5000, sid).catch(() => {});
      }
      if (audio && t.type === 'page') await routeAudio(t.targetId).catch(() => {});
      // A tab that was there before the guard (the first tab, restored ones) took its identity at load: on a fresh
      // browser (GUARD_FRESH, from ensureBrowser's launch) load it again; later (the guard restarted) leave it be.
      if (!waitingForDebugger && t.type === 'page' && process.env.GUARD_FRESH === '1') await b.send('Page.reload', {}, 5000, sid).catch(() => {});
    } else if (/worker/.test(t.type)) {
      await b.send('Network.setUserAgentOverride', override, 5000, sid).catch(() => {});
    }
  } catch (e) {
    log(`setup ${t.type} ${t.targetId}: ${e.message}`);
  } finally {
    if (waitingForDebugger) b.send('Runtime.runIfWaitingForDebugger', {}, 5000, sid).catch(() => {});
  }
}

// Contexts made with Target.createBrowserContext (private sessions) are named; the default one is not.
async function contextKey(context) {
  const { browserContextIds = [] } = await b.send('Target.getBrowserContexts', {}, 5000);
  return context && browserContextIds.includes(context) ? context : 'default';
}
/** speaker-selection for a context: its pages may list the output devices and setSinkId to their session's sink.
 *  Browser.setPermission sets this one permission (grantPermissions would deny every other one). */
async function grantSpeakers(ctx) {
  await b.send('Browser.setPermission', { permission: { name: 'speaker-selection' }, setting: 'granted', ...(ctx === 'default' ? {} : { browserContextId: ctx }) }, 5000);
  granted.add(ctx);
}

/** Play the page's audio into its session's sink (a page no session owns, and "main", use the default sink). */
async function routeAudio(targetId) {
  const a = attached.get(targetId);
  if (!a || a.type !== 'page' || a.sink || a.routing) return;
  const owner = Object.entries(sessions()).find(([, s]) => s.id === targetId)?.[0];
  if (!owner || owner === 'main') return;
  if (!(await ensureSink(STATE, owner))) return;
  if (a.routing || a.sink) return;
  const ctx = await contextKey(a.context);
  if (!granted.has(ctx)) await grantSpeakers(ctx);
  a.routing = true;
  try {
    const source = sinkScript(sinkLabel(owner));
    await b.send('Page.enable', {}, 5000, a.sid); // the script below only takes with the Page domain on
    await b.send('Page.addScriptToEvaluateOnNewDocument', { source, runImmediately: true }, 5000, a.sid);
    await b.send('Runtime.evaluate', { expression: source }, 5000, a.sid).catch(() => {});
  } catch (e) {
    a.routing = false; // the next sweep tries again
    throw e;
  }
  a.sink = owner;
  fs.mkdirSync(ROUTED, { recursive: true });
  fs.writeFileSync(path.join(ROUTED, targetId), owner); // sessionPage waits for this before the first navigation
  log(`audio of ${targetId} → session ${owner}`);
}

b.on('Target.attachedToTarget', (p) => setup(p));
b.on('Target.detachedFromTarget', (p) => { for (const [k, v] of attached) if (v.sid === p.sessionId) attached.delete(k); });
await b.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'browser', exclude: true }, { type: 'tab', exclude: true }, {}] });
fs.writeFileSync(PID, String(process.pid));
log(`guard up (pid ${process.pid}): ${id.platform}, ${id.userAgentMetadata.architecture}`);

// The permission overrides: applied when the rules change (state/permissions-applied.json tells the MCP servers),
// speaker-selection set again every REGRANT ms while sound is on.
const REGRANT = 3000;
let permKey = null, regranted = 0;
async function permissions() {
  const key = rulesKey();
  if (key !== permKey) {
    await setOverrides(b);
    permKey = key;
    regranted = 0;
    const tmp = `${APPLIED}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ key, pid: process.pid, at: Date.now() }));
    fs.renameSync(tmp, APPLIED);
  }
  if (audio && Date.now() - regranted > REGRANT) {
    regranted = Date.now();
    for (const ctx of new Set(['default', ...granted])) await grantSpeakers(ctx).catch(() => granted.delete(ctx)); // a closed context: dropped
  }
}

// A session's tab is known a moment after it was created (sessions/<name>.json), and the audio setting can change.
let busy = false;
const sweep = async () => {
  if (busy) return;
  busy = true;
  try {
    audio = audioOn(STATE, null, readSettings(STATE).audio, readSettings(STATE).agentAudio);
    await permissions().catch((e) => log(`permissions: ${e.message}`));
    if (audio) for (const [tid, a] of attached) if (a.type === 'page' && !a.sink) await routeAudio(tid).catch(() => {});
  } finally { busy = false; }
};
setInterval(sweep, 400);
fs.mkdirSync(path.join(STATE, 'sessions'), { recursive: true });
fs.watch(path.join(STATE, 'sessions'), () => sweep());
