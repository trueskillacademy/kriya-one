// Kriya One → Settings → Security & logins: the Vault and One-time codes (server/onevault.ts).
import { confirm } from '../../kit/kit.js';
import { api } from '../core.js';
import { patch } from '../../kit/live.js';
import { byDate, byText, plural } from '../lists.js';
import { listPage, summaryRow } from '../manage.js';
import { listHref } from '../routes.js';
import { modeOf } from '../state.js';
import { busy, h, live, msg, say } from '../ui.js';

// A row of a form that is drawn again in place (web/kit/live.js): one key per object, so a row stays the node of its
// own field or rule when another one is added or removed (and what is typed in it stays with it).
const rowKeys = new WeakMap();
let rowKey = 0;
const keyFor = (o) => rowKeys.get(o) ?? (rowKeys.set(o, `r${++rowKey}`), rowKeys.get(o));

// The browser vault (server/onevault.ts): logins and details the assistant's browser types for the user without the
// assistant seeing them. Values go in and never come back: a saved one shows as "saved"; to change it, type a new one.
// What the card and the page of all logins share: the entries and their uses, "+ New entry" and the form ($top).
// `changed()`: something was saved, or the form opened or closed. `limit`: how many uses to read.
function vaultParts(changed, limit) {
  const $top = h('div', { class: 'vtop' });
  let entries = null;
  let uses = [];
  let editing = null; // {id?, name, domains, fields: [{label, was?, value, saved, type, shown}]}
  let $form = null; // the form of `editing`: made once per edit, so a redraw (new uses, another card's save) keeps it as it is
  let shown = ''; // what the lists show now (JSON): the same data again draws nothing
  const $m = msg();
  const edit = (f) => ((editing = f), ($form = f ? form() : null));
  const blank = () => ({ name: '', domains: '', fields: [{ label: 'Username', value: '', saved: false }, { label: 'Password', value: '', saved: false }] });

  /** The entries and their uses from the server. True: they differ from what is shown. */
  async function load() {
    [entries, uses] = await Promise.all([api('/api/one/vault').then((r) => r.entries), api(`/api/one/vault/audit?limit=${limit}`).then((r) => r.entries).catch(() => [])]);
    const now = JSON.stringify([entries, uses]);
    const changed = now !== shown;
    shown = now;
    return changed;
  }
  const entry = (e) => entries.find((x) => x.id === e.id) ?? e; // a kept row's buttons act on the entry as it is now

  async function save() {
    const f = editing;
    const body = { name: f.name, domains: f.domains, fields: f.fields.map((x) => ({ label: x.label.trim(), ...(x.was && x.was !== x.label.trim() ? { was: x.was } : {}), ...(x.type ? { type: x.type } : {}), ...(x.value ? { value: x.value } : {}) })) };
    try {
      if (f.id) await api(`/api/one/vault/${f.id}`, body, 'PUT');
      else await api('/api/one/vault', body);
      const name = f.name;
      edit(null);
      await load();
      draw();
      back(f.id);
      say($m, `Saved ${name}: the values are encrypted and never shown again.`, 'ok');
    } catch (err) {
      say($m, err.message, 'err');
    }
  }

  async function remove(e, btn) {
    if (!(await confirm({ title: `Delete ${e.name}?`, message: 'The assistant can no longer type it anywhere. This can’t be undone.', ok: 'Delete', danger: true }))) return;
    await busy(btn, async () => {
      try {
        await api(`/api/one/vault/${e.id}`, undefined, 'DELETE');
        if (editing?.id === e.id) edit(null);
        await load();
        draw();
        say($m, `Deleted ${e.name}.`, 'ok');
      } catch (err) {
        say($m, err.message, 'err');
      }
    });
  }

  function valueInput(x) {
    const $in = h('input', { type: x.shown ? 'text' : 'password', name: 'field-value', 'aria-label': `Value of ${x.label || 'the field'}`, autocomplete: 'new-password', spellcheck: 'false', placeholder: x.saved ? '•••••• saved' : x.type === 'totp' ? 'the key or otpauth:// link' : 'value', value: x.value, oninput: (e) => (x.value = e.target.value) });
    const $eye = h('button', { type: 'button', class: 'eye', 'aria-pressed': String(!!x.shown), title: 'Show or hide what you type', onclick: () => ((x.shown = !x.shown), ($in.type = x.shown ? 'text' : 'password'), ($eye.textContent = x.shown ? 'Hide' : 'Show'), $eye.setAttribute('aria-pressed', String(x.shown))) }, x.shown ? 'Hide' : 'Show');
    // One unit (web/kit/live.js): the eye and its field stay together, or are replaced together.
    return h('div', { class: 'secret', 'data-unit': '' }, $in, $eye);
  }

  function form() {
    const f = editing;
    const rows = h('div', { class: 'vfields' });
    const drawRows = () =>
      patch(
        rows,
        f.fields.map((x) =>
          h('div', { class: 'vfield', 'data-key': keyFor(x) },
            h('input', { name: 'field-label', 'aria-label': 'Field name', placeholder: 'Field, e.g. PAN', maxlength: '40', value: x.label, oninput: (e) => (x.label = e.target.value) }),
            valueInput(x),
            h('select', { name: 'field-type', 'aria-label': 'Kind of value', title: 'An authenticator holds the key under a site’s 2-step QR code: the assistant gets only its current 6-digit code', onchange: (e) => ((x.type = e.target.value || undefined), (x.saved = false), drawRows()) },
              h('option', { value: '', selected: !x.type }, 'Value'), h('option', { value: 'totp', selected: x.type === 'totp' }, 'Authenticator')),
            h('button', { type: 'button', class: 'x', title: 'Remove this field', 'aria-label': `Remove the field ${x.label}`, onclick: () => (f.fields.splice(f.fields.indexOf(x), 1), drawRows()) }, '✕'),
          ),
        ),
      );
    drawRows();
    return h('div', { class: 'vform', 'data-form': f.id ? 'edit' : 'new', 'data-key': 'vault-form' },
      h('h3', {}, f.id ? `Edit ${f.name}` : 'New entry'),
      h('label', {}, 'Name', h('input', { name: 'name', placeholder: 'e.g. Income Tax portal', maxlength: '60', value: f.name, oninput: (e) => (f.name = e.target.value) })),
      h('label', {}, 'Sites', h('input', { name: 'domains', placeholder: 'e.g. incometax.gov.in (comma-separated)', value: f.domains, oninput: (e) => (f.domains = e.target.value) }), h('span', { class: 'muted small' }, 'It is only ever typed into pages on these sites (or their subdomains).')),
      h('div', { class: 'vlabel' }, 'Fields'),
      rows,
      h('div', { class: 'row' }, h('button', { type: 'button', name: 'add-field', onclick: () => (f.fields.push({ label: '', value: '', saved: false }), drawRows()) }, '+ Field')),
      h('p', { class: 'muted small' }, 'Values are encrypted on this machine and never shown again; to change one, type the new value. An Authenticator field holds a 2-step secret (the key, or the otpauth:// link of the QR code): the assistant gets only its current code, while One-time codes → Authenticator codes is on.'),
      h('div', { class: 'row' }, h('button', { type: 'button', class: 'primary', name: 'save-entry', onclick: (e) => busy(e.currentTarget, save) }, 'Save'), h('button', { type: 'button', name: 'cancel-entry', onclick: () => (edit(null), draw(), back(f.id)) }, 'Cancel')),
    );
  }

  // The form is gone: the keyboard goes on where it was opened.
  const back = (id) => $top.closest('.card')?.querySelector(id ? `[data-key="${id}"] [name=edit]` : '[name=new-entry]')?.focus({ preventScroll: !id });

  const ago = (iso) => {
    const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
    return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : new Date(iso).toLocaleDateString();
  };

  function row(e) {
    return h('li', { class: 'ventry', 'data-key': e.id, 'data-entry': e.name },
      h('div', { class: 'vmain' },
        h('b', {}, e.name),
        h('span', { class: 'muted small' }, e.domains.join(', ')),
        h('span', { class: 'vpills' }, e.fields.map((f) => h('span', { class: 'pill' }, f.label, ' ', h('span', { class: 'muted' }, f.type === 'totp' ? 'authenticator' : '••••••')))),
      ),
      h('span', { class: 'row' },
        h('button', { type: 'button', name: 'edit', 'aria-label': `Edit ${e.name}`, onclick: () => {
          const c = entry(e);
          edit({ id: c.id, name: c.name, domains: c.domains.join(', '), fields: c.fields.map((f) => ({ label: f.label, was: f.label, value: '', saved: true, type: f.type })) });
          say($m, '');
          draw();
          $form.scrollIntoView({ block: 'center' });
          $form.querySelector('[name=name]').focus({ preventScroll: true });
        } }, 'Edit'),
        h('button', { type: 'button', name: 'delete', class: 'danger', 'aria-label': `Delete ${e.name}`, onclick: (ev) => remove(entry(e), ev.currentTarget) }, 'Delete'),
      ),
    );
  }

  const use = (u) => h('li', { class: 'small' }, h('span', {}, h('b', {}, `${u.entryName ?? '?'}${u.field ? ` · ${u.field}` : ''}`), ' ', h('span', { class: 'muted' }, u.kind === 'settings' ? 'by you' : `${u.session || 'the assistant'} on ${u.host || '—'}`)), h('span', { class: refused(u) ? 'bad' : 'muted', title: u.ts }, `${u.result} · ${ago(u.ts)}`));

  // In place (web/kit/live.js): only what differs changes; the open form and the message line stay the nodes they are.
  function draw() {
    patch($top, [editing ? $form : h('div', { class: 'row', 'data-key': 'vault-new' }, h('button', { type: 'button', class: 'primary', name: 'new-entry', onclick: () => (edit(blank()), say($m, ''), draw(), $form.querySelector('[name=name]').focus()) }, '+ New entry'))]);
    changed();
  }
  return { $m, $top, load, draw, row, use, entries: () => entries, uses: () => uses };
}
const refused = (u) => /^refused|^not/.test(u.result);
const WEEK = 7 * 86_400_000;

