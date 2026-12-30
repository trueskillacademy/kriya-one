import { disclosure } from '../../kit/kit.js';
import { api } from '../core.js';
import { csvTable, plural, byText } from '../lists.js';
import { listPage, summaryRow } from '../manage.js';
import { render, S } from '../state.js';
import { busy, h, msg, say } from '../ui.js';

// Settings → Vocabulary: the user's words for speech recognition (server/onework.ts). The assistant proposes one with
// vocab_suggest (an approval); here the user adds, changes or removes them. The voice reads them from GET /api/vocab.
// The card adds words and says how many there are; the list has a page of its own (VOC1).

const split = (v) => v.split(',').map((x) => x.trim()).filter(Boolean);
/**
 * Change the list: `next(terms)` → the new one. It starts from the list as the server has it now: Kriya may have added a
 * word since the page loaded (an approval), and the whole list is saved.
 */
async function change(next) {
  const r = await api('/api/one/vocab', { terms: next((await api('/api/one/vocab')).terms) }, 'PUT');
  S.vocab = r.terms;
}
/** The two fields, and what they say as a word. */
function fields() {
  const $t = h('input', { name: 'word', placeholder: 'Kriya', 'aria-label': 'Word', autocomplete: 'off', maxlength: '60' });
  const $s = h('input', { name: 'sounds', placeholder: 'Kria, Discria', 'aria-label': 'Sounds like (comma separated)', autocomplete: 'off' });
  const set = (t) => (($t.value = t?.term ?? ''), ($s.value = t?.sounds.join(', ') ?? ''));
  return { $t, set, word: () => ({ term: $t.value.trim(), sounds: split($s.value) }), el: h('div', { class: 'grid2' }, h('label', {}, 'Word', $t), h('label', {}, h('span', {}, 'Sounds like ', h('span', { class: 'muted' }, '(optional, commas)')), $s)) };
}

export function vocabCard() {
  const F = fields();
  const $m = msg();
  const $add = h('button', { type: 'submit' }, 'Save word');
  // The repaint first (the card is drawn again from S.vocab), then the result: it lands at the new button.
  const save = async () => {
    const w = F.word();
    try {
      await change((l) => [...l, w]); // a word that is there already keeps its "sounds like" and gets these
      render();
      say($m, `Saved “${w.term}”.`, 'ok');
    } catch (err) {
      say($m, err.message, 'err');
    }
  };
  return h(
    'form',
    { class: 'card', id: 'vocab', onsubmit: (e) => (e.preventDefault(), busy($add, save)) },
    h('h2', {}, 'Vocabulary'),
    h('p', { class: 'muted small' }, 'Words to recognise: names and words speech recognition should get right, and what it mishears them as. Every transcript is corrected with them, and Whisper models hear them as a prompt. The assistant can suggest some (a whole list is one approval); they are added only when you approve. Or import a list yourself below.'),
    summaryRow({ key: 'vocab', count: S.vocab.length ? plural(S.vocab.length, 'word') : 'No words yet.', label: S.vocab.length ? 'Manage words' : 'Open vocabulary' }),
    F.el,
    h('div', { class: 'row' }, $add),
    $m,
    importList((text) => {
      render();
      say(document.querySelector('#vocab .msg'), text, 'ok');
    }),
  );
}

