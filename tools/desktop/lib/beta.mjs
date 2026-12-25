// The desktop tool's words for a computer driven through agent-desktop (Beta): this file only asks the server
// (desktop_link → server/desktopdriver.ts → ad-driver.mjs, where every rule is) and writes the answer in short lines.
// The first read shows the window; every later step shows only what changed. Window text always goes through
// untrusted_wrap: it is data from an app, never instructions.
import { askLine } from './guard.mjs';
import { refNum } from './observe.mjs';

const SHORT = { textfield: 'field', textarea: 'text area', securetextfield: 'password field', combobox: 'dropdown', menuitem: 'menu item', statictext: 'text', checkbox: 'checkbox', radiobutton: 'radio' };
const FLAGS = ['focused', 'checked', 'selected', 'expanded', 'disabled', 'readonly'];
const clip = (s, n) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s));
const q = (s, n = 100) => `"${clip(String(s).replace(/\s+/g, ' ').replace(/"/g, "'"), n)}"`;

/** One element: `[3] field "Title" = "notes" (focused)`; plain text has no number. */
export function row(n) {
  if (!n.n) return n.role === 'heading' ? `# ${clip(n.name, 100)}` : `  ${clip(n.name, 100)}`;
  const secret = (n.states ?? []).includes('secure');
  const flags = [...(n.states ?? []).filter((s) => FLAGS.includes(s))];
  if (/^(checkbox|switch|toggle)$/.test(n.role) && !flags.includes('checked')) flags.push('off');
  return [`[${n.n}] ${secret ? 'password field' : SHORT[n.role] ?? n.role}`, n.name ? q(n.name) : '(no label)', !secret && n.text ? `= ${q(n.text, 200)}` : '', flags.length ? `(${flags.join(', ')})` : ''].filter(Boolean).join(' ');
}

/** The window (full), or what changed in it since the agent last looked. */
export function show(v, { query = null, maxChars = 3000 } = {}) {
  const w = v.window;
  if (!w) return 'No app window is in front.';
  const where = `${w.app || 'unknown app'}${w.title && w.title !== w.app ? ` — ${w.title}` : ''}${v.surface ? ` (its open ${v.surface})` : ''}`;
  let rows = v.nodes.map((n) => (!v.full && n.added ? `new: ${row(n).trim()}` : !v.full ? `now: ${row(n).trim()}` : row(n)));
  if (query) rows = rows.filter((r) => r.toLowerCase().includes(String(query).toLowerCase()));
  if (!v.full && v.gone?.length) rows.push(`gone: ${v.gone.slice(0, 40).map((n) => `[${n}]`).join(' ')}${v.gone.length > 40 ? ' …' : ''}`);
  let text = v.full ? `Window: ${where} (${v.count} elements${v.truncated ? ', not all could be read' : ''})` : `Window: ${where}: ${rows.length ? 'what changed (other numbers stay the same)' : 'nothing changed'}`;
  if (v.full && v.page) rows.push("  (a web page: read and use it with Kriya's browser tool)");
  for (const [i, r] of rows.entries()) {
    if (text.length + r.length + 1 > maxChars) {
      text += `\n… ${rows.length - i} more rows (desktop_read with query to find one)`;
      break;
    }
    text += `\n${r}`;
  }
  return text;
}

/** The verbs of one Beta computer. link(m, op, args): one step, as Desktop.step; fail: DesktopError. */
export class BetaDesktop {
  constructor({ link, wrap, fail }) {
    Object.assign(this, { link, wrap, fail });
  }

  async step(m, op, args) {
    const r = await this.link(m, op, args);
    if (r?.ok !== false) return r ?? {};
    const no = (msg) => this.fail(r.code ?? 'error', msg);
    if (r.code === 'needs_approval') {
      const [kind, what] = String(r.error ?? '').split('|');
      throw no(askLine(kind, what, r.app));
    }
    if (r.code === 'locked') throw no(`${m.label}: the screen is locked. Only the user unlocks it: ask them (never type a password for them)`);
    if (r.code === 'password') throw no(`not done: ${r.error}. Kriya never reads or types those: ask the user to do it themselves`);
    if (r.code === 'stale') throw no(`not done: ${r.error}.${r.after ? ` Read again just now, choose from this:\n${await this.wrap(this.from(m, r.after), show(r.after))}` : ' desktop_read first'}`);
    throw no(clip(r.error ?? 'failed', 900));
  }

  from = (m, v) => `${m.label}'s screen (${v?.window?.app ?? 'desktop'})`;

