// The steps of one turn as one line that opens ("2 steps · Record the release hold"): the chat of Classic and of the OS view.
import { h } from '/ui/app/dom.js';
import { keyed } from '/ui/kit/live.js';

export const stepsLine = (steps) => `${steps.length} step${steps.length === 1 ? '' : 's'} · ${steps.at(-1)?.text ?? ''}`;

/** el: a node with details > summary + ol. Patched, so an open list stays open while steps arrive. */
export function patchActivity(el, m) {
  const steps = m.meta?.steps ?? [];
  const summary = el.querySelector('summary');
  if (summary.textContent !== stepsLine(steps)) summary.textContent = stepsLine(steps);
  keyed(el.querySelector('ol'), steps, {
    key: (_, i) => i,
    create: (s) => h('li', { class: s.ok === false ? 'fail' : '' }, s.text),
    update: (li, s) => {
      if (li.textContent !== s.text) li.textContent = s.text;
      li.className = s.ok === false ? 'fail' : '';
    },
  });
}
