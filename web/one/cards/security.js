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
  // S8: natively the Docker-era jail is a no-op; the badge reports the real OS guard instead.
  const n = S.nativeSecurity;
  if (n && n.native) return { state: n.guard.state, label: n.guard.label, tone: n.guard.tone, line: n.guard.reason };
  if (!j || !j.wanted) return { state: 'off', label: 'Command jail: off', tone: 'down', line: j?.reason ? `Off: ${j.reason}.` : 'Off.' };
  if (!j.on) return { state: 'unavailable', label: 'Command jail: unavailable', tone: 'down', line: `Unavailable: ${j.reason || 'this kernel can’t jail commands'}. Commands the assistant runs can read the engines’ sign-ins.` };
  return { state: 'on', label: j.network ? 'Command jail: on' : 'Command jail: on (network open)', tone: j.network ? 'ok' : 'warn', line: j.reason || `Landlock ABI ${j.abi}: sign-ins, Kriya’s state, keys and the browser profile hidden; settings, hooks and memory read-only; commands can reach any website.` };
}

export function jailCard() {
  if (S.nativeSecurity && S.nativeSecurity.native) return nativeGuardCard(S.nativeSecurity);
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

/** NETOPEN (server/jailnet.ts): commands can reach any website; the few refused addresses are named. */
function jailNetPart(n, state) {
  if (!n) return null;
  return h(
    'div',
    { 'data-jail-net': '' },
    h('h3', {}, 'Network for commands'),
    n.full ? h('p', {}, chip('Full network: KRIYA_JAIL_NET=full on the container', 'warn', { dot: true })) : null,
    h('p', { 'data-jail-open': '' }, 'Commands can reach any website.'),
    h('p', { class: 'muted small' }, 'curl, git, npm, pip and the assistant’s workers can connect to any host and port. Nothing to set up. Kept out of reach: cloud metadata services, link-local addresses and Kriya’s own ports.'),
    state !== 'on' ? h('p', { class: 'muted small' }, 'Applies while the jail is on.') : null,
  );
}

/** S8: native protection (server/nativesecurity.ts): the OS guard, engines, vault key, egress and tool apps — no Docker words. */
export function nativeGuardCard(n) {
  const g = n.guard;
  const engineChip = (e) => chip(`${e.label}: ${e.process === 'guarded' ? 'guarded' : e.process === 'commands-only' ? 'commands guarded' : e.process === 'refused' ? 'not started' : 'unguarded'}`, e.process === 'guarded' ? 'ok' : e.process === 'commands-only' ? 'warn' : 'down', { dot: true });
  return h(
    'div',
    { class: 'card', 'data-native-guard': g.state },
    h('h2', {}, 'Protection'),
    h('p', {}, h('span', { 'data-jail-badge': g.state }, chip(g.label, g.tone, { dot: true }))),
    h('p', { class: 'muted small' }, g.reason),
    g.state === 'unavailable' && g.hint ? h('p', { class: 'small', 'data-guard-fix': '' }, 'Fix: ', h('code', {}, g.hint)) : null,
    g.state === 'unguarded' ? h('p', { class: 'small', 'data-guard-amber': '' }, 'Workers run without protection because KRIYA_NATIVE_GUARD=unguarded is set. Remove it and restart Kriya to turn protection back on.') : null,
    h('p', { class: 'muted small' }, `Hidden from the assistant’s engines and commands: ${g.blockedPaths} key paths (SSH/GPG keys, cloud and git credentials, browser profiles, password stores, Kriya’s vault and state).${g.seccomp ? ' Dangerous system calls are filtered (seccomp).' : ''}`),
    h('h3', {}, 'Engines'),
    h('ul', { class: 'list', 'data-native-engines': '' }, n.engines.map((e) => h('li', { 'data-engine': e.id }, engineChip(e), h('span', { class: 'muted small' }, ` ${e.note}`)))),
    h('h3', {}, 'Vault key'),
    h('p', { 'data-vault-key': n.vaultKey.kind }, chip(n.vaultKey.osProtected ? 'In the OS keyring' : 'In a file', n.vaultKey.tone, { dot: true }), h('span', { class: 'muted small' }, ` ${n.vaultKey.note}`)),
    h('h3', {}, 'Network for commands'),
    h('p', { 'data-egress': n.egress.on ? 'on' : 'off' }, chip(n.egress.on ? 'Egress proxy: on' : 'Egress proxy: off', n.egress.tone, { dot: true }), h('span', { class: 'muted small' }, ` ${n.egress.note}`)),
    h('h3', {}, 'Tool apps'),
    h('p', { class: 'muted small', 'data-tool-token': '' }, n.toolApps.note),
    n.limits.length ? h('div', { 'data-native-limits': '' }, h('h3', {}, 'Not covered'), h('ul', { class: 'muted small' }, n.limits.map((l) => h('li', {}, l)))) : null,
  );
}
