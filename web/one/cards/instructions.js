// SET2 Your assistant › How it should work: the assistant's standing instructions in plain words. One source of
// truth (Q2): the assistant's own INSTRUCTIONS.md (server/one.ts GET / POST /api/one/instructions), which it reads at
// the start of every conversation (server/master.ts instructionsSection).
import { api } from '../core.js';
import { busy, h, live, msg, say } from '../ui.js';

const EXAMPLE = 'e.g. Reply in a friendly tone. Never send an email without asking me. Our opening hours are 9 to 6.';

export function instructionsCard() {
  const $m = msg();
  const $text = h('textarea', { name: 'instructions', rows: '10', 'aria-label': 'How should your assistant work?', placeholder: EXAMPLE, disabled: true, class: 'instructions-text' });
  const $save = h('button', { type: 'submit', class: 'primary', disabled: true }, 'Save');
  const $where = h('p', { class: 'muted small', 'data-adv': '' }, 'Kept in the assistant’s INSTRUCTIONS.md (in its own folder); it reads them at the start of every conversation.');
  let saved = '';
  const load = async () => {
    try {
      const r = await api('/api/one/instructions');
      // A redraw keeps what is being typed.
      if ($text.value === saved || $text.disabled) $text.value = r.text;
      saved = r.text;
      $text.disabled = false;
      $save.disabled = false;
    } catch (err) {
      say($m, `Couldn’t read the instructions: ${err.message}`, 'err');
    }
  };
  const $card = h('form', {
    class: 'card instructions-card',
    novalidate: true,
    onsubmit: (e) => {
      e.preventDefault();
      busy($save, async () => {
        try {
          const r = await api('/api/one/instructions', { text: $text.value });
          saved = r.text;
          $text.value = r.text;
          say($m, 'Saved. Your assistant follows them from its next message.', 'ok');
        } catch (err) {
          say($m, err.message, 'err');
        }
      });
    },
  },
  h('h2', {}, 'How it should work'),
  h('p', { class: 'muted small' }, 'How should your assistant work? Write it as you would tell a new team member: the tone, what it may do on its own, and what it should always ask you first.'),
  $text,
  $where,
  h('div', { class: 'row' }, $save),
  $m);
  void load();
  return live($card, load);
}
