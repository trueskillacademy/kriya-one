// Live views without jitter (web/kit/README.md, "live.js"): what a list, a log or a status row needs to take updates
// while someone is reading it. Plain ES module, no framework, no build step; styles in kit.css ("live").
//   keyed(container, items, { key, create, update })   a list patched in place: one node per key, reused, moved, removed
//   sync(el, fresh)                                     make el look like fresh, keeping el (and what is equal inside it)
//   patch(parent, kids, { forms })                      parent's children made like kids, form-aware (Settings' cards):
//                                                       typed text, focus and open <details> survive (swap, same, seed,
//                                                       dirty and carried are the parts the Settings shell uses too)
//   followScroll(box, { pill })                         a scroll box that sticks to the bottom only while it is there

const lists = new WeakMap(); // container → Map(key → element)

/**
 * Make `container` show `items`, in order, one element per key. An element made for a key stays THAT element for as
 * long as the key is in the list: it is updated in place, moved only when its place changed, removed when its key
 * left. Children of the container that keyed() did not make (a heading, a pill) are left alone; the keyed ones stay
 * together, in order. The focus and the container's scroll position survive the patch.
 *   key(item, i)        → a string or number, unique in the list
 *   create(item, i)     → the element of a new key
 *   update(el, item, i) → patch el in place (optional); return ANOTHER element to put that in el's place
 * Returns the Map key → element (the same Map on every call for this container).
 */
export function keyed(container, items, { key, create, update } = {}) {
  let map = lists.get(container);
  if (!map) lists.set(container, (map = new Map()));
  const active = document.activeElement;
  const hadFocus = active && active !== document.body && container.contains(active) ? active : null;
  const top = container.scrollTop;
  const left = container.scrollLeft;

  const want = [];
  const seen = new Set();
  items.forEach((item, i) => {
    const k = key(item, i);
    if (seen.has(k)) return; // a doubled key: the first one wins
    seen.add(k);
    let el = map.get(k);
    if (el) {
      const other = update?.(el, item, i);
      if (other instanceof Node && other !== el) {
        if (el.parentNode === container) el.replaceWith(other);
        el = other;
      }
    } else el = create(item, i);
    map.set(k, el);
    want.push(el);
  });
  for (const [k, el] of map) {
    if (seen.has(k)) continue;
    map.delete(k);
    if (el.parentNode === container) el.remove();
  }
  // The first keyed child marks where the run starts; from there on each element is either already in place or put there.
  const mine = new Set(want);
  let at = null;
  for (let c = container.firstChild; c; c = c.nextSibling) if (mine.has(c)) { at = c; break; }
  for (const el of want) {
    if (el === at) at = el.nextSibling;
    else if (el.parentNode === container && container.moveBefore) container.moveBefore(el, at); // keeps its state (focus, a running animation)
    else container.insertBefore(el, at);
  }
  if (hadFocus && document.activeElement !== hadFocus && hadFocus.isConnected) hadFocus.focus({ preventScroll: true });
  if (container.scrollTop !== top) container.scrollTop = top;
  if (container.scrollLeft !== left) container.scrollLeft = left;
  return map;
}

/**
 * Make `el` look like `fresh` (a newly drawn version of it) and keep `el`: its attributes are brought in line, and its
 * children are patched (below: matched by key or kind, in order), so whatever is already equal is not touched (no
 * flicker, an animation keeps running, the focus stays). A child of another kind is replaced by the fresh one.
 * Returns el, or `fresh` when the two are different kinds of element (then fresh took el's place).
 * It is patch() without the form rules: a control is kept and brought in line like any element, never swapped.
 * The listeners stay those of `el`: use it where handlers don't depend on the data drawn (or look it up when called).
 */
export function sync(el, fresh) {
  if (el === fresh || el.isEqualNode(fresh)) return el;
  const kept = merge(el, fresh, false);
  if (kept !== el && el.parentNode) el.replaceWith(kept);
  return kept;
}

// ---------------------------------------------------------------- patch: a part drawn again, form-aware
//
// A part of the page drawn again from new data (a Settings card that polls: service health, machines, an index pass,
// a quota): patch() changes only what differs in what is on the page: a chip's words, a progress bar's value, a new
// row. Everything else is the same DOM node as before, so the page keeps its scroll position, the focus, what is
// typed in a field and not saved yet, open <details>, and nothing shifts.
//
// What a part that uses patch() must keep to (the handlers of the OLD nodes stay when a node is kept):
//   - a handler reads only its own element (e.target), the row's own data, or nodes made ONCE per card (the message
//     line, a field outside draw());
//   - controls whose handlers read each other (a Save that reads a select) sit in a <form> or an element with
//     data-unit: such a unit is kept whole, or replaced whole by the new one (with the focus and typed text moved over);
//   - a node made once that is not always shown is safe: patch() knows the nodes it was handed before (the same
//     object again) and never merges another node into one of them;
//   - rows of a list carry a key: an id, or one of the data-* in KEYS (data-service, data-key, …). A row without a
//     key that differs is replaced whole, never mixed.
// { forms: false } (what sync() uses): no units and no swaps; every element is kept and brought in line.

