// The pill of the updates that wait: how many, Play and Dismiss. Classic's chat bar and the OS view draw the same one.
import { h } from '/ui/app/dom.js';
import { icon } from '/ui/icons.js';
import { keyed, sync } from '/ui/kit/live.js';
import { updatesText } from '/ui/speakrule.js';

const does = new WeakMap(); // the pill → what its first button does now

/**
 * o: { play(), dismiss(), stop(): only where Play can be stopped again, running: they are being read, brief: only the number,
 *   hint: said before the rest of the title }. Hidden when there are none.
 */
export function drawPill(el, updates, { play, dismiss, stop, running = false, brief = false, hint = '' }) {
  const n = updates.length;
  el.hidden = !n;
  if (!n) return;
  const last = updates.at(-1);
  const count = n === 1 ? '1 update' : `${n} updates`;
  el.title = [hint, ...updates.map((u) => `${u.source}: ${u.text}`)].filter(Boolean).join('\n');
  const main = running
    ? { title: 'Stop', 'aria-label': `Stop reading. ${count}`, icon: 'circle-stop', words: brief ? `${n}` : `Stop · ${count}`, run: stop }
    : { title: `${last.source}. Play: ${updatesText(updates)}`, 'aria-label': brief ? `Play ${count}` : null, icon: 'play', words: brief ? `${n}` : count, run: play };
  does.set(el, main.run);
  // Patched, not rebuilt (web/kit/live.js): the two buttons stay the same nodes while the count changes, so a focus
  // or a press on one of them isn't lost to an update arriving.
  keyed(el, [
    { key: 'play', make: () => h('button', { class: 'ghost small play', title: main.title, 'aria-label': main['aria-label'], onclick: () => does.get(el)() }, icon(main.icon), h('span', { class: 'n' }, main.words)) },
    ...(brief ? [] : [{ key: 'dismiss', make: () => h('button', { class: 'ghost small icon-btn', title: 'Dismiss', 'aria-label': 'Dismiss the updates', onclick: () => dismiss() }, icon('x')) }]),
  ], { key: (p) => p.key, create: (p) => p.make(), update: (b, p) => sync(b, p.make()) });
}