export function vaultCard() {
  const box = h('div', { class: 'card', id: 'vault' });
  const $list = h('div', {});
  const V = vaultParts(() => {
    const [n, uses] = [V.entries().length, V.uses()];
    const week = uses.filter((u) => u.kind !== 'settings' && !refused(u) && Date.now() - Date.parse(u.ts) < WEEK).length;
    patch($list, [
      n
        ? summaryRow({ key: 'vault', count: plural(n, 'login'), facts: [week ? { text: `used ${week >= 100 ? 'over 100 times' : week === 1 ? 'once' : `${week} times`} this week` } : null], label: 'Manage logins' })
        : summaryRow({ key: 'vault', count: 'Nothing saved yet.', label: 'Open logins' }),
      h('details', { class: 'uses' },
        h('summary', {}, 'Recent uses'),
        uses.length
          ? [h('ul', { class: 'list' }, uses.slice(0, 10).map(V.use)), h('p', { class: 'small' }, h('a', { href: `${listHref('vault', modeOf())}?view=uses` }, 'All uses'))]
          : h('p', { class: 'muted small' }, 'No uses yet.')),
    ]);
  }, 100);

  let ready = false;
  // Another card saved, or the page asks for a repaint: the numbers again, and only if they changed.
  const refresh = async () => {
    try {
      if (!(await V.load()) && ready) return;
      V.draw();
      if (!ready) box.replaceChildren(h('h2', {}, 'Vault'), h('p', { class: 'muted small' }, 'Logins and other confidential details the assistant’s browser types into a web page for you, without the assistant ever seeing them. The first use in a conversation asks you, and every use is logged below.'), V.$top, V.$m, $list);
      ready = true;
    } catch (err) {
      if (!ready) patch(box, [h('h2', {}, 'Vault'), h('p', { class: 'msg err' }, err.message)]);
    }
  };
  box.append(h('h2', {}, 'Vault'), h('p', { class: 'muted small' }, 'Loading…'));
  refresh();
  return live(box, refresh);
}

