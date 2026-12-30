// Kriya One → Settings → Work → Skills (server/oneskills.ts): how Kriya does recurring jobs, one folder per skill
// (skills/<name>/SKILL.md). The card: "Let Kriya write new skills as it learns", how many there are, and the button to
// their page (SET1), which has each with its source, when it last changed, an on/off switch, Open (the panel's memory
// browser at that file) and Delete.
import { confirm } from '../../kit/kit.js';
import { api } from '../core.js';
import { patch } from '../../kit/live.js';
import { byDate, byText, plural } from '../lists.js';
import { listPage, summaryRow } from '../manage.js';
import { S } from '../state.js';
import { busy, h, live, msg, say } from '../ui.js';

const SOURCE = { learned: 'learned', user: 'yours', bundled: 'built in', 'workflow-migrated': 'from a workflow' };
const clamp = 'display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere';
/** What the card and the hints count, kept in the page's state as the server says it (server/oneskills.ts view). */
const counted = (d) => {
  S.skills = { count: d.skills.length, enabled: d.skills.filter((s) => s.enabled).length, broken: d.skills.filter((s) => !s.ok).length, autolearn: d.autolearn };
  return d;
};
// One action from a control (a row's switch or button, the "as it learns" switch): what changed in place (`done`), then
// the result at that control. A switch that failed goes back to what the server has.
const act = ($m, shown) => async (ctl, fn, text) => {
  const focused = document.activeElement === ctl;
  await busy(ctl, async () => {
    try {
      shown(counted(await fn()));
      say($m, text, 'ok');
    } catch (err) {
      if (ctl.type === 'checkbox') ctl.checked = !ctl.checked;
      say($m, err.message, 'err');
    }
  });
  // A control is disabled while its action runs, which drops the focus: back on it (a switch is used with the keyboard).
  if (focused && ctl.isConnected && (!document.activeElement || document.activeElement === document.body)) ctl.focus({ preventScroll: true });
};

export function skillsCard() {
  const $m = msg();
  const $auto = h('input', { type: 'checkbox', name: 'skills-autolearn', checked: S.skills?.autolearn });
  const $sum = h('div', {});
  const draw = () => {
    const s = S.skills ?? { count: 0, enabled: 0 };
    if ($auto.getAttribute('aria-busy') !== 'true') $auto.checked = s.autolearn;
    patch($sum, [s.count
      ? summaryRow({ key: 'skills', count: plural(s.count, 'skill'), facts: [{ text: `${s.enabled} on` }, s.broken ? { text: `${s.broken} need${s.broken === 1 ? 's' : ''} fixing`, f: 'broken' } : null], label: 'View all skills' })
      : summaryRow({ key: 'skills', count: 'No skills yet.', facts: [{ text: 'Ask Kriya to remember how it did a job.' }], label: 'Open skills' })]);
  };
  const run = act($m, draw);
  $auto.addEventListener('change', () => run($auto, () => api('/api/one/skills/autolearn', { on: $auto.checked }), $auto.checked ? 'On: Kriya writes new skills as it learns.' : 'Off: Kriya writes a skill only when you ask.'));
  // The state's numbers at once, then the ones of this moment: Kriya may have learned one since the page loaded.
  const refresh = () => api('/api/one/skills').then((d) => (counted(d), draw()), () => {});
  draw();
  void refresh();
  return live(h('div', { class: 'card', id: 'skills' },
    h('h2', {}, 'Skills'),
    h('p', { class: 'muted small' }, 'How Kriya does a recurring job (a video, a weekly report), one folder per skill with its steps and small scripts. Kriya follows a matching skill before a task.'),
    h('label', { class: 'switch' }, $auto, h('span', {}, 'Let Kriya write new skills as it learns')),
    h('p', { class: 'muted small' }, 'When it’s on, Kriya writes or improves a skill after a job that could come back, or when you say “remember how to do this”. Off: it uses the skills it has and writes new ones only when you ask.'),
    $sum,
    $m,
  ), refresh);
}

