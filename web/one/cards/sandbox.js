// NAT-LNX1 · the one-time step when Linux blocks Kriya's safety sandbox (Ubuntu 24.04+: AppArmor restricts
// unprivileged user namespaces, so bubblewrap can't start and Kriya, which never runs an assistant unprotected, can't
// chat). Shown at the top of the native setup and in Settings → Security & logins → Protection, from
// S.nativeSecurity.guard.linux (server/linuxsandbox.ts): why, the exact command, Check again, what works meanwhile.
import { chip, copyButton, disclosure } from '../../kit/kit.js';
import { api } from '../core.js';
import { reload, render } from '../state.js';
import { busy, h, msg, say } from '../ui.js';

const TITLE = {
  'userns-restricted': 'One more step: allow Kriya’s safety sandbox',
  'profile-not-loaded': 'Almost there: load Kriya’s sandbox profile',
  blocked: 'Kriya’s safety sandbox can’t start',
  missing: 'One more step: install Kriya’s safety sandbox',
};

const verifiedWhere = new Set();

/** Show "✓ Sandbox works" right after Check again succeeds (instead of the card simply disappearing). */
export function sandboxVerifiedCard({ where = 'setup' } = {}) {
  if (!verifiedWhere.has(where)) return null;
  return h(
    'section',
    { class: 'card sb-ok', 'data-sandbox-ok': '', 'data-sandbox-where': where, role: 'status' },
    h('div', { class: 'sb-head' }, chip('✓ Sandbox works', 'ok'), h('span', { class: 'muted small' }, 'Kriya’s safety sandbox is active. Chats can start.')),
  );
}

/** The step for a diagnosis `d` ({state, why, command, stillWorks, sysctl, bwrap, profile, probeError}). */
export function sandboxStep(d, { where = 'setup' } = {}) {
  verifiedWhere.delete(where);
  const $m = msg();
  $m.setAttribute('data-sandbox-msg', '');
  const check = async () => {
    try {
      const r = await api('/api/one/guard/check', {});
      if (r.available) {
        verifiedWhere.add(where);
        await reload();
        render();
        return;
      }
      // NAT-LNX3 D3: draw the page again from the new diagnosis (the heading follows it: "load the profile" once
      // the profile is on disk), then say "Still blocked" once, in the step's own line: not again at the button and
      // in a toast (say() does both), where the long error showed it two or three times.
      const next = r.nativeSecurity?.guard?.linux;
      const text = `Still blocked${next?.probeError ? `: ${next.probeError}` : ''}. Run the command above, then check again.`;
      await reload();
      render();
      const $now = document.querySelector(`[data-sandbox-where="${where}"] [data-sandbox-msg]`) ?? $m;
      $now.textContent = text;
      $now.className = 'msg err';
    } catch (err) {
      say($m, err.message, 'err');
    }
  };
  const found = [
    ['kernel.apparmor_restrict_unprivileged_userns', d.sysctl === null ? 'not present' : String(d.sysctl)],
    ['bubblewrap in use', d.bwrap || 'not installed'],
    ['Kriya’s own copy', d.kriyaBwrap === 'installed' ? 'installed' : d.kriyaBwrap === 'untrusted' ? 'present, not root-owned (ignored)' : 'not installed'],
    ['AppArmor profile', d.profile ? `${d.profile.name} (${d.profile.file})` : 'none'],
    ['Sandbox test', d.probeError || 'failed'],
  ];
  return h(
    'section',
    { class: 'card sb-step', 'data-sandbox-step': d.state, 'data-sandbox-where': where, 'aria-labelledby': `sb-title-${where}` },
    h('div', { class: 'sb-head' }, chip('Sandbox blocked', 'warn', { dot: true }), h('h2', { id: `sb-title-${where}` }, TITLE[d.state] ?? TITLE.blocked)),
    h('p', { class: 'sb-why' }, d.why),
    d.command
      ? h(
          'ol',
          { class: 'sb-how' },
          h('li', {}, 'Open a Terminal on this computer.'),
          h('li', {}, 'Run this command. It asks for your password once:', h('div', { class: 'sb-cmd' }, h('code', { 'data-sandbox-command': '' }, d.command), copyButton({ text: d.command, attrs: { 'data-act': 'sandbox-copy' } }))),
          h('li', {}, 'Come back here and press Check again.'),
        )
      : null,
    h('div', { class: 'row' }, h('button', { type: 'button', class: 'primary', 'data-act': 'sandbox-check', onclick: (e) => busy(e.currentTarget, check) }, 'Check again'), $m),
    d.stillWorks?.length ? h('div', { class: 'sb-meanwhile' }, h('h3', {}, 'Meanwhile'), h('ul', { class: 'muted small' }, d.stillWorks.map((t) => h('li', {}, t)))) : null,
    disclosure({ summary: 'What Kriya found', attrs: { 'data-sandbox-found': '' } }, h('dl', { class: 'sb-found small' }, found.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, h('code', {}, v))]))),
  );
}