/** All saved logins, and every use of them (#settings/…/vault/all, ?view=uses). */
export function vaultPage() {
  let page = null;
  const V = vaultParts(() => page?.draw(), 2000);
  page = listPage({
    key: 'vault', back: 'About saved logins', $m: V.$m, top: V.$top,
    refresh: async () => {
      const changed = await V.load();
      if (changed) V.draw();
      return changed;
    },
    views: [
      {
        id: '', label: 'Logins', one: 'login', many: 'logins', items: V.entries, row: V.row,
        search: 'Search by name or site',
        text: (e) => [e.name, ...e.domains, ...e.fields.map((f) => f.label)], // never a value: the page has none
        sorts: [{ id: 'name', label: 'Name', cmp: byText((e) => e.name) }, { id: 'used', label: 'Last used', cmp: byDate((e) => V.uses().find((u) => u.entry === e.id && u.kind !== 'settings')?.ts) }],
        empty: { title: 'Nothing saved yet.', text: 'Add a login with “+ New entry”: Kriya’s browser types it for you and never sees it.' },
      },
      {
        id: 'uses', label: 'Uses', one: 'use', many: 'uses', items: () => V.entries() && V.uses(), row: V.use,
        text: (u) => [u.entryName, u.field, u.host, u.session, u.result, u.kind === 'settings' ? 'by you' : null],
        filters: [{ id: 'refused', label: 'Refused', test: refused }, { id: 'you', label: 'Changed by you', test: (u) => u.kind === 'settings' }],
        empty: { title: 'No uses yet.', text: 'Every time a login is typed, refused or changed, it is noted here.' },
      },
    ],
  });
  V.draw();
  return page;
}

