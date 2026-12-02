// Kriya One → Settings → Security & logins: the password, and the secrets for tools and the assistant's shell.
import { confirm } from '../../kit/kit.js';
import { api } from '../core.js';
import { reload, render, S } from '../state.js';
import { busy, h, msg, pwEye, say } from '../ui.js';

export function passwordChange() {
  const $cur = h('input', { type: 'password', autocomplete: 'current-password', 'aria-label': 'Current password' });
  const $pw = h('input', { type: 'password', autocomplete: 'new-password', minlength: '8', 'aria-label': 'New password' });
  const $m = msg();
  const $go = h('button', { type: 'submit' }, 'Change password');
  return h(
    'form',
    { class: 'card', onsubmit: (e) => (e.preventDefault(), busy($go, async () => { try { await api('/api/one/password', { current: $cur.value, password: $pw.value }); $cur.value = $pw.value = ''; say($m, 'Changed. Other browsers are signed out.', 'ok'); } catch (err) { say($m, err.message, 'err'); } })) },
    h('h2', {}, 'Password'),
    h('div', { class: 'grid2' }, h('label', {}, 'Current password', pwEye($cur)), h('label', {}, 'New password', pwEye($pw))),
    h('div', { class: 'row' }, $go),
    $m,
  );
}

export function secretsCard() {
  const $n = h('input', { placeholder: 'GH_TOKEN', 'aria-label': 'Secret name', autocomplete: 'off' });
  const $v = h('input', { type: 'password', placeholder: 'value', 'aria-label': 'Secret value', autocomplete: 'off' });
  const $m = msg();
  const $add = h('button', { type: 'submit' }, 'Save secret');
  const remove = async (n, btn) => {
    if (!(await confirm({ title: `Remove the secret ${n}?`, message: 'Tools and the assistant’s shell lose it at once. Its value can’t be shown or brought back: to add it again you type it again.', ok: 'Remove', danger: true }))) return;
    await busy(btn, async () => {
      try {
        await api('/api/one/secrets', { name: n }, 'DELETE');
        await reload();
        render();
        say($m, `Removed ${n}.`, 'ok');
      } catch (err) {
        say($m, err.message, 'err');
      }
    });
  };
  return h(
    'form',
    { class: 'card', onsubmit: (e) => (e.preventDefault(), busy($add, async () => { try { const name = $n.value.trim(); await api('/api/one/secrets', { name, value: $v.value }, 'PUT'); $n.value = $v.value = ''; await reload(); render(); say($m, `Saved ${name}. Its value is never shown again.`, 'ok'); } catch (err) { say($m, err.message, 'err'); } })) },
    h('h2', {}, 'Secrets'),
    h('p', { class: 'muted small' }, 'For tools and the assistant’s shell (e.g. GH_TOKEN for git and gh). Values are never shown again, and never reach the assistant’s chat.'),
    S.secrets.length ? h('ul', { class: 'list' }, S.secrets.map((n) => h('li', { 'data-key': n }, h('code', {}, n), h('button', { type: 'button', class: 'danger', 'data-act': 'remove-secret', onclick: (e) => remove(n, e.currentTarget) }, 'Remove')))) : h('p', { class: 'muted small' }, 'No secrets yet.'),
    h('div', { class: 'grid2' }, $n, $v),
    h('div', { class: 'row' }, $add),
    $m,
  );
}
