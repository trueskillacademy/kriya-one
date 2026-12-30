// MAIL1 Settings → Sign-ins → Email: the mail accounts the assistant may use (server/mailaccounts.ts, /api/one/mail).
// Add a Gmail (address + app password, checked before it is kept), Outlook.com or Microsoft 365 (Microsoft's own page:
// back here by itself on this computer, else a code to type there); sign in again; remove. Without a Microsoft client
// ID the Microsoft part says "not set up yet" and has no button. No token or password ever comes back to this page.
import { confirm } from '../../kit/kit.js';
import { patch } from '../../kit/live.js';
import { api } from '../core.js';
import { reload } from '../state.js';
import { authLink, busy, copyBtn, every, h, live, msg, pill, pwEye, say } from '../ui.js';

const time = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const MS = { outlook: 'Outlook.com', m365: 'Microsoft 365' };

export function mailCard() {
  const $card = h('section', { class: 'card', id: 'mail' });
  const $m = msg();
  let v = null; // the server's view
  let form = null; // {again, email, el}: the Gmail form (its element is kept: what is typed stays)
  let failed = '';

  const take = (next) => {
    const had = v;
    if (JSON.stringify(next) === JSON.stringify(v)) return;
    v = next;
    draw();
    if (!had) return;
    // A sign-in at Microsoft finished: say so, and let the rest of Settings see the account.
    if (had.pending && !v.pending && !v.error) say($m, 'Signed in. Your assistant can use this account now.', 'ok');
    if (had.accounts.length !== v.accounts.length) void reload().catch(() => {});
  };
  const refresh = () => api('/api/one/mail').then(take, (e) => v || ((failed = e.message), draw()));
  const run = (btn, what, body, ok) =>
    busy(btn, async () => {
      say($m, '');
      try {
        take(await api(`/api/one/mail/${what}`, body));
        if (ok) say($m, ok, 'ok');
        return true;
      } catch (e) {
        say($m, e.message, 'err');
        return false;
      }
    });
  const b = (act, label, onclick, cls = 'small-btn') => h('button', { type: 'button', class: cls, 'data-act': act, onclick: (e) => onclick(e.currentTarget) }, label);

  const openForm = (again = null) => {
    const $email = h('input', { type: 'text', inputmode: 'email', name: 'email', required: true, autocomplete: 'off', spellcheck: 'false', placeholder: 'you@gmail.com', value: again?.address ?? '', readonly: again ? true : undefined });
    const $pw = h('input', { type: 'password', name: 'password', required: true, autocomplete: 'off', spellcheck: 'false' });
    const el = h('form', { class: 'pairbox', 'data-key': 'gmail', onsubmit: async (e) => {
      e.preventDefault();
      const ok = await run(el.querySelector('[data-act=gmail-save]'), 'gmail', { email: $email.value, password: $pw.value, ...(again ? { again: again.id } : {}) }, 'Added. Your assistant asks you once before it uses it.');
      if (ok) (form = null), draw();
    } },
      h('b', {}, again ? `Sign in again: ${again.address}` : 'Add Gmail'),
      h('ol', { class: 'small' },
        h('li', {}, 'Turn on 2-Step Verification for your Google account.'),
        h('li', {}, 'Make an app password: ', h('a', { href: 'https://myaccount.google.com/apppasswords', target: '_blank', rel: 'noopener noreferrer' }, 'myaccount.google.com/apppasswords'), '.'),
        h('li', {}, 'Paste its 16 letters here.')),
      h('label', {}, 'Gmail address', $email),
      h('label', {}, 'App password', pwEye($pw)),
      h('p', { class: 'muted small' }, 'Kriya checks it with Gmail, then keeps it in your Vault. The assistant never sees it.'),
      h('div', { class: 'row' }, h('button', { type: 'submit', class: 'primary', 'data-act': 'gmail-save' }, again ? 'Save' : 'Add'), b('gmail-close', 'Cancel', () => ((form = null), draw()), 'link')));
    form = { el };
    draw();
    (again ? $pw : $email).focus();
  };
  const microsoft = (btn, provider, more = {}) => ((form = null), run(btn, 'microsoft', { provider, ...more }));

  const remove = async (btn, a) => {
    const message = a.first
      ? 'Your assistant stops using it. Its app password stays where you keep it, and you can use the account again here.'
      : 'Your assistant stops using it and its sign-in is deleted from this computer. Your mail stays where it is.';
    if (!(await confirm({ title: `Remove ${a.address || a.name}?`, message, ok: 'Remove', danger: true }))) return;
    await run(btn, 'remove', { id: a.id }, 'Removed.');
  };
  const row = (a) =>
    h('li', { class: 'mail-acc', 'data-account': a.id, 'data-key': a.id },
      h('span', { class: 'ma-who' }, h('b', {}, a.address || a.name), h('span', { class: 'muted small' }, `${a.name}${a.how === 'vault' ? ` · app password in your Vault${a.first && a.entry ? ` (${a.entry})` : ''}` : a.how === 'secrets' ? ' · from this assistant’s settings' : ''}`)),
      pill(a.state === 'ok' ? 'ok' : 'warn', a.state === 'ok' ? 'Connected' : 'Signed out'),
      h('span', { class: 'ma-acts' },
        a.first || (a.how === 'microsoft' && !v.microsoft.ready) ? null : b('again', 'Sign in again', (btn) => (a.provider === 'gmail' ? openForm(a) : microsoft(btn, a.provider, { again: a.id })), `k-btn k-btn--sm${a.state === 'ok' ? '' : ' k-btn--primary'}`),
        b('remove', 'Remove', (btn) => remove(btn, a), 'k-btn k-btn--sm k-btn--danger-quiet')));

  const waiting = (p) =>
    h('div', { class: 'pairbox', 'data-key': `pending-${p.userCode ?? 'page'}`, 'data-pending': p.provider },
      h('b', {}, `Sign in to ${MS[p.provider]}`),
      p.userCode
        ? h('ol', { class: 'small' },
            h('li', {}, 'Copy this code:', h('div', { class: 'row' }, h('p', { class: 'devcode', 'aria-label': 'One-time code' }, p.userCode), copyBtn(p.userCode, 'Copy'))),
            h('li', {}, 'Open Microsoft’s page, on this or any other device, and type it there:', h('div', { class: 'row' }, authLink(p.verificationUri, h('button', { type: 'button', class: 'primary' }, 'Open Microsoft'), { 'data-link': '' }))))
        : h('div', { class: 'row' }, authLink(p.url, h('button', { type: 'button', class: 'primary' }, 'Open Microsoft'), { 'data-link': '' }), b('code', 'Use a code instead', (btn) => run(btn, 'microsoft', { provider: p.provider, code: true, ...(p.again ? { again: p.again } : {}) }), 'link')),
      h('p', { class: 'muted small' }, `This page sees the sign-in finish by itself. It is open until ${time(p.expiresAt)}.`),
      h('div', { class: 'row' }, b('cancel', 'Cancel', (btn) => run(btn, 'cancel', {}), 'link')));

  const admin = () =>
    h('details', { 'data-key': 'admin', open: v.error ? true : undefined },
      h('summary', {}, 'Does your company’s administrator have to agree?'),
      h('p', { class: 'small' }, 'Send them this. When they have agreed, sign in again.'),
      h('textarea', { rows: '9', readonly: true, 'aria-label': 'Text for your administrator' }, v.admin.text),
      h('div', { class: 'row' }, copyBtn(v.admin.text, 'Copy the text')));

  const draw = () => {
    const body = !v
      ? [h('p', { class: failed ? 'msg err' : 'muted small', 'data-key': 'load' }, failed || 'Loading…')]
      : [
          v.accounts.length
            ? h('ul', { class: 'mail-list', 'aria-label': 'Email accounts', 'data-key': 'list' }, v.accounts.map(row))
            : h('p', { class: 'muted', 'data-key': 'none' }, 'No account yet.'),
          v.off ? h('p', { class: 'small', 'data-key': 'off' }, 'The Gmail you set up earlier is off. ', b('use-again', 'Use it again', (btn) => run(btn, 'use-again', {}, 'Your assistant can use it again.'), 'link')) : null,
          v.error ? h('p', { class: 'msg err', role: 'alert', 'data-key': 'error' }, v.error) : null,
          v.pending ? waiting(v.pending) : null,
          v.admin ? admin() : null,
          form?.el ?? null,
          v.pending || form
            ? null
            : h('div', { class: 'row', 'data-key': 'add' },
                b('add-gmail', 'Add Gmail', () => openForm()),
                v.microsoft.ready ? b('add-outlook', 'Add Outlook.com', (btn) => microsoft(btn, 'outlook')) : null,
                v.microsoft.ready ? b('add-m365', 'Add Microsoft 365', (btn) => microsoft(btn, 'm365')) : null),
          v.microsoft.ready ? null : h('p', { class: 'muted small', 'data-key': 'notready', 'data-ms': 'off' }, 'Outlook and Microsoft 365 accounts can’t be used yet.'),
        ];
    patch($card, [
      h('h2', { 'data-key': 'h' }, 'Email'),
      h('p', { class: 'muted small', 'data-key': 'about' }, 'Your assistant can read these mailboxes and write drafts. It asks you before it sends anything, and says from which account.'),
      ...body.filter(Boolean),
      $m,
    ]);
  };
  draw();
  void refresh();
  let round = 0;
  every($card, 2000, () => (v?.pending || ++round % 8 === 0 ? refresh() : null));
  return live($card, refresh);
}
