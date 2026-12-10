// Kriya One → Settings → Devices → Open Kriya from other devices (server/onehttps.ts; "Other devices (HTTPS)" before
// 0.4.12, UI1): one-click "Turn on phone access" via Kriya Host (Tailscale HTTPS + QR code), or manual modes:
// only this computer, Tailscale, a local certificate authority, or the user's own domain.
import { api } from '../core.js';
import { render, S, setS } from '../state.js';
import { busy, copyBtn, h, msg, say } from '../ui.js';

const qrLib = () => import('/ui/qrcode.mjs').then((m) => m.default);

/** A QR code as SVG: dark modules on white (scanners want that, also in the dark theme), a 4-module quiet zone. */
function qrSvg(qrcode, text) {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  const n = q.getModuleCount();
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
  const NS = 'http://www.w3.org/2000/svg';
  const el = (tag, attrs) => Object.entries(attrs).reduce((e, [k, v]) => (e.setAttribute(k, v), e), document.createElementNS(NS, tag));
  const svg = el('svg', { viewBox: `0 0 ${n + 8} ${n + 8}`, width: '100%', height: '100%', 'shape-rendering': 'crispEdges', 'aria-hidden': 'true' });
  svg.append(el('rect', { width: n + 8, height: n + 8, fill: '#fff' }), el('path', { d, fill: '#000' }));
  return svg;
}