const KEYS = ['id', 'data-key', 'data-service', 'data-llm', 'data-machine', 'data-phone', 'data-peer', 'data-skill', 'data-entry', 'data-automation', 'data-engine-row', 'data-setting', 'data-id', 'data-tab', 'data-panel'];
// What the user or a running action changes on a node: not a reason to replace it.
const STATE = ['disabled', 'checked', 'aria-checked', 'aria-pressed', 'aria-busy', 'selected', 'open', 'aria-expanded', 'tabindex'];
const UNIT = 'form, [data-unit], .k-switch, .k-seg, .k-tabs, select';
const CONTROL = 'input, textarea, button, select';
const ROWS = 'li, tr';
const TEXTY = (el) => el.matches?.('textarea, select, input:not([type=checkbox], [type=radio], [type=button], [type=submit], [type=file], [type=range])');

const stable = new WeakSet(); // nodes a card made once and hands over again and again: never merged with another
const painted = new WeakMap(); // a field → the value the card last drew in it (what is typed since is the user's)
const sticky = (n) => n.nodeType === 1 && n.hasAttribute('data-for-action'); // an action's inline result (feedback.js)
const keyOf = (el) => {
  for (const k of KEYS) if (el.hasAttribute(k)) return `${k}=${el.getAttribute(k)}`;
  return '';
};
const sig = (n) => (n.nodeType !== 1 ? `#${n.nodeType}` : `${n.tagName}|${n.getAttribute('type') ?? ''}|${n.getAttribute('name') ?? ''}`);

/** Remember what was drawn in the fields under `root` (a card as the shell places it; patch() does it for what it inserts). */
export function seed(root) {
  if (root.nodeType !== 1) return;
  for (const f of [root, ...root.querySelectorAll('input, textarea, select')]) if (TEXTY(f)) painted.set(f, f.value);
}
/** Called as (oldField, newField) for each field whose typed text swap() carried into a new node (the save pill's map follows). */
export const carried = { to: null };
/** Did the user change this field since it was drawn? */
export const dirty = (f) => TEXTY(f) && painted.has(f) && painted.get(f) !== f.value;

function strip(el) {
  const c = el.cloneNode(true);
  for (const x of [c, ...c.querySelectorAll('*')]) {
    for (const a of STATE) x.removeAttribute(a);
    if (x.hasAttribute('data-for-action')) x.remove();
  }
  return c;
}
/** The same but for what the user or an action changed (checked, disabled, open…). */
export const same = (a, b) => a.isEqualNode(b) || strip(a).isEqualNode(strip(b));

// Where a control is inside a root: enough to find "the same field" in the new tree.
function pathOf(el, root) {
  const all = [...root.querySelectorAll(CONTROL + ', summary, a[href], [tabindex]')].filter((x) => sig(x) === sig(el) && (x.getAttribute('aria-label') ?? '') === (el.getAttribute('aria-label') ?? ''));
  return { s: sig(el), label: el.getAttribute('aria-label') ?? '', value: el.matches('[type=radio], [type=checkbox]') ? el.getAttribute('value') : null, i: all.indexOf(el) };
}
function atPath(p, root) {
  const all = [...root.querySelectorAll(CONTROL + ', summary, a[href], [tabindex]')].filter((x) => sig(x) === p.s && (x.getAttribute('aria-label') ?? '') === p.label);
  return (p.value !== null && all.find((x) => x.getAttribute('value') === p.value)) || all[p.i] || null;
}

/**
 * Put `next` where `old` is, and carry over what is the user's: the focus (with the caret), text typed and not
 * saved (unless `typed` is false: the card that just saved shows what the server has), open <details>.
 */
