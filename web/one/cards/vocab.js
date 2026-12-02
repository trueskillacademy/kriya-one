import { api } from '../core.js';
import { render, S } from '../state.js';
import { busy, h, msg, say } from '../ui.js';

// Settings → Vocabulary: the user's words for speech recognition (server/onework.ts). The assistant proposes one with
// vocab_suggest (an approval); here the user adds, changes or removes them. The voice reads them from GET /api/vocab.
export function vocabCard() {
  const $t = h('input', { placeholder: 'Kriya', 'aria-label': 'Word', autocomplete: 'off', maxlength: '60' });
  const $s = h('input', { placeholder: 'Kria, Discria', 'aria-label': 'Sounds like (comma separated)', autocomplete: 'off' });
  const $m = msg();
  const $add = h('button', { type: 'submit' }, 'Save word');
  // text: what to say once the list is saved (after the repaint: the card is drawn again from S.vocab).
  const save = async (terms, text) => {
    try {
      const r = await api('/api/one/vocab', { terms }, 'PUT');
      S.vocab = r.terms;
      render();
      document.getElementById('vocab')?.scrollIntoView({ block: 'nearest' });
      say($m, text, 'ok');
    } catch (err) {
      say($m, err.message, 'err');
    }
  };
  const split = (v) => v.split(',').map((x) => x.trim()).filter(Boolean);
  return h(
    'form',
    { class: 'card', id: 'vocab', onsubmit: (e) => (e.preventDefault(), busy($add, () => save([...S.vocab.filter((x) => x.term.toLowerCase() !== $t.value.trim().toLowerCase()), { term: $t.value.trim(), sounds: split($s.value) }], `Saved “${$t.value.trim()}”.`))) },
    h('h2', {}, 'Vocabulary'),
    h('p', { class: 'muted small' }, 'Words to recognise: names and words speech recognition should get right, and what it mishears them as. Every transcript is corrected with them, and Whisper models hear them as a prompt. The assistant can suggest one; it is added only when you approve.'),
    S.vocab.length
      ? h('ul', { class: 'list' }, S.vocab.map((t) => h('li', { 'data-key': t.term }, h('span', {}, h('b', {}, t.term), t.sounds.length ? h('span', { class: 'muted small' }, ` · sounds like ${t.sounds.join(', ')}`) : null), h('span', { class: 'row' },
          h('button', { type: 'button', 'aria-label': `Edit ${t.term}`, onclick: () => (($t.value = t.term), ($s.value = t.sounds.join(', ')), $t.focus()) }, 'Edit'),
          h('button', { type: 'button', 'aria-label': `Remove ${t.term}`, onclick: (e) => busy(e.currentTarget, () => save(S.vocab.filter((x) => x !== t), `Removed “${t.term}”.`)) }, 'Remove')))))
      : h('p', { class: 'muted small' }, 'No words yet.'),
    h('div', { class: 'grid2' }, h('label', {}, 'Word', $t), h('label', {}, h('span', {}, 'Sounds like ', h('span', { class: 'muted' }, '(optional, commas)')), $s)),
    h('div', { class: 'row' }, $add),
    $m,
  );
}
