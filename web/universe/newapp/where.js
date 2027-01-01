// "Add New App" when Kriya runs on another computer than the one people look from (REMOTENATIVE1): "Where should it
// run?" takes the place of the three cards, and "On this MacBook" makes an app that is built, kept and run on that Mac.
//   asks(data)         is the question asked? Only on a Mac, and only when the server says Kriya runs elsewhere
//   whereHtml(pick), wireWhere(el, pick, f)   the three choices
//   toMac(k, body)     from "Build it" to a build that runs: which Mac, its one-time set-up, what is missing
//   building(a, server), waiting(k, a)        how far it is; the Mac is asleep
// Which Mac this is, is proven by Kriya's own program on it (server/osnewappmac.ts). This page only passes the secret on.
// All words are in W.
import { platformOf } from '../../appinstall.js';
import { PICTURES } from './glyphs.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const svg = (d) => `<svg class="na-gl" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const LAPTOP = svg('<rect x="4" y="5" width="16" height="11" rx="2"/><path d="M2 19h20"/>');
const SERVER = svg('<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.500h.01M7 16.500h.01"/>');
const GRID = svg('<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>');
const GLOBE = svg('<circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20"/>');

export const DOWNLOAD = 'https://getkriya.in/download/';
const TOOLS = 'https://developer.apple.com/download/all/?q=command%20line%20tools';

const W = {
  ask: 'Where should it run?',
  places: {
    native: { name: 'On this MacBook', line: () => 'A Mac app that also works offline. Only on this MacBook.', pic: LAPTOP },
    desk: { name: 'In Kriya', line: (server) => `Runs on ${server}. Opens on all your devices.`, pic: GRID },
    web: { name: 'On the web', line: () => 'Gets its own address that you can share.', pic: GLOBE },
  },
  first: 'The first time, Kriya sets up this MacBook before it builds the app.',
  setup: { title: 'Set up this MacBook', go: 'Set up this MacBook', no: 'Not now' },
  setupText: (app) => `<p>You do this once. After that, your apps are made right here.</p><ul><li>Kriya adds a small helper to this MacBook.</li><li>Kriya’s own window asks if that is all right.</li><li>Then Kriya goes on with ${app}.</li></ul>`,
  again: '<p>Kriya’s helper on this MacBook is from an older version. Set it up once more.</p>',
  setting: 'Setting up this MacBook',
  steps: ['Answer the question of Kriya’s program. Then it goes on by itself.', 'Checking that it works.'],
  failed: { title: 'This MacBook is not set up', kept: (app) => `What you wrote about ${app} is kept.` },
  program: {
    title: 'Open Kriya’s Mac program',
    text: (server, app) => `<p>To make an app for this MacBook, Kriya needs its own program here. A browser may not do that.</p><ol><li>Get Kriya for Mac and open it.</li><li>Choose “Connect to a Kriya server” and ${server}.</li><li>Add your app there.</li></ol><p>What you wrote about ${app} stays in this window until you close it.</p>`,
    oldTitle: 'Update Kriya’s Mac program',
    old: '<p>Kriya’s program on this MacBook is from an older version, and can’t make apps here yet. Update it, then try again.</p>',
  },
  off: { title: (app) => `${app} waits for your MacBook`, text: '<p>Your MacBook is asleep or not connected.</p><p>Open it, and Kriya goes on by itself. What was made so far is kept.</p>' },
  byHand: '<p>Kriya does not know this MacBook yet. Add it once: open Settings, then Devices, then Machines, and follow “Add a machine”. Then come back here and press Try again.</p>',
  notThere: { title: 'This MacBook is not connected', text: '<p>Kriya’s helper on this MacBook has no connection to Kriya right now. It connects again by itself, usually within a minute.</p>' },
  tools: { title: (app) => `${app} needs Apple’s tools`, more: '<p>They are free and come from Apple: the Command Line Tools are enough. Kriya does not install them. When they are there, press Try again.</p>', get: 'Get Apple’s tools', without: 'Make it without that part' },
  cannot: (app) => `${app} can’t be made for this MacBook`,
  instead: 'Make it in Kriya instead',
};
export const first = W.first;
export const insteadWords = W.instead;

