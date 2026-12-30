// Kriya One → Settings → Security & logins: the password, and the secrets for tools and the assistant's shell.
import { chip, confirm } from '../../kit/kit.js';
import { api } from '../core.js';
import { byText, plural } from '../lists.js';
import { listPage, summaryRow } from '../manage.js';
import { reload, render, S } from '../state.js';
import { busy, h, msg, pwEye, say } from '../ui.js';
import { sandboxStep, sandboxVerifiedCard } from './sandbox.js';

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

const forCommands = (n) => (S.secretsForCommands ?? []).includes(n);

export function secretsCard() {
  const $n = h('input', { placeholder: 'GH_TOKEN', 'aria-label': 'Secret name', autocomplete: 'off' });
  const $v = h('input', { type: 'password', placeholder: 'value', 'aria-label': 'Secret value', autocomplete: 'off' });
  const $m = msg();
  const $add = h('button', { type: 'submit' }, 'Save secret');
  const used = S.secrets.filter(forCommands).length;
  return h(
    'form',
    { class: 'card', onsubmit: (e) => (e.preventDefault(), busy($add, async () => { try { const name = $n.value.trim(); await api('/api/one/secrets', { name, value: $v.value }, 'PUT'); $n.value = $v.value = ''; await reload(); render(); say($m, `Saved ${name}. Its value is never shown again.`, 'ok'); } catch (err) { say($m, err.message, 'err'); } })) },
    h('h2', {}, 'Secrets'),
    h('p', { class: 'muted small' }, 'For tools (e.g. GH_TOKEN for git and gh). Values are never shown again, and never reach the assistant’s chat. Commands the assistant runs (git push, npm publish…) get one only when you tick “Commands may use this” for it; only you can, here.'),
    S.secrets.length
      ? summaryRow({ key: 'secrets', count: plural(S.secrets.length, 'key'), facts: [used ? { text: `commands may use ${used}`, f: 'commands' } : null], label: 'Manage keys' })
      : summaryRow({ key: 'secrets', count: 'No keys yet.', label: 'Open keys' }),
    h('div', { class: 'grid2' }, $n, $v),
    h('div', { class: 'row' }, $add),
    $m,
  );
}

/** All keys for tools (#settings/shield/secrets/all). Names only: a value is never shown again. */
export function secretsPage() {
  const $m = msg();
  let shown = null; // the list as it is drawn now (JSON)
  const fresh = () => {
    const now = JSON.stringify([S.secrets, S.secretsForCommands]);
    const changed = now !== shown;
    shown = now;
    return changed;
  };
  const remove = async (n, btn) => {
    if (!(await confirm({ title: `Remove the secret ${n}?`, message: 'Tools and the assistant’s shell lose it at once. Its value can’t be shown or brought back: to add it again you type it again.', ok: 'Remove', danger: true }))) return;
    await busy(btn, async () => {
      try {
        await api('/api/one/secrets', { name: n }, 'DELETE');
        await reload();
        fresh();
        page.draw();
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
      fresh();
      page.draw();
      say($m, on ? `Commands the assistant runs can now use ${n} (from their next start).` : `Commands no longer get ${n}.`, 'ok');
    } catch (err) {
      input.checked = !on;
      say($m, err.message, 'err');
    } finally {
      input.disabled = false;
    }
  };
  const row = (n) =>
    h('li', { 'data-key': n },
      h('code', { style: 'overflow-wrap:anywhere;min-width:0' }, n),
      h('label', { class: 'small', style: 'display:inline-flex;gap:6px;align-items:center;margin-inline-start:auto' }, h('input', { type: 'checkbox', 'data-act': 'secret-commands', 'aria-label': `Commands may use ${n}`, checked: forCommands(n), onchange: (e) => passToCommands(n, e.currentTarget) }), 'Commands may use this'),
      h('button', { type: 'button', class: 'danger', 'data-act': 'remove-secret', 'aria-label': `Remove ${n}`, onclick: (e) => remove(n, e.currentTarget) }, 'Remove'));
  const page = listPage({
    key: 'secrets', one: 'key', many: 'keys', back: 'Add a key', $m, row,
    items: () => S.secrets,
    text: (n) => [n],
    filters: [{ id: 'commands', label: 'Commands may use it', test: forCommands }, { id: 'closed', label: 'Not for commands', test: (n) => !forCommands(n) }],
    sorts: [{ id: 'name', label: 'Name', cmp: byText((n) => n) }],
    empty: { title: 'No keys yet.', text: 'Add one in Keys for tools, for example GH_TOKEN for git and gh.' },
    refresh: fresh,
  });
  fresh();
  return page;
}

/** What protects this computer (server/nativesecurity.ts): the OS guard's state, as the badge and the Shield show it. */
export function jailState() {
  const n = S.nativeSecurity;
  if (n && n.guard) return { state: n.guard.state, label: n.guard.label, tone: n.guard.tone, line: n.guard.reason };
  return { state: 'unavailable', label: 'Protection: checking…', tone: 'warn', line: 'Kriya is checking what protects this computer.' };
}

export function jailCard() {
  if (S.nativeSecurity) return nativeGuardCard(S.nativeSecurity);
  const s = jailState();
  return h('div', { class: 'card', 'data-native-guard': s.state }, h('h2', {}, 'Protection'), h('p', {}, h('span', { 'data-jail-badge': s.state }, chip(s.label, s.tone, { dot: true }))), h('p', { class: 'muted small' }, s.line));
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
    // NAT-LNX1: on Linux the full step (why, the command, Check again, what works meanwhile); elsewhere the hint.
    g.state === 'unavailable' && g.linux ? sandboxStep(g.linux, { where: 'settings' }) : g.state === 'unavailable' && g.hint ? h('p', { class: 'small', 'data-guard-fix': '' }, 'Fix: ', h('code', {}, g.hint)) : sandboxVerifiedCard({ where: 'settings' }),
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