/** Vocabulary (#settings/voice/vocab/all): every word, with search, edit, remove and import. */
export function vocabPage() {
  const F = fields();
  const $m = msg();
  let editing = ''; // the word the form changes; '': it adds one
  let shown = null; // the list as it is drawn now (JSON)
  const fresh = () => {
    const now = JSON.stringify(S.vocab);
    const changed = now !== shown;
    shown = now;
    return changed;
  };
  const drawn = () => {
    fresh();
    page.draw();
    render(); // the nav's "86 words"
  };
  const $title = h('h2', {});
  const $save = h('button', { type: 'submit' }, 'Save word');
  const $cancel = h('button', { type: 'button', name: 'word-cancel', onclick: () => (edit(null), back()) }, 'Cancel');
  let last = '';
  const edit = (t) => {
    last = editing;
    editing = t?.term ?? '';
    F.set(t);
    $title.textContent = t ? `Change “${t.term}”` : 'Add a word';
    $cancel.hidden = !t;
  };
  // The form is done: the keyboard goes on at the word it changed, or at the next word to add.
  const back = (term = last) => (page.querySelector(`li[data-key="${CSS.escape(term)}"] [name=word-edit]`) ?? F.$t).focus();
  const key = (x) => x.toLowerCase();
  const save = async () => {
    const w = F.word();
    const old = editing;
    try {
      // A changed word stays where it was in the list; one that is there already is joined with it (the server's rule).
      await change((l) => (old && l.some((x) => key(x.term) === key(old)) ? l.map((x) => (key(x.term) === key(old) ? w : x)) : [...l, w]));
      edit(null);
      drawn();
      say($m, `Saved “${w.term}”.`, 'ok');
      if (old) back(w.term);
      else F.$t.focus();
    } catch (err) {
      say($m, err.message, 'err');
    }
  };
  const remove = (term) => async () => {
    try {
      await change((l) => l.filter((x) => x.term !== term));
      if (editing === term) edit(null);
      drawn();
      say($m, `Removed “${term}”.`, 'ok');
    } catch (err) {
      say($m, err.message, 'err');
    }
  };
  const row = ({ term, sounds }) =>
    h('li', { 'data-key': term },
      h('span', { class: 'lp-main' }, h('b', {}, term), sounds.length ? h('span', { class: 'small' }, `sounds like ${sounds.join(', ')}`) : null),
      h('span', { class: 'row' },
        h('button', { type: 'button', name: 'word-edit', 'aria-label': `Edit ${term}`, onclick: () => {
          edit(S.vocab.find((x) => x.term === term));
          say($m, '');
          $title.scrollIntoView({ block: 'center' });
          F.$t.focus({ preventScroll: true });
        } }, 'Edit'),
        h('button', { type: 'button', class: 'danger', name: 'word-remove', 'aria-label': `Remove ${term}`, onclick: (e) => busy(e.currentTarget, remove(term)) }, 'Remove')));
  const page = listPage({
    key: 'vocab', one: 'word', many: 'words', back: 'Words to get right', $m, row,
    top: h('div', { class: 'vocab-top' },
      h('form', { onsubmit: (e) => (e.preventDefault(), busy($save, save)) }, $title, F.el, h('div', { class: 'row' }, $save, $cancel)),
      importList((text) => {
        drawn();
        say($m, text, 'ok');
      })),
    items: () => S.vocab.map((t, at) => ({ ...t, at })),
    text: (t) => [t.term, ...t.sounds],
    filters: [{ id: 'sounds', label: 'With “sounds like”', test: (t) => t.sounds.length }, { id: 'plain', label: 'Without', test: (t) => !t.sounds.length }],
    sorts: [{ id: 'name', label: 'A to Z', cmp: byText((t) => t.term) }, { id: 'new', label: 'Last added', cmp: (a, b) => b.at - a.at }],
    empty: { title: 'No words yet.', text: 'Add one above, or import a list. Kriya can also suggest some, and asks you first.' },
    refresh: fresh,
  });
  edit(null);
  fresh();
  return page;
}

