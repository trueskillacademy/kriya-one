// The app of an installed tool in the OS view (Hum Remix, Home Audio, Web Browser, Music and every tool with an app):
// the panel `tool`, its tab the tool's slug. The page is the tool's own (/tools/<slug>/app/), loaded through Kriya's own
// frame, canvas origin and sandbox (web/canvasframe.js, web/app/framed.js), as on the canvas. When that tool is open
// on Kriya's canvas too, it is the same item (?item=), so both share its state, as two tabs of Kriya do.
import { api } from '../../app/api.js';
import { FRAME_ALLOW } from '../../app/framed.js';
import { greet, loadFrame, onCanvasOrigin, setCanvasConfig } from '../../canvasframe.js';
import { watch } from './live.js';
import { make, styles } from './ui.js';

export function mount(el, desk, opts = {}) {
  styles();
  const root = make('div', { className: 'osp osp-tool' });
  el.replaceChildren(root);
  let slug = null;
  let title = 'App';
  let frame = null;
  let live = null;
  let tools = null;
  const setTitle = (t) => {
    title = t;
    desk.title?.(t);
    el.dispatchEvent(new CustomEvent('os-title', { detail: t, bubbles: true }));
  };
  const none = (t) => root.replaceChildren(make('p', { className: 'pv-none tool-none', textContent: t }));

  async function open(s) {
    if (typeof s !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(s)) return none('There is no such app.');
    if (s === slug && frame) return;
    tools ??= (await api('/api/tools')).tools;
    const t = tools.find((x) => x.slug === s);
    if (!t || !t.hasApp || t.error) return none(t?.error ? `${t.name} has a problem: it can’t open now.` : 'This app is not installed.');
    slug = s;
    setTitle(t.name);
    const item = live?.state.canvas.items.find((i) => i.kind === 'tool' && i.tool === s);
    // os=1: Kriya's own tools leave their name out, the window has it. A tool the person made is loaded as it is.
    const q = new URLSearchParams({ ...(item ? { item: item.id } : {}), ...(t.source === 'builtin' ? { os: '1' } : {}) }).toString();
    const url = `/tools/${encodeURIComponent(s)}/app/${q && `?${q}`}`;
    frame = make('iframe', { className: 'tool-frame', title: t.name, allow: FRAME_ALLOW });
    loadFrame(frame, url);
    frame.addEventListener('load', () => greet(frame));
    frame.dataset.url = url;
    root.replaceChildren(frame);
  }

  const ready = (async () => {
    await Promise.race([setCanvasConfig(), new Promise((r) => setTimeout(r, 1500))]); // where canvas pages live
    live = await watch(() => {}).catch(() => null);
    await open(opts.tab);
  })().catch((e) => none(e?.message || 'The app did not open.'));
  // The canvas origin came after the first load: load the page there.
  onCanvasOrigin(() => {
    if (!frame || frame.src.includes('/_c/')) return;
    const s = slug;
    slug = null;
    void open(s);
  });

  return {
    ready,
    shown(on) {
      root.hidden = !on;
    },
    go({ tab } = {}) {
      if (tab) void open(tab);
    },
    title: () => title,
    focus: () => frame?.focus(),
    close() {
      live?.stop();
      frame?.remove();
    },
  };
}