export function swap(old, next, { typed = true } = {}) {
  const act = document.activeElement;
  const focus = act && old.contains(act) && act !== old ? pathOf(act, old) : null;
  const caret = focus && TEXTY(act) && act.matches('input, textarea') ? (() => { try { return [act.selectionStart, act.selectionEnd]; } catch { return null; } })() : null;
  const edits = typed ? [...old.querySelectorAll('input, textarea, select')].filter(dirty).map((f) => [pathOf(f, old), f.value, f]) : [];
  const open = [...old.querySelectorAll('details')].map((d) => d.open);
  seed(next);
  for (const [p, v, was] of edits) {
    const f = atPath(p, next);
    if (f && TEXTY(f)) (f.value = v), carried.to?.(was, f);
  }
  [...next.querySelectorAll('details')].forEach((d, i) => open[i] !== undefined && open.length === next.querySelectorAll('details').length && (d.open = open[i]));
  old.replaceWith(next);
  if (focus) {
    const f = atPath(focus, next);
    if (f) {
      f.focus({ preventScroll: true });
      if (caret && caret[0] !== null) try { f.setSelectionRange(caret[0], caret[1]); } catch { /* not a text field */ }
    }
  }
  return next;
}

// A kept node takes the new node's state where the DATA changed it (the attribute differs from what was drawn):
// what the user set since, and a running action's busy / disabled, stay.
function syncState(old, next) {
  const olds = [old, ...old.querySelectorAll('*')].filter((x) => !x.closest('[data-for-action]'));
  const news = [next, ...next.querySelectorAll('*')];
  if (olds.length !== news.length) return;
  olds.forEach((o, i) => {
    const n = news[i];
    const running = o.getAttribute('aria-busy') === 'true';
    for (const a of STATE) {
      if (a === 'open' || a === 'aria-busy' || (running && a === 'disabled')) continue;
      if (o.getAttribute(a) === n.getAttribute(a)) continue;
      if (n.hasAttribute(a)) o.setAttribute(a, n.getAttribute(a));
      else o.removeAttribute(a);
      if (a === 'checked' && 'checked' in o) o.checked = n.hasAttribute('checked');
      if (a === 'selected' && 'selected' in o) o.selected = n.hasAttribute('selected');
    }
    if (TEXTY(o) && o.tagName !== 'SELECT') {
      // Drawn with another value than last time: the data changed. The user's own typing wins while it is there.
      const was = painted.has(o) ? painted.get(o) : n.value;
      if (n.value !== was && !dirty(o) && document.activeElement !== o) o.value = n.value;
      if (!painted.has(o) || n.value !== was) painted.set(o, n.value);
    }
  });
}

function merge(old, next, forms = true) {
  if (old === next) return old;
  if (old.nodeType !== next.nodeType) return next;
  if (old.nodeType !== 1) {
    if (old.data !== next.data) old.data = next.data;
    return old;
  }
  if (old.tagName !== next.tagName) return (seed(next), next);
  const unit = forms && (old.matches(UNIT) || old.matches(CONTROL) || (old.matches(ROWS) && !keyOf(old)));
  if (unit) {
    if (same(old, next)) return (syncState(old, next), old);
    return swap(old, next);
  }
  if (old.isEqualNode(next)) return old;
  for (const a of [...old.attributes]) if (!next.hasAttribute(a.name) && a.name !== 'open' && !a.name.startsWith('data-ui-')) old.removeAttribute(a.name);
  for (const a of [...next.attributes]) if (old.getAttribute(a.name) !== a.value && a.name !== 'open') old.setAttribute(a.name, a.value);
  if (old.tagName === 'PROGRESS') (old.value = next.value), (old.max = next.max);
  patch(old, [...next.childNodes], { forms });
  return old;
}

/**
 * Make `parent`'s children the same as `kids` (nodes or text; null / false skipped), changing only what differs.
 * A kid that already is a child of `parent` stays where it is, untouched.
 */
export function patch(parent, kids, { forms = true } = {}) {
  const list = Array.isArray(kids) ? kids : [kids];
  const want = list.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false && k !== '').map((k) => (k instanceof Node ? k : document.createTextNode(String(k))));
  const olds = [...parent.childNodes].filter((n) => !sticky(n));
  const free = new Set(olds);
  for (const k of want) if (k.parentNode === parent) (free.delete(k), stable.add(k));
  let cursor = 0;
  const result = want.map((k) => {
    if (k.parentNode === parent) return k;
    let m = null;
    const key = k.nodeType === 1 ? keyOf(k) : '';
    if (key) m = olds.find((o) => free.has(o) && !stable.has(o) && o.nodeType === 1 && o.tagName === k.tagName && keyOf(o) === key) ?? null;
    else {
      for (let i = cursor; i < olds.length; i++) {
        const o = olds[i];
        if (!free.has(o) || stable.has(o) || sig(o) !== sig(k) || (o.nodeType === 1 && keyOf(o))) continue;
        m = o;
        cursor = i + 1;
        break;
      }
    }
    if (!m) return (seed(k), k);
    free.delete(m);
    const kept = merge(m, k, forms);
    if (kept !== m && m.parentNode === parent) m.replaceWith(kept); // (swap() has done it already for a unit)
    return kept;
  });
  for (const o of free) {
    if (o.nextSibling && sticky(o.nextSibling)) o.nextSibling.remove();
    o.remove();
  }
  let ref = parent.firstChild;
  const skip = () => {
    while (ref && sticky(ref)) ref = ref.nextSibling;
  };
  skip();
  for (const n of result) {
    if (n === ref) {
      ref = ref.nextSibling;
      skip();
    } else if (n.parentNode === parent && n.contains(document.activeElement)) {
      // Never move the node that holds the focus (a move drops it): move what is before it after it instead.
      while (ref && ref !== n) {
        const gone = ref;
        ref = ref.nextSibling;
        parent.insertBefore(gone, n.nextSibling);
      }
      ref = n.nextSibling;
      skip();
    } else parent.insertBefore(n, ref);
  }
  return parent;
}