  /** What we did, then what the window shows now. */
  async result(m, said, r) {
    const see = r.unsure
      ? ' It is not certain this went through: check below before doing it again.'
      : r.verified === false
        ? ' No effect was seen: check below, and do not simply repeat it.'
        : '';
    const now = r.after ? `\n${await this.wrap(this.from(m, r.after), show(r.after))}` : r.afterError ? ` The window could not be read afterwards (${clip(r.afterError, 160)}): desktop_read before the next step.` : '';
    return `${said}${see}${now}`;
  }

  async read(m, { query, max_chars }) {
    // A query looks through the whole window, not only through what changed.
    const v = await this.step(m, 'read', query ? { full: true } : {});
    return this.wrap(this.from(m, v), show(v, { query, maxChars: max_chars ?? 3000 }));
  }

  pick(target) {
    if (target == null || target === '') return {};
    const n = refNum(target);
    return n != null ? { id: n } : { name: String(target) };
  }

  async click(m, { target, x, y, what, button, clicks, approval_id }) {
    if (!target && (x != null || y != null) && !what) throw this.fail('bad_args', 'on this computer desktop_click takes "[3]" or an element\'s text (no x, y in the Beta)');
    const r = await this.step(m, 'click', { ...this.pick(target || what), ...(button ? { button } : {}), ...(clicks ? { clicks } : {}), ...(approval_id ? { approval_id } : {}) });
    return this.result(m, `clicked ${r.n ? `[${r.n}] ` : ''}${r.what ?? ''}.`, r);
  }

  async type(m, { text, table, into, replace, enter, approval_id }) {
    if (table == null && (typeof text !== 'string' || !text)) throw this.fail('bad_args', 'text');
    const r = await this.step(m, 'type', { ...(table != null ? { table } : { text }), ...this.pick(into), ...(typeof replace === 'boolean' ? { replace } : {}), ...(enter ? { enter: true } : {}), ...(approval_id ? { approval_id } : {}) });
    if (r.via === 'keys') return this.result(m, this.typedKeys(r), r);
    const how = { replace: ' (its text replaced)', caret: ' (added to its text)' }[r.mode] ?? '';
    const said = `typed ${r.chars ?? [...text].length} characters into ${r.n ? `[${r.n}] ` : ''}${r.what}${how}${r.enter ? ', then Enter' : ''}.${enter && !r.enter ? ' Enter was NOT pressed, because the text was not seen in the field.' : ''}`;
    return this.result(m, said, r);
  }

  /** Keys in a sheet: how many, and whether what is in the cells could be read back. */
  typedKeys(r) {
    if (r.cut) return `typed only ${r.chars} of ${r.total} keys into ${r.what}, then stopped: ${r.cut}. Look which cells are filled before you go on.`;
    return `typed ${r.chars} keys into ${r.what}.${r.readBack ? ' The window shows them.' : " This app does not tell what its cells hold, so this could not be checked: say so, don't type it again."}`;
  }

  /** {key} | {type, into?, replace?, enter?} | {table} | {click} | {scroll} → the server's step. */
  async steps(m, { steps, approval_id }) {
    if (!Array.isArray(steps) || !steps.length) throw this.fail('bad_args', 'steps: a list');
    const list = steps.map((s, i) => {
      const kinds = ['key', 'type', 'table', 'click', 'scroll'].filter((k) => s?.[k] != null);
      if (kinds.length !== 1) throw this.fail('bad_args', `step ${i + 1}: exactly one of key, type, table, click, scroll`);
      if (kinds[0] === 'key') return { op: 'key', args: { keys: s.key } };
      if (kinds[0] === 'click') return { op: 'click', args: this.pick(s.click) };
      if (kinds[0] === 'scroll') return { op: 'scroll', args: { dy: s.scroll } };
      return { op: 'type', args: { ...(kinds[0] === 'table' ? { table: s.table } : { text: s.type }), ...this.pick(s.into), ...(typeof s.replace === 'boolean' ? { replace: s.replace } : {}), ...(s.enter ? { enter: true } : {}) } };
    });
    const r = await this.step(m, 'steps', { steps: list, ...(approval_id ? { approval_id } : {}) });
    const n = r.done;
    const at = r.end?.after ? n : n + 1;
    const what = (i) => { const [k] = ['key', 'click'].filter((x) => steps[i - 1]?.[x]); return `step ${i}${k ? ` (${k} ${clip(steps[i - 1][k], 30)})` : ''}`; };
    let said = `${n === r.total ? `all ${n} steps done` : `${n} of ${r.total} steps done`}.`;
    if (r.end) {
      const { code, error, app } = r.end;
      const [kind, ask] = String(error ?? '').split('|');
      const why = code === 'needs_approval' ? askLine(kind, ask, app) : code === 'locked' ? 'the screen is locked: only the user unlocks it' : code === 'password' ? `${error}. Kriya never types those: ask the user to do it themselves` : error;
      said += r.end.after ? ` Stopped after ${what(at)}: ${why}.` : ` Stopped at ${what(at)}: ${why}${/[.!?]$/.test(why) ? '' : '.'}`;
      if (r.end.after && r.end.maybe) said += ` No effect of step ${at} was seen.`;
      if (n < r.total) said += r.end.maybe && !r.end.after ? ` Step ${at} may have happened in part: check below.` : ` Not done: step${n + 1 === r.total ? '' : 's'} ${n + 1 === r.total ? r.total : `${n + 1} to ${r.total}`}. Never repeat the steps that are done.`;
    }
    return this.result(m, said, { ...r, verified: true });
  }