/** All skills (#settings/work/skills/all). */
export function skillsPage() {
  const $m = msg();
  let data = null;
  let shown = ''; // the list as it is drawn now (JSON): the same data again draws nothing
  const take = (d) => {
    data = d;
    shown = JSON.stringify(d);
  };
  const run = act($m, (d) => (take(d), page.draw()));
  const when = (iso) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  };
  const row = (s) =>
    h('li', { 'data-skill': s.name },
      h('span', { style: 'flex:1 1 260px;min-width:0;display:grid;gap:2px' },
        h('span', {}, h('b', {}, s.name), ' ', h('span', { class: 'pill' }, SOURCE[s.source] ?? s.source), s.enabled ? null : [' ', h('span', { class: 'pill' }, 'off')]),
        h('span', { class: 'muted small', style: clamp, title: s.description }, s.description || '(no description)'),
        h('span', { class: 'muted small' }, `Updated ${when(s.updated)}`),
        s.ok ? null : h('span', { class: 'msg err small' }, `Needs fixing: ${s.errors.join('; ')}`)),
      h('span', { class: 'row', style: 'flex-wrap:wrap' },
        h('label', { class: 'switch', title: s.enabled ? 'On: Kriya uses it' : 'Off: Kriya leaves it out' },
          h('input', { type: 'checkbox', name: `skill-${s.name}`, 'aria-label': `Use the skill ${s.name}`, checked: s.enabled, onchange: (e) => run(e.target, () => api(`/api/one/skills/${encodeURIComponent(s.name)}/${e.target.checked ? 'enable' : 'disable'}`, {}), e.target.checked ? `${s.name} is on: Kriya uses it.` : `${s.name} is off: Kriya leaves it out.`) }),
          h('span', {}, s.enabled ? 'On' : 'Off')),
        h('button', { type: 'button', name: 'skill-open', 'aria-label': `Open ${s.name}`, onclick: () => (location.href = `/#memory=${encodeURIComponent(s.path)}`) }, 'Open'),
        h('button', { type: 'button', class: 'danger', name: 'skill-delete', 'aria-label': `Delete ${s.name}`, onclick: async (e) => {
          const btn = e.currentTarget; // (gone from the event once the question is answered)
          if (await confirm({ title: `Delete the skill “${s.name}”?`, message: 'Its folder is deleted too. This can’t be undone.', ok: 'Delete', danger: true })) run(btn, () => api(`/api/one/skills/${encodeURIComponent(s.name)}`, undefined, 'DELETE'), `Deleted the skill “${s.name}”.`);
        } }, 'Delete')));
  const page = listPage({
    key: 'skills', one: 'skill', many: 'skills', back: 'Skill settings', $m, row,
    items: () => data?.skills ?? null,
    text: (s) => [s.name, s.description, SOURCE[s.source] ?? s.source, ...(s.errors ?? [])],
    filters: [
      { id: 'on', label: 'On', test: (s) => s.enabled },
      { id: 'off', label: 'Off', test: (s) => !s.enabled },
      { id: 'broken', label: 'Needs fixing', test: (s) => !s.ok },
      { id: 'learned', label: 'Learned', test: (s) => s.source === 'learned' },
      { id: 'yours', label: 'Yours', test: (s) => s.source === 'user' },
      { id: 'built-in', label: 'Built in', test: (s) => s.source === 'bundled' },
    ],
    sorts: [{ id: 'name', label: 'Name', cmp: byText((s) => s.name) }, { id: 'new', label: 'Last updated', cmp: byDate((s) => s.updated) }],
    empty: { title: 'No skills yet.', text: 'Ask Kriya to remember how it did a job (“remember how to make the weekly report”).' },
    refresh: async () => {
      const d = await api('/api/one/skills');
      if (JSON.stringify(d) === shown) return false;
      take(counted(d));
      return true;
    },
  });
  return page;
}
