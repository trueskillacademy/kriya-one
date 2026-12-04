// Kriya One → Settings → Devices → Open Kriya from other devices (server/onehttps.ts; "Other devices (HTTPS)" before
// 0.4.12, UI1): only this computer, Tailscale, a local certificate authority, or the user's own domain.
import { api } from '../core.js';
import { render, S, setS } from '../state.js';
import { busy, h, msg, say } from '../ui.js';

export function httpsCard() {
  const X = S.https;
  const $m = msg();
  const $host = h('input', { placeholder: X.mode === 'domain' ? 'kriya.office.example.com' : '10.0.0.20 or mybox.lan', value: X.host || '', 'aria-label': 'Address other devices use', autocomplete: 'off' });
  const $email = h('input', { type: 'email', placeholder: 'you@example.com (optional, for Let’s Encrypt)', value: X.email || '', 'aria-label': 'Email for the certificate' });
  const $token = h('input', { type: 'password', placeholder: X.tokenSet ? 'saved (leave empty to keep it)' : 'Cloudflare API token', 'aria-label': 'Cloudflare API token', autocomplete: 'off' });
  const $save = h('button', { class: 'primary', type: 'submit', 'data-act': 'save-https' }, 'Save');
  let mode = X.mode;
  const $fields = h('div', { class: 'grid2 align-start' });
  const fields = () => {
    $host.placeholder = mode === 'domain' ? 'kriya.office.example.com' : '10.0.0.20 or mybox.lan';
    $fields.replaceChildren(
      ...(mode === 'local' || mode === 'domain' ? [h('label', {}, mode === 'domain' ? 'Name (under a subdomain you own)' : 'This machine’s address on your network', $host)] : []),
      ...(mode === 'domain' ? [h('label', {}, 'Email', $email), h('label', {}, 'Cloudflare API token ', h('span', { class: 'muted' }, '(Zone → DNS → Edit)'), $token)] : []),
    );
  };
  const radio = (v, label, note) => h('label', { class: 'choice' }, h('input', { type: 'radio', name: 'https', value: v, checked: X.mode === v || null, onchange: () => ((mode = v), fields()) }), h('span', {}, h('b', {}, label), h('span', { class: 'muted small' }, note)));
  fields();
  const rep = X.host_report || {};
  const status = [];
  if (X.mode !== 'off') {
    if (X.url) status.push(h('p', { class: 'small' }, h('span', { class: `pill ${rep.caddy?.ok || (X.mode === 'tailscale' && rep.tailscale?.host) ? 'ok' : ''}` }, rep.caddy?.ok || rep.tailscale?.host ? 'on' : 'saved'), ' ', h('a', { href: X.url, target: '_blank', rel: 'noopener' }, X.url)));
    const err = rep.caddy?.error || rep.tailscale?.error;
    if (err) status.push(h('p', { class: 'msg err' }, `Last try on the host: ${err}`));
    if (!(rep.caddy?.ok || rep.tailscale?.host)) status.push(h('p', { class: 'small' }, 'Then, on the host: ', h('code', { class: 'sel' }, X.command)));
    if (X.mode === 'local') {
      status.push(
        X.root
          ? h('p', { class: 'small' }, 'Root certificate ', h('b', {}, X.root.subject), h('br'), 'SHA-256 ', h('code', { class: 'sel' }, X.root.fingerprint256))
          : h('p', { class: 'small muted' }, 'The root certificate appears once Caddy has started on the host.'),
        h('div', { class: 'row' }, h('a', { href: '/trust', target: '_blank', rel: 'noopener' }, h('button', { type: 'button' }, 'Trust this device…')), X.trustUrl ? h('span', { class: 'muted small' }, 'Phones: ', h('code', { class: 'sel' }, X.trustUrl)) : null),
      );
    }
  }
  return h(
    'form',
    {
      class: 'card',
      onsubmit: (e) => {
        e.preventDefault();
        busy($save, async () => {
          try {
            say($m, mode === 'domain' ? 'Checking the token with Cloudflare…' : '');
            setS(await api('/api/one/https', { mode, host: $host.value.trim(), email: $email.value.trim(), ...($token.value.trim() ? { token: $token.value.trim() } : {}) }));
            // The repaint first (this card is drawn again), then the result: it lands at the new Save button.
            render();
            const now = S.https;
            const up = now.host_report?.caddy?.ok || now.host_report?.tailscale?.host;
            say($m, now.mode === 'off' ? 'Saved: this machine only.' : up ? 'Saved.' : 'Saved. One more step on the host: the command is above.', now.mode === 'off' || up ? 'ok' : 'warn');
          } catch (err) {
            say($m, err.message, 'err');
          }
        });
      },
    },
    h('h2', {}, 'Open Kriya from other devices'),
    h('p', { class: 'muted small' }, `Choose where you can reach this Kriya from. On this computer, http://localhost:${X.ports.panel} always works. Your phone or another computer need a secure (HTTPS) address:`),
    radio('off', 'Only this computer', 'The default. Nothing is reachable from other devices.'),
    radio('tailscale', 'My devices, through Tailscale', `Your devices on your tailnet: https://<this machine>.ts.net:${X.ports.https}. Nothing to install on them.`),
    radio('local', 'My home or office network (own certificate)', `A local certificate authority (Caddy). Each device trusts it once, from a page with a QR code.`),
    radio('domain', 'Anywhere, with my own domain', 'A real certificate from Let’s Encrypt for a name you own, through Cloudflare DNS. Nothing to install on devices.'),
    $fields,
    ...status,
    h('div', { class: 'row' }, $save),
    $m,
  );
}
