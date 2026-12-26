// A small complete app for Kriya Universe: lines of text, each with a number in Test Table. It is there to prove the way
// from a request to a change and back (all or nothing, one step each, stop, undo, redo, a conflict, a question first), and
// as an example of the contract (docs/UNIVERSE.md). It keeps nothing: closing it forgets the lines.
import { model } from './model.js';

export async function mount(el, host) {
  const numbers = host.app.id === 'test';
  const m = model({ numbers, changed: draw });
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = new URL('./app.css', import.meta.url).href;
  document.head.append(css);
  await new Promise((r) => (css.onload = css.onerror = r));
  el.innerHTML = '<div class="wrap"><ol></ol><p class="sum"></p><button type="button" data-first>Add a line</button></div>';
  const [list, sum, add] = el.querySelector('.wrap').children;
  let picked = null;
  add.onclick = () => {
    const id = m.person({ op: 'add', text: '', value: 0 });
    host.emit('personChanged', { where: 'a new line' });
    list.querySelector(`[data-id="${id}"] input`).focus();
  };
  function draw(fresh = []) {
    const at = document.activeElement?.closest?.('li')?.dataset.id;
    const field = document.activeElement?.name;
    const rows = new Map([...list.children].map((li) => [li.dataset.id, li]));
    for (const x of m.items()) {
      let li = rows.get(x.id);
      rows.delete(x.id);
      if (!li) {
        li = document.createElement('li');
        li.dataset.id = x.id;
        for (const [name, type, label] of [['text', 'text', 'Text'], ...(numbers ? [['value', 'number', 'Number']] : [])]) {
          const i = document.createElement('input');
          Object.assign(i, { name, type });
          i.setAttribute('aria-label', label);
          i.oninput = () => (m.person({ op: 'set', id: x.id, [name]: type === 'number' ? Number(i.value) : i.value }), host.emit('personChanged', { where: x.id }));
          i.onfocus = () => ((picked = x.id), ((r) => host.emit('caret', { x: r.x, y: r.y, w: r.width, h: r.height }))(i.getBoundingClientRect()), host.emit('selection', { label: `line ${m.items().findIndex((y) => y.id === x.id) + 1}`, text: m.items().find((y) => y.id === x.id)?.text }));
          li.append(i);
        }
      }
      list.append(li);
      for (const i of li.children) if (i !== document.activeElement && i.value !== String(x[i.name])) i.value = x[i.name];
      li.classList.toggle('marked', x.marked);
      if (fresh.includes(x.id)) {
        li.classList.remove('landed');
        void li.offsetWidth;
        li.classList.add('landed');
      }
    }
    for (const li of rows.values()) li.remove();
    if (at && !document.activeElement?.closest?.('li')) list.querySelector(`[data-id="${at}"] [name="${field}"]`)?.focus();
    sum.textContent = numbers ? `Total ${m.total()}` : `${m.items().length} ${m.items().length === 1 ? 'line' : 'lines'}`;
  }
  draw();
  host.emit('title', { name: numbers ? 'Table' : 'Notes' });
  return {
    guide: m.guide,
    open: async (file) => {
      if (file) throw new Error('This test app opens no files.');
      return { docId: host.app.id, rev: m.rev(), summary: m.summary() };
    },
    look: async ({ what } = {}) => ({ rev: m.rev(), text: m.text(what === 'selection' ? picked : null) }),
    do: (a) => m.do(a, picked),
    undo: async (id) => m.undo(id),
    redo: async (id) => m.redo(id),
    stop: async () => m.stop(),
    save: async () => ({ saved: true }),
    close: async () => ({}),
  };
}
