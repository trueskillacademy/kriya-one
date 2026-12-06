// Kriya One → Settings → Security & logins: the password, and the secrets for tools and the assistant's shell.
import { chip, confirm } from '../../kit/kit.js';
import { api } from '../core.js';
import { reload, render, S } from '../state.js';
import { busy, h, msg, pwEye, say } from '../ui.js';
import { filesState } from './filestate.js';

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
  // SEC1: the command jail clears every secret for commands unless the user lets them use it (server/secretpass.ts).
  const passToCommands = async (n, input) => {
    const on = input.checked;
    input.disabled = true;
    try {
      const r = await api('/api/one/secrets/commands', { name: n, on });
      S.secretsForCommands = r.secretsForCommands;
      say($m, on ? `Commands the assistant runs can now use ${n} (from their next start).` : `Commands no longer get ${n}.`, 'ok');
    } catch (err) {
      input.checked = !on;
      say($m, err.message, 'err');
    } finally {
      input.disabled = false;
    }
  };
  return h(
    'form',
    { class: 'card', onsubmit: (e) => (e.preventDefault(), busy($add, async () => { try { const name = $n.value.trim(); await api('/api/one/secrets', { name, value: $v.value }, 'PUT'); $n.value = $v.value = ''; await reload(); render(); say($m, `Saved ${name}. Its value is never shown again.`, 'ok'); } catch (err) { say($m, err.message, 'err'); } })) },
    h('h2', {}, 'Secrets'),
    h('p', { class: 'muted small' }, 'For tools (e.g. GH_TOKEN for git and gh). Values are never shown again, and never reach the assistant’s chat. Commands the assistant runs (git push, npm publish…) get one only when you tick “Commands may use this” for it; only you can, here.'),
    S.secrets.length
      ? h(
          'ul',
          { class: 'list' },
          S.secrets.map((n) =>
            h(
              'li',
              { 'data-key': n },
              h('code', {}, n),
              h('label', { class: 'small', style: 'display:inline-flex;gap:6px;align-items:center;margin-inline-start:auto' }, h('input', { type: 'checkbox', 'data-act': 'secret-commands', checked: (S.secretsForCommands ?? []).includes(n), onchange: (e) => passToCommands(n, e.currentTarget) }), 'Commands may use this'),
              h('button', { type: 'button', class: 'danger', 'data-act': 'remove-secret', onclick: (e) => remove(n, e.currentTarget) }, 'Remove'),
            ),
          ),
        )
      : h('p', { class: 'muted small' }, 'No secrets yet.'),
    h('div', { class: 'grid2' }, $n, $v),
    h('div', { class: 'row' }, $add),
    $m,
  );
}

/** SEC1: what the command jail says (server/jail.ts jailStatus): on (green), off on purpose or unavailable (red). */
export function jailState(j) {
  if (!j || !j.wanted) return { state: 'off', label: 'Command jail: off', tone: 'down', line: j?.reason ? `Off: ${j.reason}.` : 'Off.' };
  if (!j.on) return { state: 'unavailable', label: 'Command jail: unavailable', tone: 'down', line: `Unavailable: ${j.reason || 'this kernel can’t jail commands'}. Commands the assistant runs can read the engines’ sign-ins.` };
  return { state: 'on', label: j.network ? 'Command jail: on' : 'Command jail: on (network open)', tone: j.network ? 'ok' : 'warn', line: j.reason || `Landlock ABI ${j.abi}: sign-ins, Kriya’s state, keys and the browser profile hidden; settings, hooks and memory read-only; network through the allow-list.` };
}

export function jailCard() {
  const s = jailState(S.jail);
  const f = filesState(S.jail?.files);
  return h(
    'div',
    { class: 'card', 'data-jail': s.state },
    h('h2', {}, 'Command jail'),
    h('p', {}, h('span', { 'data-jail-badge': s.state }, chip(s.label, s.tone, { dot: true }))),
    h('p', { class: 'muted small' }, s.line),
    ...(f ? [h('p', { 'data-files': f.state }, chip(f.label, f.tone, { dot: true })), h('p', { class: 'muted small' }, f.line)] : []),
    h('p', { class: 'muted small' }, 'Every command the assistant and its workers run (npm install, scripts, builds) runs jailed: it can write only its job folder, /shared and temporary files. The engines themselves still sign in and refresh as before.'),
    h('p', { class: 'muted small', 'data-jail-not': '' }, 'The VS Code terminal and its tasks run jailed too (0.4.14). Not jailed: VS Code itself and its extensions, programs you start under its debugger (only in a folder you trusted), and Kriya’s bundled tools.'),
    jailNetPart(S.jailNet, s.state),
  );
}

/** JAIL-NET (server/jailnet.ts): the hosts commands may reach, by where each comes from, and the user's extra hosts. */
function jailNetPart(n, state) {
  if (!n) return null;
  const $f = h('textarea', { 'data-act': 'jail-hosts', rows: '3', 'aria-label': 'Extra hosts commands may reach', placeholder: '192.168.1.50:8000\n*.corp.example', spellcheck: 'false', autocomplete: 'off' });
  $f.value = (n.extra ?? []).join('\n');
  const $m = msg();
  const $save = h('button', { type: 'button', 'data-act': 'jail-hosts-save' }, 'Save hosts');
  $save.onclick = () =>
    busy($save, async () => {
      try {
        const r = await api('/api/one/jail/hosts', { hosts: $f.value });
        S.jailNet = r.jailNet;
        $f.value = r.jailNet.extra.join('\n');
        say($m, r.jailNet.extra.length ? `Saved. The next command can reach ${r.jailNet.extra.join(', ')}.` : 'Saved. No extra hosts.', 'ok');
      } catch (err) {
        say($m, err.message, 'err');
      }
    });
  const codes = (list) => list.map((x, i) => [i ? ', ' : '', h('code', {}, x)]).flat();
  return h(
    'div',
    { 'data-jail-net': '' },
    h('h3', {}, 'Network for commands'),
    n.full ? h('p', {}, chip('Full network: KRIYA_JAIL_NET=full on the container', 'warn', { dot: true })) : null,
    state !== 'on' ? h('p', { class: 'muted small' }, 'Applies while the jail is on.') : null,
    h('p', { class: 'muted small', 'data-jail-services': '' }, 'Allowed automatically: the services on in Models & services, exactly their address and port. ', n.services.length ? h('span', {}, ...n.services.map((x, i) => [i ? ', ' : '', h('code', {}, x.host), ` (${x.label})`]).flat()) : 'None saved yet (this machine’s own loopback never counts).'),
    n.env.length ? h('p', { class: 'muted small', 'data-jail-env': '' }, 'From the container (KRIYA_JAIL_HOSTS): ', ...codes(n.env)) : null,
    h('p', { class: 'muted small', 'data-jail-extra': '' }, n.extra.length ? ['Extra hosts: ', ...codes(n.extra)] : 'No extra hosts.'),
    h('label', {}, 'Extra hosts commands may reach', $f),
    h('p', { class: 'muted small' }, 'One per line or with commas: a host, host:port, *.domain or an IP address with its port (192.168.1.50:8000). Anything else gets a refusal that says to add it here. Kriya’s own ports are never reachable.'),
    h('div', { class: 'row' }, $save),
    $m,
    h('details', { 'data-jail-builtin': '' }, h('summary', { class: 'small' }, `Built in (${n.builtIn.length}): model APIs, Kriya, package registries, GitHub`), h('p', { class: 'muted small' }, ...codes(n.builtIn))),
  );
}
