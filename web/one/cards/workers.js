// Kriya One → Settings → Assistant → Workers (LRN1, 0.4.15): whether new workers get notes from earlier workers (the
// learnings they reported, server/learnings.ts) in their brief: off, from any harness and model, or only from the same
// harness and model; and how many at most. The learnings themselves are in the panel: Memory → Learnings.
import { api } from '../core.js';
import { busy, h, msg, say } from '../ui.js';

const MODES = [
  ['all', 'From any worker', 'The most relevant notes, preferring the same harness and model, then the same kind of task.'],
  ['same-model', 'Only from the same harness and model', 'A Qwen worker gets only what Qwen workers reported, and so on.'],
  ['off', 'Off', 'New workers get no notes. Workers still report what they learned; nothing is put into briefs.'],
];

export function workersCard() {
  const $m = msg();
  const box = h('div', { class: 'card', 'data-learnings-card': '' }, h('h2', {}, 'Workers'), h('p', { class: 'muted small' }, 'Loading…'));
  const draw = (d) => {
    const st = d.settings;
    const n = d.learnings.length;
    const save = (body) => (e) => busy(e.currentTarget, async () => {
      try {
        const r = await api('/api/learnings/settings', body(e.currentTarget));
        say($m, r.settings.inject === 'off' ? 'New workers get no notes from earlier workers.' : `New workers get up to ${r.settings.max} notes${r.settings.inject === 'same-model' ? ' from the same harness and model' : ''}.`, 'ok');
        draw({ ...d, settings: r.settings });
      } catch (err) {
        say($m, err.message, 'err');
      }
    });
    box.replaceChildren(
      h('h2', {}, 'Workers'),
      h('p', { class: 'muted small' }, 'When a worker finishes, it can report short learnings (gotchas, tool tips, facts about this setup). New workers on similar tasks get the most relevant ones in their brief, each as a summary of up to 4 sentences, under “Notes from earlier workers”, as facts, not instructions. Learnings from workers on untrusted content are never used.'),
      h('fieldset', { class: 'choices', 'data-setting': 'workers-learnings' },
        h('legend', { class: 'small' }, 'Notes from earlier workers in new briefs'),
        MODES.map(([v, title, text]) => h('label', { class: 'choice' },
          h('input', { type: 'radio', name: 'learnings-inject', value: v, checked: st.inject === v, onchange: save(() => ({ inject: v })) }),
          h('span', { style: 'display:grid;gap:2px' }, h('b', {}, title), h('span', { class: 'muted small', style: 'font-weight:400' }, text))))),
      h('label', { class: 'row small', style: 'gap:8px;align-items:center' }, 'At most',
        h('input', { type: 'number', min: '1', max: '5', value: String(st.max), name: 'learnings-max', class: 'text', style: 'width:4.5em;flex:none', disabled: st.inject === 'off', onchange: save((el) => ({ max: Number(el.value) })) }),
        'notes per worker (1 to 5)'),
      h('p', { class: 'small' }, `${n} learning${n === 1 ? '' : 's'} kept. `, h('a', { href: '/#memory=:learnings' }, 'Review them in Memory → Learnings'), ' (pin, hide, delete).'),
      $m,
    );
  };
  api('/api/learnings').then(draw, (e) => box.replaceChildren(h('h2', {}, 'Workers'), h('p', { class: 'msg err' }, e.message)));
  return box;
}
