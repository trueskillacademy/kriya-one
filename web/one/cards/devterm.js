// Kriya One settings → Code & files → Developer terminal (0.4.17 DEVTERM, server/devterm.ts): the switch for ⋯ →
// Terminal (on by default; yours only, never the assistant's) and "Show the warning again". GET/POST /api/devterm.
import { api } from '../core.js';
import { busy, h, msg, say } from '../ui.js';

export function devTermCard() {
  const $m = msg();
  const title = 'Developer terminal';
  const box = h('div', { class: 'card', id: 'devterm' }, h('h2', {}, title), h('p', { class: 'muted small' }, 'Loading…'));
  const draw = (d) => {
    box.replaceChildren(
      h('h2', {}, title),
      h('p', { class: 'muted small' }, '⋯ → Terminal opens a shell in this Kriya One for you: install tools, sign in to command-line tools (gh, gcloud, aws), edit files. It is not limited by the command jail. ⋯ → Agent console only shows what the assistant is doing.'),
      h('label', { class: 'choice' },
        h('input', {
          type: 'checkbox',
          name: 'devterm-enabled',
          checked: d.enabled,
          onchange: (e) => {
            const input = e.target;
            return busy(input, async () => {
              try {
                draw(await api('/api/devterm', { enabled: input.checked }));
                say($m, input.checked ? 'On: ⋯ → Terminal is in your menu.' : 'Off: no Terminal in the ⋯ menu, and any open one is closed.', 'ok');
              } catch (err) {
                input.checked = !input.checked;
                say($m, err.message, 'err');
              }
            });
          },
        }),
        h('span', { style: 'display:grid;gap:2px' }, h('b', {}, 'Show ⋯ → Terminal'), h('span', { class: 'muted small', style: 'font-weight:400' }, 'On by default. Only you can open it, from your own browser: never the assistant, its workers, a canvas page or a shared link.'))),
      // (this h() prints a null child as text: a list, empty when there is nothing to say)
      ...(d.acknowledged ? [h('p', { class: 'muted small' }, 'You have seen the warning. ', h('button', { type: 'button', class: 'link', onclick: (e) => busy(e.target, async () => (draw(await api('/api/devterm', { acknowledged: false })), say($m, 'The warning shows the next time you open it.', 'ok'))) }, 'Show it again'))] : []),
      h('p', { class: 'muted small' }, `Ubuntu packages: apt install <name> there (kept after updates). It closes after ${d.idleMinutes} minutes without use. ${d.docker ? 'A Docker socket is connected to this Kriya One: docker commands there control your computer’s Docker.' : 'No Docker here (no Docker socket is connected to this Kriya One).'}`),
      $m,
    );
  };
  api('/api/devterm').then(draw, (e) => box.replaceChildren(h('h2', {}, title), h('p', { class: 'msg err' }, e.message)));
  return box;
}