// Guided step from the last "Turn on phone access" attempt, kept across render() until active or dismissed.
let phoneStep = null;
let pickedMachine = '';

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

  // Only Kriya Host on this computer can turn on phone access (server/onehttps.ts phoneAccess).
  const onlineHosts = (X.hostMachines || []).filter((m) => m.online && m.local);
  if (!pickedMachine || !onlineHosts.some((m) => m.id === pickedMachine)) pickedMachine = onlineHosts[0]?.id || '';

  const runPhone = (btn, action) =>
    busy(btn, async () => {
      try {
        say($m, action === 'off' ? 'Turning off phone access…' : 'Checking Tailscale on this computer…');
        const res = await api('/api/one/https/phone', { action, ...(pickedMachine ? { machineId: pickedMachine } : {}) });
        if (res.state) setS(res.state);
        const r = res.result || {};
        if (action === 'off' && r.ok) {
          phoneStep = null;
          render();
          say($m, 'Phone access is off.', 'ok');
          return;
        }
        if (r.ok && r.state === 'on') {
          phoneStep = null;
          render();
          say($m, 'Phone access is on. Scan the QR code with your phone.', 'ok');
          return;
        }
        phoneStep = r;
        render();
        say($m, '', '');
      } catch (err) {
        say($m, err.message, 'err');
      }
    });

  const adminUrl = X.adminUrl || 'https://login.tailscale.com/admin/dns';
  const downloadUrl = X.downloadUrl || 'https://tailscale.com/download';
  const tailscaleActive = X.mode === 'tailscale' && !!X.url;

  // --- Quick Phone Access panel (one-click via Kriya Host, or guided steps + QR code) ---
  let $phonePanel;
  if (tailscaleActive) {
    const $qr = h('div', { class: 'qr', role: 'img', 'aria-label': `QR code for ${X.url}` });
    qrLib().then((q) => $qr.replaceChildren(qrSvg(q, X.url))).catch(() => $qr.replaceChildren(h('span', { class: 'muted small' }, 'QR code did not load: use the link beside it.')));
    const $offBtn = X.canTurnOn
      ? h('button', { type: 'button', 'data-act': 'turn-off-phone-access', onclick: (e) => runPhone(e.currentTarget, 'off') }, 'Turn off phone access')
      : null;
    $phonePanel = h(
      'div',
      { class: 'pairbox phone-box', 'data-phone-active': '' },
      h(
        'div',
        { class: 'pairgrid' },
        $qr,
        h(
          'div',
          { class: 'pairsteps' },
          h('p', { class: 'phone-head' }, h('span', { class: 'pill ok' }, 'Phone access is on'), ' ', h('b', {}, 'Open Kriya on your phone')),
          h('div', { class: 'row' }, h('a', { class: 'url grow', href: X.url, target: '_blank', rel: 'noopener' }, X.url), copyBtn(X.url, 'Copy link')),
          h('p', { class: 'small' }, 'Point your phone’s camera at this code to open Kriya. Your phone needs the Tailscale app signed in to the same account.'),
          h('p', { class: 'muted small' }, 'Tip: add it to your Home Screen (iPhone: Share → Add to Home Screen; Android: menu → Add to Home screen) so it opens like an app.'),
          $offBtn ? h('div', { class: 'row' }, $offBtn) : null,
        ),
      ),
    );
  } else {
    const $turnOn = h(
      'button',
      { class: 'primary', type: 'button', 'data-act': 'turn-on-phone-access', onclick: (e) => runPhone(e.currentTarget, 'on') },
      'Turn on phone access',
    );
    const $hostPick =
      onlineHosts.length > 1
        ? h(
            'select',
            {
              'aria-label': 'Computer running Kriya',
              onchange: (e) => (pickedMachine = e.target.value),
            },
            onlineHosts.map((m) => h('option', { value: m.id, selected: m.id === pickedMachine || null }, m.label)),
          )
        : null;

    let $guide = null;
    if (phoneStep) {
      const st = phoneStep.state;
      const cmd = phoneStep.command || X.tailscaleCommand || X.command;
      const retryBtn = (label = 'Check & turn on') =>
        h('button', { class: 'primary', type: 'button', 'data-act': 'phone-retry', onclick: (e) => runPhone(e.currentTarget, 'on') }, label);

      if (st === 'needs_https_certs') {
        $guide = h(
          'div',
          { class: 'phone-guide', 'data-phone-step': 'needs_https_certs' },
          h('b', {}, 'One-time switch in Tailscale'),
          h(
            'p',
            { class: 'small' },
            phoneStep.dnsName
              ? `Tailscale is running on this computer (${phoneStep.dnsName}), but HTTPS certificates aren’t enabled on your Tailscale account yet. Turn them on once:`
              : 'Tailscale is running, but MagicDNS and HTTPS certificates aren’t enabled on your Tailscale account yet. Turn them on once:',
          ),
          h(
            'ol',
            { class: 'small' },
            h('li', {}, 'Open ', h('a', { href: phoneStep.adminUrl || adminUrl, target: '_blank', rel: 'noopener' }, 'Tailscale DNS settings'), '.'),
            h('li', {}, 'Under ', h('b', {}, 'MagicDNS'), ', make sure it is turned on.'),
            h('li', {}, 'Scroll down to ', h('b', {}, 'HTTPS Certificates'), ' and click ', h('b', {}, 'Enable HTTPS'), '.'),
            h('li', {}, 'Come back here and click ', h('b', {}, 'Check & turn on'), '.'),
          ),
          h(
            'div',
            { class: 'row' },
            h('a', { class: 'btn-link', href: phoneStep.adminUrl || adminUrl, target: '_blank', rel: 'noopener' }, h('button', { type: 'button' }, 'Open Tailscale DNS settings')),
            retryBtn('Check & turn on'),
          ),
        );
      } else if (st === 'no_cli') {
        $guide = h(
          'div',
          { class: 'phone-guide', 'data-phone-step': 'no_cli' },
          h('b', {}, 'Install Tailscale on this computer'),
          h('p', { class: 'small' }, 'Tailscale wasn’t found on this computer yet. Install it on this computer and your phone (free for personal use), sign in with the same account, then click Check again.'),
          h(
            'div',
            { class: 'row' },
            h('a', { href: phoneStep.downloadUrl || downloadUrl, target: '_blank', rel: 'noopener' }, h('button', { type: 'button' }, 'Download Tailscale')),
            retryBtn('Check again'),
          ),
        );
      } else if (st === 'not_running') {
        $guide = h(
          'div',
          { class: 'phone-guide', 'data-phone-step': 'not_running' },
          h('b', {}, 'Sign in to Tailscale'),
          h('p', { class: 'small' }, 'Tailscale is installed on this computer, but it isn’t running or signed in yet. Open the Tailscale app, sign in, and click Check again.'),
          h('div', { class: 'row' }, retryBtn('Check again')),
        );
      } else if (st === 'needs_operator') {
        const opCmd = 'sudo tailscale set --operator=$USER';
        $guide = h(
          'div',
          { class: 'phone-guide', 'data-phone-step': 'needs_operator' },
          h('b', {}, 'Allow your account to run Tailscale serve'),
          h('p', { class: 'small' }, 'On Linux, Tailscale needs one-time permission for your user. Run this once on the host, then click Check again:'),
          h('div', { class: 'row' }, h('code', { class: 'url grow sel' }, opCmd), copyBtn(opCmd)),
          h('div', { class: 'row' }, retryBtn('Check again')),
        );
      } else if (st === 'no_host' || st === 'host_outdated') {
        $guide = h(
          'div',
          { class: 'phone-guide', 'data-phone-step': 'no_host' },
          h('b', {}, st === 'host_outdated' ? 'Update Kriya Host, or run one command' : 'Two easy ways to finish on this computer'),
          h(
            'p',
            { class: 'small' },
            st === 'host_outdated'
              ? `Kriya Host on ${phoneStep.machine?.label || 'this computer'} is an older version. Update it under Machines above, or run this one command in Terminal (keeps your settings, sign-in and chats):`
              : 'To turn on phone access with one click here, join this computer under Machines above (Kriya Host) — or open the Kriya One Server app on your computer. Or run this one command in Terminal (keeps your settings, sign-in and chats):',
          ),
          h('div', { class: 'row' }, h('code', { class: 'url grow sel' }, cmd), copyBtn(cmd)),
          h(
            'p',
            { class: 'muted small' },
            'One-time Tailscale setup: in ',
            h('a', { href: adminUrl, target: '_blank', rel: 'noopener' }, 'Tailscale DNS settings'),
            ', turn on ',
            h('b', {}, 'MagicDNS'),
            ' and click ',
            h('b', {}, 'Enable HTTPS'),
            '.',
          ),
        );
      } else {
        $guide = h(
          'div',
          { class: 'phone-guide', 'data-phone-step': st || 'error' },
          h('p', { class: 'msg err' }, phoneStep.error || 'Could not turn on phone access yet.'),
          h('p', { class: 'small' }, 'You can also run this command on the host (keeps your settings):'),
          h('div', { class: 'row' }, h('code', { class: 'url grow sel' }, cmd), copyBtn(cmd)),
          h('div', { class: 'row' }, retryBtn('Try again')),
        );
      }
    }

    $phonePanel = h(
      'div',
      { class: 'phone-box', 'data-phone-panel': '' },
      h(
        'div',
        { class: 'phone-cta' },
        h(
          'div',
          { class: 'phone-cta-copy' },
          h('b', {}, 'Open Kriya on your phone'),
          h('span', { class: 'muted small' }, X.canTurnOn ? 'Private HTTPS through Tailscale — no Terminal needed. Sets up this computer and gives you a QR code.' : 'Private HTTPS through Tailscale — works from anywhere with a QR code.'),
        ),
        h('div', { class: 'row' }, $hostPick, $turnOn),
      ),
      $guide,
    );
  }

  const rep = X.host_report || {};
  const status = [];
  if (X.mode !== 'off') {
    if (X.url && !tailscaleActive) status.push(h('p', { class: 'small' }, h('span', { class: `pill ${rep.caddy?.ok ? 'ok' : ''}` }, rep.caddy?.ok ? 'on' : 'saved'), ' ', h('a', { href: X.url, target: '_blank', rel: 'noopener' }, X.url)));
    const err = rep.caddy?.error || rep.tailscale?.error;
    if (err) status.push(h('p', { class: 'msg err' }, `Last try on the host: ${err}`));
    if (!(rep.caddy?.ok || (X.mode === 'tailscale' && rep.tailscale?.host))) {
      status.push(h('div', { class: 'row small' }, h('span', { class: 'muted' }, 'Then, on the host:'), h('code', { class: 'url grow sel' }, X.command), copyBtn(X.command)));
    }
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
            phoneStep = null;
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
    $phonePanel,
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