/**
 * A scroll box that follows its newest content only while the reader is at the bottom. Scrolled up, it stays where
 * it is when content arrives, and a "Jump to latest" pill shows; the pill (or scrolling back down) follows again.
 *   pill       true: a <button class="k-follow-pill"> is made and put right after the box (give their parent the
 *              class k-follow, or position the pill yourself); or your own element (shown and hidden with `hidden`)
 *   threshold  how close to the bottom (px) still counts as "at the bottom"; default 24
 *   label      the pill's words; default 'Jump to latest'
 * Returns { following, pill, update(fn), toBottom({ smooth }), destroy() }:
 *   update(fn)  run the DOM change in fn (append the new lines, patch the list); afterwards the box is at the bottom
 *               if it was following, and otherwise shows exactly what it showed before (also when something above
 *               the reader changed height), with the pill marked data-new
 *   toBottom()  go to the newest content and follow again
 */
export function followScroll(box, { pill = null, threshold = 24, label = 'Jump to latest' } = {}) {
  let following = true;
  let own = null;
  if (pill === true) {
    pill = own = document.createElement('button');
    pill.type = 'button';
    pill.className = 'k-follow-pill';
    pill.hidden = true;
    const arrow = document.createElement('span');
    arrow.setAttribute('aria-hidden', 'true');
    arrow.textContent = '↓';
    pill.append(arrow, ` ${label}`);
    box.after(pill);
  }
  const gap = () => box.scrollHeight - box.scrollTop - box.clientHeight;
  const shown = () => box.clientHeight > 0;
  const paint = () => {
    if (!pill) return;
    // Hiding the pill someone just pressed would drop the focus to <body>: the box takes it.
    if (following && !pill.hidden && document.activeElement === pill) {
      if (!box.hasAttribute('tabindex')) box.tabIndex = -1;
      box.focus({ preventScroll: true });
    }
    pill.hidden = following;
    if (following) pill.removeAttribute('data-new');
  };
  const onScroll = () => {
    if (!shown()) return;
    following = gap() <= threshold;
    paint();
  };
  const toBottom = ({ smooth = false } = {}) => {
    following = true;
    if (smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches) box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' });
    else box.scrollTop = box.scrollHeight;
    paint();
  };
  const onPill = () => toBottom();
  box.addEventListener('scroll', onScroll, { passive: true });
  pill?.addEventListener('click', onPill);
  // The box itself changed size (a phone's keyboard, a pane resized): at the bottom it stays at the bottom.
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => following && shown() && gap() > 0 && (box.scrollTop = box.scrollHeight)) : null;
  ro?.observe(box);

  function update(fn) {
    if (!shown()) return fn(); // not on screen: nothing to hold
    if (following) {
      const r = fn();
      box.scrollTop = box.scrollHeight;
      return r;
    }
    // Hold what the reader sees: the first child in view stays where it is.
    const edge = box.getBoundingClientRect().top;
    let anchor = null;
    for (const c of box.children) {
      if (c === pill) continue;
      if (c.getBoundingClientRect().bottom > edge) { anchor = c; break; }
    }
    const was = anchor ? anchor.getBoundingClientRect().top : 0;
    const top = box.scrollTop;
    const height = box.scrollHeight;
    const r = fn();
    if (anchor?.isConnected) {
      const moved = anchor.getBoundingClientRect().top - was;
      if (moved) box.scrollTop += moved;
    } else if (box.scrollTop !== top) box.scrollTop = top;
    if (pill && box.scrollHeight > height) pill.setAttribute('data-new', '');
    following = gap() <= threshold;
    paint();
    return r;
  }

  return {
    get following() { return following; },
    pill,
    update,
    toBottom,
    destroy() {
      box.removeEventListener('scroll', onScroll);
      pill?.removeEventListener('click', onPill);
      ro?.disconnect();
      own?.remove();
    },
  };
}
