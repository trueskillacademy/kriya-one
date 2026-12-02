import { disclosure } from '../../kit/kit.js';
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
    h('p', { class: 'muted small' }, 'Words to recognise: names and words speech recognition should get right, and what it mishears them as. Every transcript is corrected with them, and Whisper models hear them as a prompt. The assistant can suggest some (a whole list is one approval); they are added only when you approve. Or import a list yourself below.'),
    S.vocab.length
      ? h('ul', { class: 'list' }, S.vocab.map((t) => h('li', { 'data-key': t.term }, h('span', {}, h('b', {}, t.term), t.sounds.length ? h('span', { class: 'muted small' }, ` · sounds like ${t.sounds.join(', ')}`) : null), h('span', { class: 'row' },
          h('button', { type: 'button', 'aria-label': `Edit ${t.term}`, onclick: () => (($t.value = t.term), ($s.value = t.sounds.join(', ')), $t.focus()) }, 'Edit'),
          h('button', { type: 'button', 'aria-label': `Remove ${t.term}`, onclick: (e) => busy(e.currentTarget, () => save(S.vocab.filter((x) => x !== t), `Removed “${t.term}”.`)) }, 'Remove')))))
      : h('p', { class: 'muted small' }, 'No words yet.'),
    h('div', { class: 'grid2' }, h('label', {}, 'Word', $t), h('label', {}, h('span', {}, 'Sounds like ', h('span', { class: 'muted' }, '(optional, commas)')), $s)),
    h('div', { class: 'row' }, $add),
    $m,
    importList(),
  );
}

// Import a list (R11): a pasted list or a file, a Markdown table "Word | Sounds like" or lines "word: a, b". The server
// parses it (POST /api/one/vocab/import, onework.importVocabList: the `kriya-one vocab import` CLI's too), first as
// a preview (how many words, or the line that is wrong), then merges it into the list on Import.
function importList() {
  const $text = h('textarea', { class: 'k-input k-mono', rows: '6', 'aria-label': 'The list to import', spellcheck: 'false', 'aria-describedby': 'vocab-import-note', placeholder: '| Word | Sounds like |\n|---|---|\n| Kriya | Kria, Discria |\n\nor one per line:\nKriya: Kria, Discria' });
  const $file = h('input', { type: 'file', accept: '.md,.txt,.csv,text/plain,text/markdown', 'aria-label': 'Or pick a file' });
  const $note = h('p', { class: 'muted small', 'aria-live': 'polite', id: 'vocab-import-note' });
  const $m = msg();
  const $go = h('button', { type: 'button', class: 'primary', disabled: true }, 'Import');
  let timer = 0;
  let seq = 0;
  const preview = async () => {
    const text = $text.value;
    const mine = ++seq;
    if (!text.trim()) return void ((($note.textContent = ''), ($go.disabled = true), ($go.textContent = 'Import')));
    try {
      const r = await api('/api/one/vocab/import', { text, preview: true });
      if (mine !== seq) return;
      const n = r.terms.length;
      const had = new Set(S.vocab.map((t) => t.term.toLowerCase()));
      const fresh = r.terms.filter((t) => !had.has(t.term.toLowerCase())).length;
      $note.textContent = n ? `${n} word${n === 1 ? '' : 's'}: ${fresh} new, ${n - fresh} already in your list (their "sounds like" are added). ${r.terms.slice(0, 6).map((t) => t.term).join(', ')}${n > 6 ? ', …' : ''}` : 'No words in it yet.';
      $note.className = 'muted small';
      $text.removeAttribute('aria-invalid');
      $go.disabled = !n;
      $go.textContent = n ? `Import ${n} word${n === 1 ? '' : 's'}` : 'Import';
    } catch (err) {
      if (mine !== seq) return;
      $note.textContent = err.message;
      $note.className = 'small err';
      $text.setAttribute('aria-invalid', 'true');
      $go.disabled = true;
    }
  };
  $text.addEventListener('input', () => (clearTimeout(timer), (timer = setTimeout(preview, 300))));
  $file.addEventListener('change', async () => {
    const f = $file.files?.[0];
    if (!f) return;
    if (f.size > 512 * 1024) return say($m, 'That file is too big for a word list (at most 512 KB).', 'err');
    $text.value = await f.text();
    void preview();
  });
  $go.addEventListener('click', () => busy($go, async () => {
    try {
      const r = await api('/api/one/vocab/import', { text: $text.value });
      S.vocab = r.terms;
      render();
      document.getElementById('vocab')?.scrollIntoView({ block: 'nearest' });
      say(document.querySelector('#vocab .msg'), `Imported: ${r.added} new, ${r.updated} with new "sounds like" (${r.total} in what you imported).`, 'ok');
    } catch (err) {
      say($m, err.message, 'err');
    }
  }));
  return disclosure({ summary: 'Import a list', hint: 'paste or a file', attrs: { class: 'vocab-import' } },
    h('p', { class: 'muted small' }, 'A Markdown table with the columns Word and Sounds like, or one word per line as "word: a, b". Words already in your list keep theirs and get the new "sounds like".'),
    $text,
    h('div', { class: 'row' }, h('label', { class: 'small' }, 'Or a file ', $file), $go),
    $note,
    $m,
  );
}