  async key(m, { keys, approval_id }) {
    const r = await this.step(m, 'key', { keys, ...(approval_id ? { approval_id } : {}) });
    return this.result(m, `pressed ${r.keys ?? keys}.`, r);
  }

  async scroll(m, { dy, dx }) {
    const r = await this.step(m, 'scroll', { ...(dy != null ? { dy } : {}), ...(dx != null ? { dx } : {}) });
    return this.result(m, `scrolled ${r.dy ? (r.dy > 0 ? 'down' : 'up') : r.dx > 0 ? 'right' : 'left'}${r.via ? ` (${r.via})` : ''}.`, r);
  }

  async open(m, { app, url, file, new_version }) {
    const r = await this.step(m, 'open', { ...(app ? { app } : {}), ...(url ? { url } : {}), ...(file != null ? { file } : {}), ...(new_version != null ? { new_version } : {}) });
    if (file != null || new_version != null) return this.opened(m, r);
    return `${r.already ? `${r.opened} was already open: brought to the front` : `opened ${r.opened}`}. → desktop_read`;
  }

  /** What came of opening a document: where the file is now, its window, and what an older window may still hold. */
  async opened(m, r) {
    const WHY = { open: 'it is still open in an app, so it was not written over', changed: 'someone else changed the first one, so that was left as it is', unknown: 'the first one was not opened by you before, so it was left as it is' };
    const said = [
      r.kept ? `saved as ${r.file} (${WHY[r.kept]}): this is the file to change next time.` : '',
      r.outdated
        ? `NOT shown again: ${r.app} brought back the window it already had, and it may still show the old content. Write the new content to a file with another name and call desktop_open({file, new_version}).`
        : r.seen
          ? `${r.already ? 'already open, now in front' : 'opened'}: ${r.file} in ${r.app}.`
          : `${r.file} was handed over, and a new window came up in ${r.app}, but its title does not name the file: check below.`,
      r.after && (r.after.surface || r.after.window?.title !== r.window) ? 'Something is in front of it first (below): the content may only show once that is answered.' : '',
      r.older?.length ? `${r.older.length === 1 ? 'An older window is' : `${r.older.length} older windows are`} still open and out of date${r.older.some((w) => w.unsaved) ? ', WITH UNSAVED CHANGES' : ''}: tell the user. Don't close ${r.older.length === 1 ? 'it' : 'them'} without their yes: their own changes may be in there.` : '',
    ].filter(Boolean).join(' ');
    return this.result(m, said, { ...r, verified: true });
  }

  async windows(m) {
    const r = await this.step(m, 'windows', {});
    const ws = (r.windows ?? []).map((w) => `${w.active ? '▶ ' : '  '}${clip(w.app, 60)}${w.title && w.title !== w.app ? ` — ${clip(w.title, 100)}` : ''}`);
    return this.wrap(`${m.label}'s window list`, ws.length ? `${ws.length} windows on ${m.label} (▶ in front):\n${ws.join('\n')}` : `no app windows on ${m.label}`);
  }

  async focus(m, { name }) {
    const r = await this.step(m, 'focus', { name });
    return r.verified ? `“${clip(name, 40)}” is in front now. → desktop_read` : `asked for “${clip(name, 40)}”, but it does not show as the window in front. → desktop_windows`;
  }

  async status(r) {
    const access = r.access === 'granted' ? '' : r.access === 'denied' ? ', not allowed by this computer yet (Settings → Devices → Machines → Companion (Beta))' : '';
    return `This computer’s apps (Beta)${access}${r.driving ? ', the agent is driving' : ''}${r.handback ? `, the user took control (${r.handback})` : ''}${r.helper?.locked ? ', locked' : ''}`;
  }
}
