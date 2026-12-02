// The clicker's volume buttons outside review mode (a Norwii N9S's volume up / down, mapped to volume-up / volume-down
// in clicker-map.js): each press moves the open music player's volume by 10%, straight through the player's canvas
// state (POST /api/canvas/<id>/state, which its app re-renders from and the assistant reads), with a small on-screen
// indicator. The player on screen if it is one, else the newest open one. No player open: nothing happens. Presses
// are applied one after another, each from the state the last one left, so quick presses all count.

import { icon } from './icons.js';

export const VOLUME_STEP = 0.1;
const SHOW_MS = 1600;

let el = null;
let hideT = null;

/** The indicator: "Music · 60 %" with a bar, bottom centre, for a moment. */
function show(v, title) {
  if (!el) {
    el = document.createElement('div');
    el.className = 'vol-ind';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    document.body.append(el);
  }
  const pct = Math.round(v * 100);
  const bar = document.createElement('span');
  bar.className = 'vi-bar';
  bar.style.setProperty('--v', `${pct}%`);
  const label = document.createElement('span');
  label.className = 'vi-title';
  label.textContent = title;
  const num = document.createElement('b');
  num.className = 'vi-pct';
  num.textContent = `${pct} %`;
  el.replaceChildren(icon(pct ? 'volume-2' : 'volume-x'), label, bar, num);
  el.hidden = false;
  clearTimeout(hideT);
  hideT = setTimeout(() => (el.hidden = true), SHOW_MS);
}

/** items(): the canvas items; focus(): the focused item's id; api(path, body): the panel's fetch. Returns step(d). */
export function createMusicVolume({ items, focus, api }) {
  let chain = Promise.resolve();
  const player = () => {
    const open = items().filter((i) => i.tool === 'music-player');
    return open.find((i) => i.id === focus()) ?? open.at(-1) ?? null;
  };
  /** One press: d = 1 (up) or -1 (down). False when no player is open (nothing happens). */
  return function step(d) {
    const p = player();
    if (!p) return false;
    chain = chain
      .then(async () => {
        const { state } = await api(`/api/canvas/${p.id}`);
        const was = Number.isFinite(state?.volume) ? state.volume : 0.8;
        const v = Math.min(1, Math.max(0, Math.round((was + d * VOLUME_STEP) * 10) / 10));
        show(v, p.title || 'Music');
        if (v !== was) await api(`/api/canvas/${p.id}/state`, { state: { volume: v } });
      })
      .catch(() => {});
    return true;
  };
}
