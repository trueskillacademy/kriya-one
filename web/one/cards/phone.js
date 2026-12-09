// Kriya One → Settings → Devices → Phone.
import { confirm } from '../../kit/kit.js';
import { api } from '../core.js';
import { patch } from '../../kit/live.js';
import { S } from '../state.js';
import { busy, copyBtn, every, h, live, msg, say } from '../ui.js';

// The Kriya app on the user's phone (server/onephones.ts): the https address the phone reaches this assistant at, a
// QR code with a new phone's device token (kriya://setup?server=…&token=…, the link the app already takes), shown
// once and good for 15 minutes until the phone connects, and the phones paired so far, each revocable.
const when = (iso) => new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export const qrLib = () => import('/ui/qrcode.mjs').then((m) => m.default);

/** A QR code as SVG: dark modules on white (scanners want that, also in the dark theme), a 4-module quiet zone. */
export function qrSvg(qrcode, text) {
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

let pairing = null; // the phone being paired now: {device, token, link, bridge, expiresAt}, kept in this page only

// The card keeps itself fresh (live): it asks GET /api/one/phones every 10 s (every 2 s while a phone is being paired)
// and patches what changed (web/kit/live.js): a pill, a new row, the pairing box. The forms, their fields and the
// message line are made once, so what is typed, the focus and the open <details> of the pairing box stay.
export function phoneCard() {
  const $card = h('div', { class: 'card', id: 'phone' });
  const $m = msg();
  const suggested = location.protocol === 'https:' ? location.origin : '';
  const $addr = h('input', { name: 'phone-address', type: 'url', value: S.phones.address || suggested, placeholder: 'https://desk.your-tailnet.ts.net', 'aria-label': 'Address the phone uses' });
  const $saveAddr = h('button', { type: 'submit' }, S.phones.address ? 'Save' : 'Save address');
  const $name = h('input', { name: 'phone-name', 'data-transient': '', placeholder: 'e.g. Pixel 8', maxlength: '60', 'aria-label': 'Phone name' });
  const $pair = h('button', { class: 'primary', type: 'submit' }, 'Pair a phone');
  // The pairing box is kept while its state is the same, so a poll doesn't close what the user opened in it.
  let box = { key: '', el: null };
  let shown = ''; // the phones as drawn (JSON): a poll with the same answer changes nothing

  /** The phones again from the server; drawn when they changed (or always, after an action: `force`). */
  const refresh = async (force = false) => {
    const v = await api('/api/one/phones');
    if (!force && JSON.stringify(v) === shown) return;
    S.phones = v;
    draw();
  };

  const pairBox = () => {
    if (!pairing) return null;
    const now = S.phones.phones.find((x) => x.id === pairing.device.id);
    const key = `${pairing.device.id}:${now ? (now.pending ? 'pending' : 'done') : 'gone'}`;
    if (box.key !== key) box = { key, el: drawPairBox(now) };
    return box.el;
  };
  const drawPairBox = (now) => {
    const close = () => ((pairing = null), draw());
    if (!now) return h('div', { class: 'row', 'data-pairing-gone': pairing.device.id, 'data-key': 'pairing-gone' }, h('p', { class: 'msg err' }, 'That code expired before a phone used it. Pair again.'), h('button', { type: 'button', 'data-act': 'pair-again', onclick: close }, 'OK'));
    if (!now.pending) {
      return h('div', { class: 'pairbox done', 'data-paired': now.id, 'data-key': 'pairing-done' }, h('p', {}, h('span', { class: 'pill ok' }, 'Connected'), ` ${now.name} is paired.`), h('div', { class: 'row' }, h('button', { type: 'button', 'data-act': 'pair-done', onclick: close }, 'Done')));
    }
    const $qr = h('div', { class: 'qr', role: 'img', 'aria-label': 'QR code for the Kriya app' });
    qrLib().then((q) => $qr.replaceChildren(qrSvg(q, pairing.link))).catch(() => $qr.replaceChildren(h('span', { class: 'muted small' }, 'The QR code did not load: use the code below.')));
    const cancel = (e) =>
      busy(e.currentTarget, async () => {
        const id = pairing?.device.id;
        let failed = null;
        try {
          if (id) await api(`/api/one/phones/${id}`, undefined, 'DELETE');
        } catch (err) {
          failed = err;
        }
        pairing = null;
        await refresh(true).catch(() => draw());
        // Not cancelled and still there (its row has its own Cancel): say why. Gone already (expired): cancelled.
        if (failed && S.phones.phones.some((x) => x.id === id)) say($m, failed.message, 'err');
        else say($m, 'Pairing cancelled.', 'ok');
      });
    return h(
      'div',
      { class: 'pairbox', 'data-pairing': pairing.device.id, 'data-key': 'pairing' },
      h('div', { class: 'pairgrid' },
        $qr,
        h('div', { class: 'pairsteps' },
          h('b', {}, `Pair ${pairing.device.name}`),
          h('ol', { class: 'small' },
            h('li', {}, 'Open the Kriya app on the phone.'),
            h('li', {}, 'Tap ', h('b', {}, 'Scan QR code'), ' and point it at this code.'),
            h('li', {}, 'Pick ', h('b', {}, S.name || 'the assistant'), ' and start talking.')),
          h('p', { class: 'muted small' }, `Works once, until ${when(pairing.expiresAt)} or until the phone connects. Waiting for the phone…`))),
      h('details', {},
        h('summary', { class: 'small' }, 'No camera? Type it in'),
        h('p', { class: 'small' }, 'In the app, enter the address, then paste this under ', h('b', {}, 'Or a device token'), ':'),
        h('div', { class: 'row' }, h('div', { class: 'url grow', 'data-token': '' }, pairing.token), copyBtn(pairing.token)),
        h('div', { class: 'row' }, h('div', { class: 'url grow' }, S.phones.address), copyBtn(S.phones.address, 'Copy address'))),
      h('details', {},
        h('summary', { class: 'small' }, 'A phone bridge instead (Kriya Host, Wireless debugging)'),
        h('p', { class: 'small muted' }, 'So the assistant can also see and tap the phone (device_* tools). On a computer on the same Wi-Fi as the phone, with Kriya Host:'),
        h('div', { class: 'row' }, h('div', { class: 'url grow' }, pairing.bridge), copyBtn(pairing.bridge))),
      h('div', { class: 'row' }, h('button', { class: 'link', type: 'button', 'data-act': 'pair-cancel', onclick: cancel }, 'Cancel')),
    );
  };

  // A row is patched in place (its key: data-phone). Its handlers read the phone's id, and what they were drawn with:
  // the button is made again when its words change (Cancel → Revoke), the checkbox reads itself.
  const phoneRow = (x) => {
    const pills = [];
    if (x.pending) pills.push(h('span', { class: 'pill' }, `waiting · until ${when(x.expiresAt)}`));
    if (x.app) pills.push(h('span', { class: 'pill ok' }, 'app connected'));
    if (x.link) pills.push(h('span', { class: `pill ${x.link.agentMode ? 'ok' : ''}` }, x.link.kind === 'bridge' ? `phone bridge${x.link.agentMode ? '' : ' · agent mode off'}` : `agent mode ${x.link.agentMode ? 'on' : 'off'}`));
    if (!x.pending && !x.app && !x.link) pills.push(h('span', { class: 'pill' }, x.lastSeen ? `seen ${when(x.lastSeen)}` : 'not connected'));
    const agentMode = (e) => {
      const $box = e.target;
      const on = $box.checked;
      busy($box, async () => {
        try {
          S.phones = await api(`/api/one/phones/${x.id}/agent-mode`, { on });
          draw();
          say($m, `Agent mode is ${on ? 'on' : 'off'} on ${x.name}.`, 'ok');
        } catch (err) {
          $box.checked = !on;
          say($m, err.message, 'err');
        }
      });
    };
    const bridge = x.link?.kind === 'bridge' ? h('label', { class: 'inline small' }, h('input', { type: 'checkbox', name: 'agent-mode', checked: x.link.bridge?.state !== 'paused', onchange: agentMode }), 'agent mode') : null;
    const revoke = async (e) => {
      const btn = e.currentTarget;
      if (!x.pending && !(await confirm({ title: `Revoke ${x.name}?`, message: 'The Kriya app on it stops working here until you pair it again.', ok: 'Revoke', danger: true }))) return;
      busy(btn, async () => {
        try {
          await api(`/api/one/phones/${x.id}`, undefined, 'DELETE');
          if (pairing?.device.id === x.id) pairing = null;
          await refresh(true);
          say($m, x.pending ? `The code for ${x.name} is cancelled.` : `${x.name} is revoked.`, 'ok');
        } catch (err) {
          say($m, err.message, 'err');
        }
      });
    };
    return h('li', { 'data-phone': x.id },
      h('span', { class: 'phone-main' }, h('b', {}, x.name), ' ', ...pills, x.link?.model ? h('span', { class: 'muted small' }, ` ${x.link.model}`) : null, x.link?.bridge?.line ? h('span', { class: 'muted small block' }, x.link.bridge.line) : null),
      h('span', { class: 'row' }, bridge, h('button', { type: 'button', 'data-act': x.pending ? 'cancel' : 'revoke', onclick: revoke }, x.pending ? 'Cancel' : 'Revoke')));
  };

  // Made once (draw() keeps them as they are): the heading, the two forms, the tip without an address. Each one that
  // is not always on the page has a data-key, so patch() never takes it for another element.
  const $head = [
    h('h2', {}, 'Phone'),
    h('p', { class: 'muted small' }, 'Use this assistant from the Kriya app on your Android phone: chat and voice, notifications, approvals and phone actions (alarms, reminders, calls).'),
  ];
  const $addrForm = h('form', { class: 'grid-addr', 'data-key': 'address', onsubmit: (e) => (e.preventDefault(), busy($saveAddr, async () => {
    try {
      S.phones = await api('/api/one/phones/address', { address: $addr.value });
      draw();
      say($m, 'Saved.', 'ok');
    } catch (err) {
      say($m, err.message, 'err');
    }
  })) }, h('label', {}, h('span', {}, 'Address the phone uses ', h('span', { class: 'muted' }, '(https)')), $addr), $saveAddr);
  const $pairForm = h('form', { class: 'grid-addr', 'data-key': 'pair', onsubmit: (e) => (e.preventDefault(), busy($pair, async () => {
    try {
      pairing = await api('/api/one/phones', { name: $name.value });
      $name.value = '';
      await refresh(true);
      // The form gives way to the code: the words go to the message line and a toast.
      say($m, `A code for ${pairing.device.name}: scan it with the Kriya app.`, 'ok');
    } catch (err) {
      say($m, err.message, 'err');
    }
  })) }, h('label', {}, h('span', {}, 'Phone name ', h('span', { class: 'muted' }, '(optional)')), $name), $pair);
  // The panel on its port, the canvas on port + 100 (the panel finds it there), both over HTTPS on the tailnet.
  const port = Number(location.port) || 8810;
  const $tip = h('p', { class: 'note', 'data-key': 'tip' }, 'The phone reaches Kriya One over HTTPS. With Tailscale on this machine and the phone, run ', h('code', {}, `tailscale serve --bg --https=${port} http://127.0.0.1:${port}`), ' and ', h('code', {}, `tailscale serve --bg --https=${port + 100} http://127.0.0.1:${port + 100}`), `, then use https://<this machine>.<your tailnet>.ts.net:${port}.`);
  const $phones = h('h3', {}, 'Your phones');

  const draw = () => {
    const P = S.phones;
    shown = JSON.stringify(P);
    if ($pair.getAttribute('aria-busy') !== 'true') $pair.disabled = !P.address;
    const label = P.address ? 'Save' : 'Save address';
    if ($saveAddr.textContent !== label) $saveAddr.textContent = label;
    const list = P.phones.filter((x) => !(pairing && x.id === pairing.device.id && x.pending));
    patch($card, [
      ...$head,
      $addrForm,
      P.address ? null : $tip,
      pairing ? pairBox() : $pairForm,
      $phones,
      list.length ? h('ul', { class: 'list' }, list.map(phoneRow)) : h('p', { class: 'muted small' }, 'No phones yet.'),
      $m,
    ]);
  };
  draw();
  // Every 2 s while a phone is being paired (the box turns to "Connected" by itself), else every 10 s.
  let round = 0;
  every($card, 2000, () => (pairing || ++round % 5 === 0 ? refresh() : null));
  // Another card asked for a repaint (the state may have been read again): the same card, patched.
  return live($card, () => JSON.stringify(S.phones) !== shown && draw());
}