// One-time codes (server/onevault.ts): where the assistant's browser may get a code by itself. All off by default.
export function otpCard() {
  const box = h('div', { class: 'card', id: 'codes' });
  let s = null;
  let base = ''; // the settings as the server last gave them (JSON): what differs from it here is not saved yet
  const $m = msg();
  const toggle = (name, on, set) => h('label', { class: 'switch' }, h('input', { type: 'checkbox', name, checked: on, onchange: (e) => set(e.target.checked) }), h('span', {}, on ? 'On' : 'Off'));

  function rules() {
    const list = s.email.rules;
    return h('div', { class: 'vfields' },
      list.length
        ? list.map((r) =>
            h('div', { class: 'vfield otp', 'data-key': keyFor(r) },
              h('input', { name: 'site', 'aria-label': 'Site', placeholder: 'site, e.g. bank.example', value: r.site, oninput: (e) => (r.site = e.target.value.trim()) }),
              h('input', { name: 'sender', 'aria-label': 'Sender', placeholder: 'sender, e.g. otp@bank.example', value: r.sender, oninput: (e) => (r.sender = e.target.value.trim()) }),
              h('select', { name: 'kind', 'aria-label': 'Code or link', onchange: (e) => (r.kind = e.target.value) }, h('option', { value: 'code', selected: r.kind !== 'link' }, 'Code'), h('option', { value: 'link', selected: r.kind === 'link' }, 'Link')),
              h('button', { type: 'button', class: 'x', 'aria-label': 'Remove this site', title: 'Remove this site', onclick: () => (s.email.rules.splice(s.email.rules.indexOf(r), 1), draw()) }, '✕'),
            ))
        : h('p', { class: 'muted small' }, 'No sites yet.'),
      h('div', { class: 'row' }, h('button', { type: 'button', name: 'add-email', onclick: () => (s.email.rules.push({ site: '', sender: '', kind: 'code' }), draw()) }, '+ Site')),
    );
  }

  // Made once: the handlers of a card drawn in place stay, so Save reads the settings as they are when it is pressed.
  const $save = h('button', { type: 'button', class: 'primary', name: 'save-otp', onclick: () => busy($save, async () => {
    try {
      s = (await api('/api/one/otp', s, 'PUT')).settings;
      base = JSON.stringify(s);
      draw();
      say($m, 'Saved.', 'ok');
    } catch (err) {
      say($m, err.message, 'err');
    }
  }) }, 'Save');
  const $saveRow = h('div', { class: 'row' }, $save);

  // In place (web/kit/live.js): a switch keeps the focus, a site's row what is typed in it.
  function draw() {
    patch(box, [
      h('h2', {}, 'One-time codes'),
      h('p', { class: 'muted small' }, 'Let the assistant’s browser get a one-time code by itself, for the sites you list. The code goes from the message straight into the page: the assistant only hears “filled the code from the email from …”. The first use for a site in a conversation still asks you, and every use is in the Vault’s recent uses.'),
      h('h3', {}, 'From email'),
      toggle('email', s.email.on, (v) => ((s.email.on = v), draw())),
      h('p', { class: 'muted small' }, 'The browser reads the newest mail from the sender you name, in the Gmail it is signed in to (sign in once through the live view). “Link” opens a verification link from that mail instead, only on that site.'),
      rules(),
      h('h3', {}, 'Authenticator codes'),
      toggle('totp', s.totp.on, (v) => ((s.totp.on = v), draw())),
      h('p', { class: 'muted small' }, 'Vault fields of the kind “Authenticator”: the assistant gets the current code, for that entry’s sites only, never the secret.'),
      h('h3', {}, 'From SMS'),
      h('p', { class: 'note' }, 'Not in Kriya One yet: SMS codes come through the Kriya phone app, which Kriya One doesn’t pair yet. When a site sends an SMS, the assistant hands the page to you (you get a notice and type it in the live view).'),
      $saveRow,
      $m,
    ]);
  }

  // The settings from the server: at first, and when the page asks for a repaint. What is changed here and not saved
  // yet stays as it is.
  const refresh = async () => {
    try {
      const r = await api('/api/one/otp');
      const now = JSON.stringify(r.settings);
      if (s && (now === base || JSON.stringify(s) !== base)) return;
      s = r.settings;
      base = now;
      draw();
    } catch (err) {
      if (!s) patch(box, [h('h2', {}, 'One-time codes'), h('p', { class: 'msg err' }, err.message)]);
    }
  };
  box.append(h('h2', {}, 'One-time codes'), h('p', { class: 'muted small' }, 'Loading…'));
  refresh();
  return live(box, refresh);
}