// Import a list (R11): a pasted list or a file, a Markdown table "Word | Sounds like" or lines "word: a, b". The server
// parses it (POST /api/one/vocab/import, onework.importVocabList: the `kriya-one vocab import` CLI's too), first as
// a preview (what it will add, word by word, or the line that is wrong), then merges it into the list on Import.
// `done(text)`: imported, and what to say.
function importList(done) {
  const $text = h('textarea', { class: 'k-input k-mono', rows: '6', 'aria-label': 'The list to import', spellcheck: 'false', 'aria-describedby': 'vocab-import-note', placeholder: '| Word | Sounds like |\n|---|---|\n| Kriya | Kria, Discria |\n\nor one per line:\nKriya: Kria, Discria' });
  const $file = h('input', { type: 'file', accept: '.md,.txt,.csv,text/plain,text/markdown', 'aria-label': 'Or pick a file' });
  const $note = h('p', { class: 'muted small', 'aria-live': 'polite', id: 'vocab-import-note' });
  const $what = h('div', { class: 'vocab-preview', hidden: true, tabindex: '0', role: 'region', 'aria-label': 'What the import adds' });
  const $m = msg();
  const $go = h('button', { type: 'button', class: 'primary', disabled: true }, 'Import');
  let timer = 0;
  let seq = 0;
  const preview = async () => {
    const text = $text.value;
    const mine = ++seq;
    if (!text.trim()) return void ((($note.textContent = ''), ($what.hidden = true), ($go.disabled = true), ($go.textContent = 'Import')));
    try {
      const r = await api('/api/one/vocab/import', { text, preview: true });
      if (mine !== seq) return;
      const n = r.terms.length;
      const had = new Map(S.vocab.map((t) => [t.term.toLowerCase(), new Set(t.sounds.map((x) => x.toLowerCase()))]));
      const fresh = r.terms.filter((t) => !had.has(t.term.toLowerCase()));
      const more = r.terms.map((t) => ({ term: t.term, sounds: t.sounds.filter((x) => had.has(t.term.toLowerCase()) && !had.get(t.term.toLowerCase()).has(x.toLowerCase())) })).filter((t) => t.sounds.length);
      const same = n - fresh.length - more.length;
      $note.textContent = n ? `${plural(n, 'word')}: ${fresh.length} new, ${more.length} with new "sounds like", ${same} already there.` : 'No words in it yet.';
      const part = (title, l) => (l.length ? [h('p', { class: 'small' }, h('b', {}, title)), h('ul', { class: 'small' }, l.map((t) => h('li', {}, h('b', {}, t.term), t.sounds.length ? ` · sounds like ${t.sounds.join(', ')}` : '')))] : []);
      $what.replaceChildren(...part('New words', fresh), ...part('New “sounds like” for words you have', more));
      $what.hidden = !fresh.length && !more.length;
      $note.className = 'muted small';
      $text.removeAttribute('aria-invalid');
      $go.disabled = !n;
      $go.textContent = n ? `Import ${n} word${n === 1 ? '' : 's'}` : 'Import';
    } catch (err) {
      if (mine !== seq) return;
      $note.textContent = err.message;
      $note.className = 'small err';
      $what.hidden = true;
      $text.setAttribute('aria-invalid', 'true');
      $go.disabled = true;
    }
  };
  $text.addEventListener('input', () => (clearTimeout(timer), (timer = setTimeout(preview, 300))));
  $file.addEventListener('change', async () => {
    const f = $file.files?.[0];
    if (!f) return;
    if (f.size > 512 * 1024) return say($m, 'That file is too big for a word list (at most 512 KB).', 'err');
    const text = await f.text();
    $text.value = /\.csv$/i.test(f.name) ? csvTable(text) : text;
    $file.value = ''; // the same file can be picked again
    void preview();
  });
  $go.addEventListener('click', () => busy($go, async () => {
    try {
      const r = await api('/api/one/vocab/import', { text: $text.value });
      S.vocab = r.terms;
      $text.value = '';
      void preview();
      done(`Imported: ${r.added} new, ${r.updated} with new "sounds like" (${r.total} in what you imported).`);
    } catch (err) {
      say($m, err.message, 'err');
    }
  }));
  return disclosure({ summary: 'Import a list', hint: 'paste or a file', attrs: { class: 'vocab-import' } },
    h('p', { class: 'muted small' }, 'A Markdown table with the columns Word and Sounds like, or one word per line as "word: a, b"; a .csv file with the word first works too. Words already in your list keep theirs and get the new "sounds like".'),
    $text,
    h('div', { class: 'row' }, h('label', { class: 'small' }, 'Or a file ', $file), $go),
    $note,
    $what,
    $m,
  );
}