const onMac = () => platformOf({ ua: navigator.userAgent, touch: navigator.maxTouchPoints || 0 }).os === 'mac';
/** `mac` is there only when Kriya runs on another computer than the one this page is on. */
export const asks = (data) => !!data.mac && onMac();
export const nameOf = (kind) => W.places[kind].name;

export const whereHtml = (kind, data) => `<fieldset class="na-where"><legend class="lb">${W.ask}</legend><div>${Object.entries(W.places).map(([k, p]) => `<label><input type="radio" name="na-where" value="${k}"${k === kind ? ' checked' : ''} aria-describedby="na-w-${k}"><span>${p.name}</span>${p.pic}<small id="na-w-${k}">${esc(p.line(data.server))}</small></label>`).join('')}</div></fieldset>`;
export function wireWhere(el, f) {
  // 'input' of the form comes after it: the form hears of the new choice.
  for (const r of el.querySelectorAll('[name="na-where"]')) r.onchange = () => f(r.value);
}

// ---------------------------------------------------------------- which Mac

const program = () => globalThis.kriyaDesktop;
/** Kriya's program on this Mac says which one it is. Nothing is said about why not: the next step is the same. */
export async function findMac(k) {
  if (typeof program()?.appsHere !== 'function') return false;
  try {
    const { secret } = await k.post('mac/secret');
    return (await program().appsHere(secret))?.ok === true;
  } catch {
    return false;
  } finally {
    await k.refresh();
  }
}

/**
 * `k`: what newapp.js gives: post, api, refresh, data(), show(title, html), shut, work, back (to the form), made(app).
 * `body`: what is asked of the server.
 */
export async function toMac(k, body) {
  if (k.data().mac.state !== 'ready') await findMac(k);
  const m = k.data().mac;
  if (m.state === 'none' || m.state === 'old') return setup(k, body, m.state === 'old');
  if (m.state === 'off') return notThere(k, body);
  try {
    k.made((await k.post('create', { ...body, where: 'mac' })).app);
  } catch (e) {
    if (e?.code === 'apple_tools') return tools(k, body, e);
    if (e?.code === 'mac_intel') return tools(k, body, e, true);
    if (e?.code === 'mac_macos') return cannot(k, body, e);
    if (e?.code === 'no_mac' || e?.code === 'mac_old') return setup(k, body, e.code === 'mac_old');
    if (e?.code === 'mac_off') return notThere(k, body);
    throw e;
  }
}

const btn = (name, text, go) => `<button type="button" class="na-btn${go ? ' go' : ''}" data-${name}>${text}</button>`;
const ERR = '<p class="na-err" role="alert"></p>';
/** A step between the form and the build: a picture, a text and its buttons ({ name: f }). */
function step(k, title, html, buttons, on) {
  const el = k.show(title, `<div class="na-ready"><div class="pic">${PICTURES.native}</div><div>${html}<div class="na-row">${buttons}</div></div></div>`);
  for (const [name, f] of Object.entries(on)) {
    const b = el.querySelector(`[data-${name}]`);
    if (b) b.onclick = () => k.work(el, b, () => f(el, b));
  }
  el.querySelector('.go')?.focus();
  return el;
}
const inKriya = (k, body) => async () => k.made((await k.post('create', { ...body, kind: 'desk', lang: undefined })).app);

function setup(k, body, old) {
  const app = esc(body.name);
  if (typeof program()?.appsSetup !== 'function') {
    const has = !!program();
    // This program can say which Mac it is on, but sets nothing up: the way there has always been.
    if (typeof program()?.appsHere === 'function') return step(k, W.setup.title, `${W.byHand}<p>${W.failed.kept(app)}</p>`, `${btn('go', 'Try again', 1)}${btn('kriya', W.instead)}${btn('back', 'Back')}${ERR}`, { go: () => toMac(k, body), kriya: inKriya(k, body), back: k.back });
    return step(k, has ? W.program.oldTitle : W.program.title, has ? W.program.old : W.program.text(esc(k.data().server), app), `${has ? '' : btn('get', 'Get Kriya for Mac', 1)}${btn('back', 'Back')}${btn('kriya', W.instead)}${ERR}`, {
      get: () => void window.open(DOWNLOAD, '_blank', 'noopener'), back: k.back, kriya: inKriya(k, body),
    });
  }
  step(k, W.setup.title, old ? W.again : W.setupText(app), `${btn('go', W.setup.go, 1)}${btn('back', W.setup.no)}${ERR}`, { go: () => settingUp(k, body), back: k.back });
}

