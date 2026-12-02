// Kriya One → Settings → Work → Skills (server/oneskills.ts): how Kriya does recurring jobs, one folder per skill
// (skills/<name>/SKILL.md). Each with its source, when it last changed, an on/off switch, Open (the panel's memory
// browser at that file) and Delete; and "Let Kriya write new skills as it learns".
import { confirm } from '../../kit/kit.js';
import { api } from '../core.js';
import { patch } from '../../kit/live.js';
import { busy, h, live, msg, say } from '../ui.js';

const SOURCE = { learned: 'learned', user: 'yours', bundled: 'built in', 'workflow-migrated': 'from a workflow' };
const clamp = 'display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere';

export function skillsCard() {
  const $m = msg();
  const $list = h('div', {}, h('p', { class: 'muted small' }, 'Loading…'));
  const $auto = h('input', { type: 'checkbox', name: 'skills-autolearn', disabled: true });
  const $autoText = h('span', {}, 'Let Kriya write new skills as it learns');
  let data = null;
  let shown = ''; // the list as it is drawn now (JSON): the same data again draws nothing

  // One action from a control (a row's switch or button, the "as it learns" switch): the list again in place, then
  // the result at that control. A switch that failed goes back to what the server has.
  const act = async (ctl, fn, done) => {
    const focused = document.activeElement === ctl;
    await busy(ctl, async () => {
      try {
        data = await fn();
        draw();
        say($m, done, 'ok');
      } catch (err) {
        if (ctl.type === 'checkbox') ctl.checked = !ctl.checked;
        say($m, err.message, 'err');
      }
    });
    // A control is disabled while its action runs, which drops the focus: back on it (a switch is used with the keyboard).
    if (focused && ctl.isConnected && (!document.activeElement || document.activeElement === document.body)) ctl.focus({ preventScroll: true });
  };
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
          h('input', { type: 'checkbox', name: `skill-${s.name}`, 'aria-label': `Use the skill ${s.name}`, checked: s.enabled, onchange: (e) => act(e.target, () => api(`/api/one/skills/${encodeURIComponent(s.name)}/${e.target.checked ? 'enable' : 'disable'}`, {}), e.target.checked ? `${s.name} is on: Kriya uses it.` : `${s.name} is off: Kriya leaves it out.`) }),
          h('span', {}, s.enabled ? 'On' : 'Off')),
        h('button', { type: 'button', name: 'skill-open', onclick: () => (location.href = `/#memory=${encodeURIComponent(s.path)}`) }, 'Open'),
        h('button', { type: 'button', class: 'danger', name: 'skill-delete', onclick: async (e) => {
          const btn = e.currentTarget; // (gone from the event once the question is answered)
          if (await confirm({ title: `Delete the skill “${s.name}”?`, message: 'Its folder is deleted too. This can’t be undone.', ok: 'Delete', danger: true })) act(btn, () => api(`/api/one/skills/${encodeURIComponent(s.name)}`, undefined, 'DELETE'), `Deleted the skill “${s.name}”.`);
        } }, 'Delete')));

  // In place (web/kit/live.js): a row is the node of its skill (data-skill), so a switch keeps the focus and only
  // the words that changed change.
  function draw() {
    shown = JSON.stringify(data);
    if ($auto.getAttribute('aria-busy') !== 'true') $auto.disabled = false;
    $auto.checked = data.autolearn;
    patch($list, [data.skills.length ? h('ul', { class: 'list', 'aria-label': 'Skills' }, data.skills.map(row)) : h('p', { class: 'muted small' }, 'No skills yet. Ask Kriya to remember how it did a job (“remember how to make the weekly report”).')]);
  }
  $auto.addEventListener('change', () => act($auto, () => api('/api/one/skills/autolearn', { on: $auto.checked }), $auto.checked ? 'On: Kriya writes new skills as it learns.' : 'Off: Kriya writes a skill only when you ask.'));

  // At first, and when the page asks for a repaint (another card saved): the list again, only if it changed.
  const refresh = async () => {
    try {
      const d = await api('/api/one/skills');
      if (JSON.stringify(d) === shown) return;
      data = d;
      draw();
    } catch (err) {
      if (!data) patch($list, [h('p', { class: 'msg err' }, err.message)]);
    }
  };
  refresh();
  return live(h('div', { class: 'card', id: 'skills' },
    h('h2', {}, 'Skills'),
    h('p', { class: 'muted small' }, 'How Kriya does a recurring job (a video, a weekly report), one folder per skill with its steps and small scripts. Kriya follows a matching skill before a task. Turn one off to leave it out; Open shows its SKILL.md to read or edit.'),
    h('label', { class: 'switch' }, $auto, $autoText),
    h('p', { class: 'muted small' }, 'When it’s on, Kriya writes or improves a skill after a job that could come back, or when you say “remember how to do this”. Off: it uses the skills it has and writes new ones only when you ask.'),
    $list,
    $m,
  ), refresh);
}
