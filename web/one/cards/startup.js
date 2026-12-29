// MEMCAP1: Your assistant › What it reads at the start: the start-up context per part (server/startupsize.ts, GET
// /api/one/startup), and the memory index's limit. What was counted and what is an estimate never look the same.
import { api } from '../core.js';
import { busy, h, live, msg, say } from '../ui.js';

const n0 = (n) => Math.round(n).toLocaleString();
const HOW = { estimated: 'estimate', rest: 'the rest of the count', last: 'estimate: what it was the last time', usual: 'estimate: the usual value', unknown: 'Kriya can’t count this engine’s own part' };
/** After the number: what kind of number it is. */
const total = (d) => {
  if (d.measured) return ' counted by the model at the first answer of this conversation.';
  if (d.parts.some((p) => p.tokens === null)) return ' of Kriya’s own texts. The engine adds its own part, which Kriya can’t count.';
  return ', an estimate. It becomes exact after the first answer.';
};

export function startupCard() {
  const $m = msg();
  const $body = h('div', { 'data-startup': 'parts' }, h('p', { class: 'muted small' }, 'Loading…'));
  const $limit = h('input', { type: 'number', name: 'index-tokens', min: '1000', max: '20000', step: '500', required: true, disabled: true, style: 'max-width:9rem', 'aria-describedby': 'startup-index' });
  const $index = h('p', { class: 'small', id: 'startup-index', 'data-startup': 'index' });
  const $save = h('button', { type: 'submit', disabled: true }, 'Save');
  let saved = '';
  const draw = (d) => {
    $body.replaceChildren(
      h('p', { 'data-startup': 'total' }, h('b', {}, d.measured ? `${n0(d.measured.tokens)} tokens` : `About ${n0(d.about < 1000 ? d.about : Math.round(d.about / 100) * 100)} tokens`), total(d)),
      h('table', { class: 'gx-savings', 'aria-label': 'What the assistant reads at the start, by part' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Part'), h('th', { class: 'num' }, 'Tokens, about'))),
        h('tbody', {}, d.parts.map((p) => h('tr', { 'data-key': p.id }, h('td', {}, p.title, h('div', { class: 'muted small' }, HOW[p.how])), h('td', { class: 'num' }, p.tokens === null ? '–' : n0(p.tokens)))))),
    );
    const i = d.index;
    $index.textContent = `Now about ${n0(i.tokens)} tokens${i.level === 'over' ? ': over the limit. Ask your assistant to tidy it; old lines move to the archive, which it still searches.' : i.level === 'near' ? ': close to the limit.' : '.'}`;
    // A redraw keeps what is being typed.
    if ($limit.value === saved || $limit.disabled) $limit.value = String(i.limit);
    saved = String(i.limit);
    $limit.disabled = $save.disabled = false;
  };
  const load = async () => {
    try {
      draw(await api('/api/one/startup'));
    } catch (err) {
      say($m, `Couldn’t read the sizes: ${err.message}`, 'err');
    }
  };
  const $card = h('form', {
    class: 'card startup-card',
    novalidate: true,
    onsubmit: (e) => {
      e.preventDefault();
      busy($save, async () => {
        try {
          const d = await api('/api/one/startup', { indexTokens: $limit.value });
          saved = $limit.value;
          draw(d);
          say($m, 'Saved.', 'ok');
        } catch (err) {
          say($m, err.message, 'err');
        }
      });
    },
  },
  h('h2', {}, 'What it reads at the start'),
  h('p', { class: 'muted small' }, 'Your assistant reads this before every new conversation. Less here leaves more room for your work.'),
  $body,
  h('h3', {}, 'Memory index'),
  $index,
  h('div', { class: 'row' }, h('label', {}, 'Limit, in tokens', $limit), $save),
  h('p', { class: 'muted small' }, 'Near the limit your assistant is told which lines to shorten or move. Nothing is cut by itself.'),
  $m);
  void load();
  return live($card, load);
}
