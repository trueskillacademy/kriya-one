// The desktop's accessibility tree (Kriya Host's read: AT-SPI nodes of the active window) as numbered rows, like the
// phone's device_read: `[3] button "Save"`, fields with their value (`= "notes"`), states (focused, checked, off),
// plain text without a number. The numbers are refs for desktop_click / desktop_type ("[3]"): the element's AT-SPI
// id with its role and name, which Kriya Host checks again (refused if the screen changed).

const ACTIONABLE = new Set(['push button', 'toggle button', 'check box', 'radio button', 'menu item', 'check menu item', 'radio menu item', 'menu', 'combo box', 'list item', 'tree item', 'table cell', 'page tab', 'link', 'entry', 'password text', 'text', 'spin button', 'slider', 'icon', 'switch', 'tab', 'button', 'terminal']);
const SHORT = { 'push button': 'button', 'toggle button': 'toggle', 'check box': 'checkbox', 'radio button': 'radio', 'check menu item': 'menu item', 'radio menu item': 'menu item', 'page tab': 'tab', 'password text': 'password field', text: 'text field', entry: 'field', 'spin button': 'number field', 'combo box': 'dropdown', 'tree item': 'row', 'list item': 'row', 'table cell': 'cell' };
const q = (s) => `"${String(s).replace(/"/g, "'")}"`;

/** Is this node a target (gets a number)? */
export const actionable = (n) => (n.actions?.length > 0) || (n.states ?? []).includes('editable') || ACTIONABLE.has(n.role);

/**
 * {text, refs, window}: the rows (at most maxChars), and n → {id, role, name} for the numbered ones. coords "screen"
 * (X11) adds @x,y (the element's centre); on Wayland apps only know their own window, so no coordinates are shown.
 */
export function number(tree, { maxChars = 3000, query = null, coords = 'window' } = {}) {
  const refs = new Map();
  const rows = [];
  let n = 0;
  const seenText = new Set();
  for (const node of tree?.nodes ?? []) {
    const name = String(node.name ?? '').trim();
    const st = node.states ?? [];
    if (actionable(node)) {
      n++;
      refs.set(n, { id: node.id, role: node.role, name });
      const bits = [`[${n}] ${SHORT[node.role] ?? node.role}`];
      if (name) bits.push(q(name));
      else bits.push('(no label)');
      if (node.text && node.role !== 'password text' && node.text !== name) bits.push(`= ${q(String(node.text).slice(0, 80))}`);
      const flags = st.filter((s) => ['focused', 'checked', 'selected', 'expanded', 'pressed', 'disabled'].includes(s));
      if (node.role === 'check box' || node.role === 'toggle button' || node.role === 'switch') flags.push(st.includes('checked') || st.includes('pressed') ? 'on' : 'off');
      if (flags.length) bits.push(`(${[...new Set(flags)].filter((f) => !(f === 'checked' && flags.includes('on'))).join(', ')})`);
      if (coords === 'screen' && Array.isArray(node.bounds)) bits.push(`@${Math.round(node.bounds[0] + node.bounds[2] / 2)},${Math.round(node.bounds[1] + node.bounds[3] / 2)}`);
      rows.push(bits.join(' '));
    } else {
      const t = name || String(node.text ?? '').trim();
      if (!t || seenText.has(t)) continue;
      seenText.add(t);
      rows.push(node.role === 'heading' ? `# ${t.slice(0, 100)}` : `  ${t.slice(0, 100)}`);
    }
  }
  const w = tree?.window;
  const head = w ? `Window: ${w.app || 'unknown app'}${w.title && w.title !== w.app ? ` — ${w.title}` : ''} (${n} elements${tree.truncated ? ', more not shown' : ''})` : 'No active window (the desktop or the overview is in front)';
  let lines = rows;
  if (query) {
    const lq = String(query).toLowerCase();
    lines = rows.filter((r) => r.toLowerCase().includes(lq));
  }
  let text = head;
  for (const r of lines) {
    if (text.length + r.length + 1 > maxChars) {
      text += `\n… ${lines.length - text.split('\n').length + 1} more rows (desktop_read with query to find one)`;
      break;
    }
    text += `\n${r}`;
  }
  return { text, refs, window: w ?? null, count: n };
}

/** "[12]" → 12, else null. */
export function refNum(s) {
  const m = /^\s*\[(\d{1,4})\]\s*$/.exec(String(s ?? ''));
  return m ? Number(m[1]) : null;
}

/** An element of the last read by its visible text (exact, then starts-with, then contains; targets first). */
export function findByName(refs, text) {
  const t = String(text ?? '').trim().toLowerCase();
  if (!t) return null;
  const all = [...refs.entries()];
  for (const test of [(nm) => nm === t, (nm) => nm.startsWith(t), (nm) => nm.includes(t)]) {
    const hit = all.find(([, r]) => test(String(r.name).toLowerCase()));
    if (hit) return { n: hit[0], ...hit[1] };
  }
  return null;
}