async function settingUp(k, body) {
  const el = k.show(W.setting, `<div class="na-ready"><div class="pic">${PICTURES.native}</div><div><p data-step role="status">${W.steps[0]}</p><div class="na-ld"><span class="bar" data-open><i></i></span></div></div></div>`);
  let why = '';
  try {
    const { code } = await k.api('/api/one/machines/join-code', { method: 'POST', body: { label: '' } });
    const r = await program().appsSetup(code);
    if (r?.cancelled) return el.isConnected ? setup(k, body) : undefined;
    if (r?.ok) {
      el.querySelector('[data-step]').textContent = W.steps[1];
      // It connects within seconds. Closed meanwhile: the Mac is set up, and nothing is built.
      for (const end = Date.now() + 40_000; el.isConnected && Date.now() < end; await new Promise((f) => setTimeout(f, 1500))) if ((await findMac(k)) && k.data().mac.state === 'ready') return el.isConnected ? await toMac(k, body) : undefined;
      why = 'The helper is there, but it did not connect to Kriya.';
    } else why = r?.error ?? '';
  } catch (e) {
    why = String(e?.error || e?.message || '');
  }
  if (el.isConnected) step(k, W.failed.title, `<p>${esc(why || 'It did not work.')}</p><p>${W.failed.kept(esc(body.name))}</p>`, `${btn('go', 'Try again', 1)}${btn('kriya', W.instead)}${btn('back', 'Back')}${ERR}`, { go: () => settingUp(k, body), kriya: inKriya(k, body), back: k.back });
}

const notThere = (k, body) => step(k, W.notThere.title, `${W.notThere.text}<p>${W.failed.kept(esc(body.name))}</p>`, `${btn('go', 'Try again', 1)}${btn('kriya', W.instead)}${btn('back', 'Back')}${ERR}`, {
  go: async () => {
    await findMac(k);
    if (k.data().mac.state === 'off') throw new Error('It is not connected yet.');
    await toMac(k, body);
  },
  kriya: inKriya(k, body), back: k.back,
});
/** An Intel Mac has no ready-made window: without Apple's tools there is no other way, also not without a part. */
const tools = (k, body, e, all = false) => step(k, W.tools.title(esc(body.name)), `<p>${esc(e.error)}</p>${W.tools.more}`, `${btn('get', W.tools.get, 1)}${btn('go', 'Try again')}${all ? btn('kriya', W.instead) : btn('without', W.tools.without)}${btn('back', 'Back')}${ERR}`, {
  get: () => void window.open(TOOLS, '_blank', 'noopener'), go: () => toMac(k, body), without: () => toMac(k, { ...body, lang: 'web', without: true }), kriya: inKriya(k, body), back: k.back,
});
const cannot = (k, body, e) => step(k, W.cannot(esc(body.name)), `<p>${esc(e.error)}</p>`, `${btn('kriya', W.instead, 1)}${btn('back', 'Back')}${ERR}`, { kriya: inKriya(k, body), back: k.back });

// ---------------------------------------------------------------- how far it is

/** Who does what. The Mac's part is one step: it says when it is done, not how far it is. */
export function building(a, server) {
  const mac = a.on.here ? 'This MacBook' : a.on.name;
  const row = (pic, who, what, s) => `<li data-s="${s}">${pic}<span><b>${esc(who)}</b>${what}</span><em>${{ done: 'Done', now: 'Working', next: 'Next' }[s]}</em></li>`;
  const there = a.state === 'checking';
  return `<ol class="na-who">${row(SERVER, `Kriya on ${server}`, 'Writes the app', there ? 'done' : 'now')}${row(LAPTOP, mac, 'Builds it, puts it in Applications and opens it', there ? 'now' : 'next')}</ol>`;
}
export const swiftAsks = '<p>Your Mac asks once if it may build this app. Press “Build it” there.</p>';
export const waiting = { title: (a) => W.off.title(a.name), html: W.off.text };
