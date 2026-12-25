// The row of tabs of Canvas and Workers: one tab each, with the keyboard too (arrows, Home, End; Delete closes where a
// tab can be closed); also the row of a canvas page's versions (cls, head). With many of them the row scrolls to the one on the screen, and a field finds one by name.
import { icon } from '../../icons.js';
import { plain } from '../universelib.js';

const MANY = 8;

/** o: { label, find: the field's words, many: what they are called, pick(id), close?(id) } → { el, draw(items, at), show(id) }. items: { id, name, title, on } */
export function tabRow({ label, find, many, pick, close, cls = 'tab', head = '' }) {
  const el = document.createElement('div');
  el.className = 'tabbar';
  const list = document.createElement('div');
  list.className = 'tabs';
  list.setAttribute('role', 'tablist');
  list.setAttribute('aria-label', label);
  const field = document.createElement('input');
  Object.assign(field, { type: 'search', className: 'find', placeholder: find, autocomplete: 'off' });
  field.setAttribute('aria-label', find);
  const count = document.createElement('span');
  count.className = 'many-n';
  count.setAttribute('role', 'status');
  // Not all of them fit: an arrow on the side where more are. For the pointer; the keyboard has the arrow keys.
  const turn = (side, by) => {
    const b = document.createElement('button');
    Object.assign(b, { type: 'button', className: 'turn', tabIndex: -1, title: side === 'left' ? 'Tabs before these' : 'More tabs', hidden: true });
    b.setAttribute('aria-hidden', 'true');
    b.append(icon(`chevron-${side}`));
    b.onclick = () => list.scrollBy({ left: by * list.clientWidth * 0.8, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    return b;
  };
  const before = turn('left', -1);
  const after = turn('right', 1);
  function ends() {
    const l = list.scrollLeft > 2;
    const r = list.scrollLeft + list.clientWidth < list.scrollWidth - 2;
    before.hidden = !l && !r;
    after.hidden = before.hidden;
    before.disabled = !l;
    after.disabled = !r;
    list.classList.toggle('more-l', l);
    list.classList.toggle('more-r', r);
  }
  list.onscroll = ends;
  new ResizeObserver(() => (nodes.get(at)?.scrollIntoView({ block: 'nearest', inline: 'nearest' }), ends())).observe(list);
  el.append(before, list, after, field, count);
  if (head) {
    const h = document.createElement('span');
    Object.assign(h, { className: 'row-name', textContent: head });
    el.prepend(h);
  }
  const nodes = new Map();
  let items = [];
  let at = null;
  const seen = () => items.filter((x) => plain(x.name).includes(plain(field.value)));

  function draw(next, now) {
    items = next;
    const moved = at !== now;
    at = now;
    const shown = seen();
    for (const [id, n] of nodes) if (!items.some((x) => x.id === id)) n.remove(), nodes.delete(id);
    for (const x of items) {
      let n = nodes.get(x.id);
      if (!n) {
        n = document.createElement('div');
        n.className = cls;
        n.id = `${cls}-${x.id}`;
        n.setAttribute('role', 'tab');
        const dot = document.createElement('i');
        dot.className = 'dot';
        dot.setAttribute('aria-hidden', 'true');
        n.append(dot, document.createElement('span'));
        n.onclick = () => pick(x.id);
        if (close) {
          const b = document.createElement('span');
          b.className = 'tab-x';
          b.setAttribute('aria-hidden', 'true'); // the keyboard has Delete, said in the tab's name
          b.append(icon('x'));
          b.onclick = (e) => (e.stopPropagation(), close(x.id));
          n.append(b);
        }
        nodes.set(x.id, n);
      }
      list.append(n);
      const [dot, name] = n.children;
      dot.hidden = x.on === undefined;
      dot.classList.toggle('on', !!x.on);
      if (name.textContent !== x.name) name.textContent = x.name;
      n.title = x.title ?? x.name;
      n.setAttribute('aria-label', `${x.title ?? x.name}${close ? ', Delete closes it' : ''}`);
      n.setAttribute('aria-selected', String(x.id === now));
      n.tabIndex = x.id === now ? 0 : -1;
      n.hidden = !shown.includes(x);
    }
    field.hidden = items.length <= MANY && !field.value;
    count.hidden = field.hidden;
    count.textContent = field.value ? `${shown.length} of ${items.length} ${many}` : `${items.length} ${many}`;
    if (moved) nodes.get(now)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    ends();
  }
  field.oninput = () => draw(items, at);
  field.onkeydown = (e) => {
    const [first] = seen();
    if (e.key === 'Enter' && first) (field.value = ''), pick(first.id), draw(items, at), nodes.get(at)?.focus();
    else if (e.key === 'Escape' && field.value) (field.value = ''), draw(items, at);
  };
  list.onkeydown = (e) => {
    const on = seen();
    const i = on.findIndex((x) => x.id === at);
    const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: on.length - 1 }[e.key];
    if (to !== undefined && on.length) {
      e.preventDefault();
      pick(on[(to + on.length) % on.length].id);
      nodes.get(at)?.focus();
    } else if (e.key === 'Delete' && close && at) close(at);
  };
  return { el, draw, focus: () => (nodes.get(at) ?? field).focus() };
}

/** The item somebody means by a name: its id, its whole name, else the only one whose name has these words. */
export function meant(items, said) {
  const t = plain(said);
  const whole = items.find((x) => x.id === said || x.key === said) ?? items.find((x) => plain(x.name) === t);
  if (whole) return whole.id;
  const some = items.filter((x) => plain(x.name).includes(t));
  return some.length ? some[0].id : null;
}
