// The weekly limit, pro-rated, in the title bar (item 97): a chip with a small bar (the % used, green under pace, amber
// over) and a tick in its own colour at the % that should be used by now, then that % ("66%"; phones: the bar only).
// The tooltip has the numbers; a tap opens a sheet with them (Esc, a tap outside or on the chip again closes it).
// Maths and words: usagepace.js. Styles: usagepace.css.

import { paceLines, paceView } from '/ui/usagepace.js';

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  e.append(...kids);
  return e;
}

let sheet = null;
function closeSheet() {
  sheet?.remove();
  sheet = null;
  removeEventListener('keydown', onKey, true);
  removeEventListener('pointerdown', onOutside, true);
}
const onKey = (e) => e.key === 'Escape' && (e.stopPropagation(), closeSheet());
const onOutside = (e) => sheet && !sheet.contains(e.target) && !e.target.closest?.('.chip.pace') && closeSheet();

function openSheet(chip, v) {
  if (sheet) return closeSheet();
  const rows = paceLines(v).map(([k, val]) => el('tr', {}, el('th', { scope: 'row' }, k), el('td', {}, val)));
  sheet = el('div', { class: `pace-sheet ${v.state}`, role: 'dialog', 'aria-label': 'Weekly limit, pro-rated' },
    el('div', { class: 'pace-head' }, el('span', { class: 'pace-dot' }), v.state === 'under' ? 'Under pace: capacity to spare' : 'Over pace: slow down to last the week'),
    el('table', {}, el('tbody', {}, ...rows)),
    v.pace.stale ? el('div', { class: 'pace-note' }, 'A new week has started: the % used updates on the next turn.') : '');
  document.body.append(sheet);
  const r = chip.getBoundingClientRect();
  const w = Math.min(320, innerWidth - 16);
  sheet.style.width = `${w}px`;
  sheet.style.left = `${Math.max(8, Math.min(r.left + r.width / 2 - w / 2, innerWidth - w - 8))}px`;
  sheet.style.top = `${r.bottom + 8}px`;
  addEventListener('keydown', onKey, true);
  addEventListener('pointerdown', onOutside, true);
}

/** The chip for the bar, or null when the weekly window or its reset time is missing. */
export function paceChip(sevenDay, now = Date.now()) {
  const v = paceView(sevenDay, now);
  if (!v) return null;
  const p = v.pace;
  const pro = Math.round(p.proRata * 10) / 10;
  const bar = el('span', { class: 'pace-bar', style: `--used: ${Math.round(p.used)}%; --pro: ${pro}%;` }, el('i', { class: 'pace-tick' }));
  const chip = el('button', { type: 'button', class: `chip pace ${v.state}`, title: v.title, 'aria-label': v.title, 'aria-haspopup': 'dialog' },
    bar, el('b', { class: 'pace-pro' }, `${Math.round(p.proRata)}%`));
  chip.onclick = (e) => openSheet(e.currentTarget, v); // a property: the top bar hands it to the chip it keeps
  return chip;
}
