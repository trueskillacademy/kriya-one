// The start step's two lists, the model and its effort: a button with a list under it, by pointer and keyboard. Shared by
// Companion's window and Kriya Universe's. L: { options, start } of the window; o: { holdStart(), paint() }.
import { icon } from '../icons.js';
import { effortFor, effortLabel } from './companionlib.js';

const $ = (id) => document.getElementById(id);
const text = ($el, t) => $el.textContent !== t && ($el.textContent = t);

export function wirePicks(L, { holdStart, paint }) {
  const modelOf = (id) => L.options?.models.find((m) => m.id === id);
  const modelLabel = () => modelOf(L.start.model)?.label ?? '';
  let openPick = null; // { name, at }
  const picks = {
    model: { label: 'Model', value: () => L.start.model, name: modelLabel, items: () => L.options.models.map((m) => ({ id: m.id, label: m.label, group: m.engineLabel })), set: (id) => Object.assign(L.start, { model: id, effort: effortFor(modelOf(id), L.start.effort) }) },
    effort: { label: 'Effort', value: () => L.start.effort, name: () => effortLabel(L.start.effort) || 'None', items: () => (modelOf(L.start.model)?.efforts ?? []).map((e) => ({ id: e, label: effortLabel(e) })), set: (id) => (L.start.effort = id) },
  };
  function pickOpen(name, on = true) {
    holdStart();
    const p = picks[name];
    openPick = on && p.items().length ? { name, at: Math.max(0, p.items().findIndex((x) => x.id === p.value())) } : null;
    if (L.start.why && on) L.start.why = '';
    paint();
  }
  function choose(i) {
    const { name } = openPick;
    picks[name].set(picks[name].items()[i].id);
    pickOpen(name, false);
  }
  let startKey = '';
  function drawStart(st) {
    text($('s-line'), st.line);
    $('start').querySelectorAll('.pick').forEach((x) => (x.hidden = st.mode === 'none'));
    const k = JSON.stringify([st.model, st.effort, openPick, L.options.models.length]);
    if (k === startKey) return;
    startKey = k;
    $('list')?.remove();
    for (const [name, p] of Object.entries(picks)) {
      const box = $(`pick-${name}`);
      if (!box.firstChild) {
        const l = document.createElement('span');
        l.id = `l-${name}`;
        l.textContent = p.label;
        const b = document.createElement('button');
        b.type = 'button';
        b.id = `b-${name}`;
        b.setAttribute('role', 'combobox');
        b.setAttribute('aria-haspopup', 'listbox');
        b.setAttribute('aria-labelledby', `l-${name}`);
        b.append(document.createElement('span'), icon('chevron-down'));
        b.onfocus = () => b.matches(':focus-visible') && holdStart();
        b.onclick = () => pickOpen(name, openPick?.name !== name);
        b.onkeydown = (e) => pickKey(e, name);
        b.onblur = () => openPick?.name === name && document.hasFocus() && setTimeout(() => openPick?.name === name && document.activeElement !== b && pickOpen(name, false));
        box.append(l, b);
      }
      const b = $(`b-${name}`);
      const on = openPick?.name === name;
      text(b.firstChild, p.name());
      b.setAttribute('aria-expanded', String(on));
      b.removeAttribute('aria-activedescendant');
      if (!on) continue;
      const list = document.createElement('ul');
      list.id = 'list';
      list.className = 'pick-list';
      list.setAttribute('role', 'listbox');
      list.setAttribute('aria-labelledby', `l-${name}`);
      list.onpointerdown = (e) => e.preventDefault(); // the focus stays on the button
      let group = null;
      p.items().forEach((x, i) => {
        if (x.group && x.group !== group) {
          const g = document.createElement('li');
          g.className = 'group';
          g.setAttribute('role', 'presentation');
          g.textContent = group = x.group;
          list.append(g);
        }
        const o = document.createElement('li');
        o.id = `o-${i}`;
        o.setAttribute('role', 'option');
        o.setAttribute('aria-selected', String(x.id === p.value()));
        o.classList.toggle('at', i === openPick.at);
        o.textContent = x.label;
        o.onclick = () => choose(i);
        list.append(o);
      });
      b.setAttribute('aria-controls', 'list');
      b.setAttribute('aria-activedescendant', `o-${openPick.at}`);
      $('s-line').before(list);
      list.querySelector('.at')?.scrollIntoView({ block: 'nearest' });
    }
  }
  function pickKey(e, name) {
    const on = openPick?.name === name;
    const n = picks[name].items().length;
    if (e.key === 'Tab' || !n) return;
    if (!on) {
      if (['ArrowDown', 'ArrowUp'].includes(e.key)) (e.preventDefault(), pickOpen(name));
      return;
    }
    const to = { ArrowDown: Math.min(n - 1, openPick.at + 1), ArrowUp: Math.max(0, openPick.at - 1), Home: 0, End: n - 1 }[e.key];
    if (to !== undefined) openPick.at = to;
    else if (e.key === 'Enter' || e.key === ' ') return e.preventDefault(), choose(openPick.at);
    else if (e.key === 'Escape') return e.preventDefault(), e.stopPropagation(), pickOpen(name, false);
    else return;
    e.preventDefault();
    paint();
  }

  return { drawStart, modelLabel };
}
