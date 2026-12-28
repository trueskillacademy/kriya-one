// The microphone for an app the person installed (a tool with a page of its own), in Kriya's desktop app. Used by both views:
// the OS view's app windows (web/universe/panels/tool.js) and the canvas (canvas.js).
//
// The desktop app gives the microphone to Kriya's own page and to nothing else (desktop/lib.mjs permissionAllowed), and that
// stays so: every app and every canvas page shares one address, so nobody could tell there which of them asks, and one can
// reach into the other. Instead:
//   - the app asks this page (web/bridge.js stands in for getUserMedia), and this page asks the person, once for each app
//     (server/appmic.ts keeps the yes). The question is Kriya's own, outside the app's frame;
//   - an app with a yes is loaded in a closed frame (canvasframe.js closeFrame): no other page can read it or lead it
//     elsewhere. The first yes loads its page once more; later it opens like that from the start. All others load as ever;
//   - this page opens the microphone and hands the sound to that one frame. A page that took the app's place in the frame
//     does not have the frame's token, so it gets nothing;
//   - one listener: Kriya itself is quiet meanwhile (onAppMic). The desktop app says when no app may listen (a meeting,
//     dictation, Companion, a locked screen, sleep, this view not on the screen); then the sound ends and does not come back
//     by itself;
//   - while it is on, a sign in Kriya's own window names the app and has Stop.
// In a browser none of this is used: there the browser asks, as it always did.
import { panelFetch } from '/ui/panelauth.js';
import { closeFrame, frameHas, isClosed, loadFrame } from '/ui/canvasframe.js';
import { dialog } from '/ui/kit/kit.js';
import { icon } from '/ui/icons.js';

const shell = window.kriyaDesktop?.appMic ?? null;
const frames = new Map(); // an app's frame → { slug, name(), url(), asked }
let yes = new Set(); // the apps with a yes
let held = null; // why no app may listen now, in the desktop app's word
let cur = null; // the one that listens: { slug, name, el, port, stream, ctx, over }
let question = null; // the <dialog> that is open
let quietUntil = 0;
const followers = new Set();

/** f(name of the app that listens, or null), before its microphone opens and after it is off: Kriya listens to nothing then. */
export const onAppMic = (f) => (followers.add(f), () => followers.delete(f));
/** The app that listens now, or null. */
export const appListening = () => cur?.name ?? null;

const WHY = {
  no: 'The microphone stays off: you chose Not now. To use it, start it again and choose Allow.',
  enough: 'The microphone stays off. To be asked again, close this app and open it again.',
  asking: 'Kriya is asking about the microphone already. Answer there first.',
  page: 'This page can’t use the microphone in Kriya.',
  stopped: 'You stopped the microphone in Kriya’s window. Start it again when you want.',
  back: 'You took the microphone back in Settings. Start it again and choose Allow if this app may use it.',
  meeting: 'Meeting Coach is using the microphone. Start it again when the meeting is over.',
  dictation: 'You are dictating, so the microphone is off here. Start it again when you are done.',
  companion: 'Companion is open and listens. Close Companion, then start the microphone again.',
  talk: 'You talked to Kriya, so the microphone is off here. Start it again when you want.',
  locked: 'The microphone went off when the screen was locked. Start it again when you want.',
  sleep: 'The microphone went off when the computer went to sleep. Start it again when you want.',
  hidden: 'The microphone went off because this app was no longer on the screen. Start it again when you want.',
  gone: 'The microphone was unplugged or turned off. Connect it, then start again.',
  NotAllowedError: 'This computer does not let Kriya use the microphone. Allow Kriya under Microphone in the computer’s privacy settings, then start again.',
  NotFoundError: 'No microphone was found. Connect one, then start again.',
  failed: 'The microphone did not start. Another program may be using it. Close that program, then start again.',
};
const other = (name) => `${name} is using the microphone now. Start it here again to use it here.`;

const call = async (path = '', init) => {
  const r = await panelFetch(`/api/one/mic-apps${path}`, { cache: 'no-store', ...init });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  yes = new Set((await r.json()).apps.map((a) => a.slug));
};
/** Which apps have a yes is known before the first of them is loaded. */
export const appMicReady = shell ? call().catch(() => {}) : Promise.resolve();
/** Settings were changed, here or anywhere: a yes that was taken back ends the sound at once. */
export async function appMicChanged() {
  if (!shell) return;
  await call().catch(() => {});
  if (cur && !yes.has(cur.slug)) stop('back');
}

/**
 * `el` will show an app's page (before loadFrame). name(): what the person knows it as; url(): its address now, for the one
 * time it is loaded again.
 */
export function micFrame(el, { slug, name, url }) {
  if (!shell || !slug) return;
  for (const x of frames.keys()) if (!x.isConnected && x !== cur?.el) frames.delete(x);
  el.name = 'kriya-mic'; // web/bridge.js knows by it that it can ask here
  frames.set(el, { slug, name, url, asked: 0 });
  if (yes.has(slug)) closeFrame(el);
}

shell?.onHold((why) => {
  held = why ?? null;
  if (!held) return;
  question?.close();
  stop(held);
});
void shell?.info().then((why) => (held = why ?? null), () => {});

if (shell) {
  addEventListener('message', (e) => {
    if (e.data?.upa !== 'mic' || !e.ports[0]) return;
    const [el, f] = [...frames].find(([x]) => x.isConnected && x.contentWindow === e.source) ?? [];
    if (el) void want(el, f, e.ports[0], e.data);
  });
}

