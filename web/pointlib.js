// What Point & say (web/review.js) and the comments in the OS view's app windows (web/universe/pointnotes.js) share: asking
// the page under review (web/bridge.js), the short name of an element, and the box a drag makes.
export const DRAG_PX = 12;

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

/** Questions to the page in a frame. ask() resolves with its answer, or null: no bridge there (another site). win(): its window now. */
export function frameAsk(win) {
  let seq = 0;
  const me = Math.random().toString(36).slice(2, 8);
  const waiting = new Map(); // request id → resolve
  const heard = (e) => {
    const f = typeof e.data?.id === 'string' && e.source === win() ? waiting.get(e.data.id) : null;
    if (!f) return;
    waiting.delete(e.data.id);
    f(e.data);
  };
  addEventListener('message', heard);
  return {
    ask(upa, body = {}, ms = 700) {
      const to = win();
      if (!to) return Promise.resolve(null);
      const id = `ps${me}${++seq}`;
      return new Promise((resolve) => {
        const t = setTimeout(() => (waiting.delete(id), resolve(null)), ms);
        waiting.set(id, (d) => (clearTimeout(t), resolve(d)));
        to.postMessage({ ...body, upa, id }, '*');
      });
    },
    close: () => removeEventListener('message', heard),
  };
}

export const short = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
export const elShort = (el) => (el ? `${el.tag}${el.id ? `#${el.id}` : el.classes?.[0] ? `.${el.classes[0]}` : ''}${el.text ? ` “${short(el.text, 28)}”` : ''}` : '');

const KINDS = { button: 'button', a: 'link', select: 'list', textarea: 'text field', img: 'picture', svg: 'picture', canvas: 'picture', video: 'video', h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', table: 'table', ul: 'list', ol: 'list', form: 'form', nav: 'menu' };
const INPUTS = { checkbox: 'tick box', radio: 'choice', range: 'slider', button: 'button', submit: 'button', reset: 'button', date: 'date field', time: 'time field', file: 'file field', color: 'colour field' };
const ROLES = { button: 'button', link: 'link', checkbox: 'tick box', switch: 'switch', radio: 'choice', slider: 'slider', tab: 'tab', menuitem: 'menu entry', img: 'picture', heading: 'heading', textbox: 'text field' };
/** What is under a pin in the person's words: “New event” button, “12”. Its tag, id and path are for Kriya (elShort, path). */
export function plainName(el) {
  if (!el) return '';
  const a = el.attrs ?? {};
  const kind = ROLES[a.role] ?? (el.tag === 'input' ? INPUTS[a.type] ?? 'text field' : KINDS[el.tag]) ?? '';
  // A big part has all the words inside it: they name nothing.
  const big = /^(table|ul|ol|form|nav|body|main|section|article|header|footer|aside)$/.test(el.tag) || (!kind && (el.text ?? '').length > 60);
  const name = [a['aria-label'], big ? '' : el.text, a.placeholder, a.alt, a.title].map((t) => String(t ?? '').replace(/\s+/g, ' ').trim()).find(Boolean) ?? '';
  return name ? `“${short(name, 28)}”${kind ? ` ${kind}` : ''}` : kind ? `A ${kind}` : 'This part';
}

/** From where the pointer went down to where it is, as a box. */
export const boxOf = (a, b) => ({ x: Math.round(Math.min(a.x, b.x)), y: Math.round(Math.min(a.y, b.y)), w: Math.round(Math.abs(a.x - b.x)), h: Math.round(Math.abs(a.y - b.y)) });
export const isDrag = (a, b) => Math.abs(a.x - b.x) > DRAG_PX || Math.abs(a.y - b.y) > DRAG_PX;
export const boxCss = (b) => ({ left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px` });
