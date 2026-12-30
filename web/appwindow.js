// The window of its own of an app made with Add New App (server/appdesk.ts, /window/<slug>/). The app is in a frame that is
// cut off from this page; this page gives it what Kriya's own window would: its token, word of changed data, and a page
// that is loaded again where it asks for it. It has no panel token and can decide nothing.
import { appWindow } from './appinstall.js';
import { mark } from './universe/newapp/desktop.js';

const { slug, token } = document.body.dataset;
const at = `/window/${slug}/`;
const frame = document.querySelector('iframe');

if (appWindow()) mark(at); // it is there: Kriya does not offer it again in this browser

if (frame) {
  const tell = (m) => frame.contentWindow?.postMessage(m, '*');
  const src = frame.getAttribute('src');
  let keep = null;
  frame.addEventListener('load', () => {
    tell({ upa: 'canvas-token', token });
    if (keep) tell({ upa: 'keep', keep }), (keep = null);
    if (document.hasFocus()) frame.focus();
  });
  addEventListener('message', (e) => {
    if (e.source !== frame.contentWindow || e.data?.upa !== 'reload') return;
    keep = e.data.keep ?? null;
    frame.src = src;
  });

  // Changes, as the app's page hears them in Kriya. The token runs out while the computer sleeps: then it is renewed.
  let es = null;
  let wait = 1000;
  let timer = 0;
  const again = () => (clearTimeout(timer), (timer = setTimeout(renew, wait)), (wait = Math.min(wait * 2, 30_000)));
  function listen() {
    es?.close();
    es = new EventSource(`/_c/${token}/_upa/events`);
    es.onopen = () => (wait = 1000);
    es.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.type === 'app.data') tell({ upa: 'data', page: m.page ?? null, why: 'changed' });
    };
    es.onerror = () => es.readyState === EventSource.CLOSED && again();
  }
  async function renew() {
    const r = await fetch(`${at}renew`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) }).catch(() => null);
    if (!r) return again();
    if (r.redirected || !r.ok) return location.reload(); // signed out, or the app is gone: the page says which
    listen();
    tell({ upa: 'data', page: null, why: 'again' });
  }
  listen();
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && (clearTimeout(timer), void renew()));
}

// Opened from "Put it on this computer's desktop": where the browser offers to install this page, its button is here.
if (new URLSearchParams(location.search).has('put')) {
  addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    if (document.querySelector('.put')) return;
    const bar = document.createElement('div');
    bar.className = 'put';
    const b = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Put it on this device' });
    b.onclick = async () => {
      b.disabled = true;
      await e.prompt();
      if ((await e.userChoice).outcome === 'accepted') mark(at);
      bar.remove();
    };
    bar.append(Object.assign(document.createElement('p'), { textContent: `${document.body.dataset.name} can have an icon and a window of its own.` }), b);
    document.body.prepend(bar);
  });
  addEventListener('appinstalled', () => mark(at));
}