async function want(el, f, port, m) {
  const no = (text) => port.postMessage({ no: text });
  if (!frameHas(el, m.token)) return no(WHY.page);
  if (held) return no(WHY[held] ?? WHY.failed);
  await call().catch(() => {});
  if (!yes.has(f.slug)) {
    if (question) return no(WHY.asking);
    if (f.asked > 2) return no(WHY.enough);
    if (performance.now() < quietUntil) return no(WHY.no); // the same press, asked twice
    f.asked++;
    const said = await ask(f.name());
    quietUntil = performance.now() + 700;
    if (!said || !el.isConnected) return no(held ? WHY[held] ?? WHY.no : WHY.no);
    try {
      await call('', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ slug: f.slug }) });
    } catch {
      return no('Kriya could not keep your answer. Try again.');
    }
    if (!yes.has(f.slug)) return no(WHY.failed);
    f.asked = 0;
  }
  if (!isClosed(el)) {
    // Its page once more, closed off; then it is told to start by itself (UPA.onMic).
    closeFrame(el);
    el.addEventListener('load', () => setTimeout(() => el.contentWindow?.postMessage({ upa: 'mic-start' }, '*')), { once: true });
    loadFrame(el, f.url());
    return;
  }
  if (held) return no(WHY[held] ?? WHY.failed);
  await start(el, f, port, m.audio);
}

/** Kriya's own question. The careful answer has the focus, and Allow takes no click that was meant for what was there before. */
async function ask(name) {
  const said = await dialog({
    title: `${name} wants to use the microphone`,
    body: 'It hears you only while it is open and you have started it. Kriya shows a sign while it listens.\n\nYou can take this back in Settings, under Connected apps.',
    actions: [{ label: 'Not now', value: false, autofocus: true }, { label: 'Allow', value: true, variant: 'primary' }],
    onOpen(d) {
      question = d;
      const allow = d.querySelector('button[value="true"]');
      allow.disabled = true;
      setTimeout(() => (allow.disabled = false), 500);
    },
  });
  question = null;
  return said === true;
}

const flags = (a) => Object.fromEntries(['echoCancellation', 'noiseSuppression', 'autoGainControl'].map((k) => [k, typeof a?.[k] === 'boolean' ? a[k] : true]));

async function start(el, f, port, audio) {
  if (cur) stop('other', other(f.name()));
  const me = (cur = { slug: f.slug, name: f.name(), el, port, stream: null, ctx: null, over: false });
  tell();
  port.onmessage = (e) => e.data?.stop && cur === me && stop('app');
  watchFrames();
  try {
    me.stream = await navigator.mediaDevices.getUserMedia({ audio: { ...flags(audio), channelCount: 1 } });
    if (me.over) return tidy(me);
    me.ctx = new AudioContext({ latencyHint: 'interactive' });
    await me.ctx.audioWorklet.addModule('/ui/app/micsend.js');
    await me.ctx.resume();
    if (me.over) return tidy(me);
  } catch (e) {
    return void (me.over || stop('app', null, WHY[e?.name] ?? WHY.failed));
  }
  const { port1, port2 } = new MessageChannel();
  const node = new AudioWorkletNode(me.ctx, 'kriya-mic-send', { numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' });
  node.port.postMessage({ to: port1 }, [port1]);
  me.ctx.createMediaStreamSource(me.stream).connect(node);
  node.connect(me.ctx.destination); // silent: it only keeps it running
  me.stream.getAudioTracks()[0].addEventListener('ended', () => cur === me && stop('gone'));
  port.postMessage({ ok: true, rate: me.ctx.sampleRate, sound: port2 }, [port2]);
}

function tidy(me) {
  for (const t of me.stream?.getTracks() ?? []) t.stop();
  if (me.ctx && me.ctx.state !== 'closed') void me.ctx.close().catch(() => {});
}
/** The sound ends, and the app is told why in words for the person. refused: it never began. */
function stop(why, text = null, refused = null) {
  const me = cur;
  if (!me) return;
  cur = null;
  me.over = true;
  tidy(me);
  me.port.postMessage(refused ? { no: refused } : { end: why === 'app' ? '' : text ?? WHY[why] ?? '' });
  looker?.disconnect();
  me.el.removeEventListener('load', onLoad);
  tell();
}

// The app was closed (its frame left the page), or another page took its place in the frame.
let looker = null;
const onLoad = () => stop('page');
function watchFrames() {
  const { el } = cur;
  looker ??= new MutationObserver(() => cur && !cur.el.isConnected && stop('app'));
  looker.observe(document, { childList: true, subtree: true });
  el.addEventListener('load', onLoad);
}

// ---- who listens now, in Kriya's own window
let sign = null;
function tell() {
  for (const f of followers) f(cur?.name ?? null);
  if (!sign) {
    sign = Object.assign(document.createElement('div'), { className: 'app-mic', role: 'status' });
    // The OS view's top line, or Classic's.
    const at = document.querySelector('.strip > .sp') ?? document.getElementById('btn-universe');
    if (!at) document.body.append(sign), sign.classList.add('loose');
    else if (at.id) at.before(sign);
    else at.after(sign);
  }
  if (!cur) return sign.replaceChildren();
  const b = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Stop', onclick: () => stop('stopped') });
  b.setAttribute('aria-label', `Stop the microphone of ${cur.name}`);
  sign.replaceChildren(icon('mic'), Object.assign(document.createElement('span'), { textContent: `${cur.name} is listening`, title: `${cur.name} is listening` }), b);
}
