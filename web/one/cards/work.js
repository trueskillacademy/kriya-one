// Kriya One → Settings → Work: the automations and their webhooks' public address, and the task board.
import { confirm } from '../../kit/kit.js';
import { api } from '../core.js';
import { reload, render, S, setS } from '../state.js';
import { busy, h, msg, restartNotice, say } from '../ui.js';

export function automationsCard() {
  const $m = msg();
  const DONE = { run: 'Started', pause: 'Paused', resume: 'Resumed' };
  // The repaint first (the card is drawn again), then the result: it lands at the row's new button.
  const act = (a, what) => (e) => busy(e.currentTarget, async () => {
    try {
      await api(`/api/one/automations/${a.id}/${what}`, {});
      await reload();
      render();
      say($m, `${DONE[what]} ${a.name}.`, 'ok');
    } catch (err) {
      say($m, err.message, 'err');
    }
  });
  // A webhook's secret: fetched on request, shown in place (right under its button), never kept in the page's state.
  const secret = (a, what) => (e) => {
    const $out = e.currentTarget.closest('li').querySelector('.secret');
    return busy(e.currentTarget, async () => {
      try {
        const r = await api(`/api/one/automations/${a.id}/${what}`, {});
        $out.replaceChildren(h('code', { class: 'sel' }, r.secret));
        $out.hidden = false;
        say($m, what === 'rotate' ? `New secret for ${a.name}: the old one stops working now.` : '', what === 'rotate' ? 'ok' : '');
      } catch (err) {
        say($m, err.message, 'err');
      }
    });
  };
  const hookRow = (a) =>
    h(
      'div',
      { class: 'hook small' },
      h('span', { class: 'muted' }, a.webhook.public ? 'Webhook: ' : 'Webhook (this machine only): '),
      h('code', { class: 'sel' }, a.webhook.url),
      h('span', { class: 'muted' }, ' · POST with the header ', h('code', {}, 'x-kriya-token'), ` (${a.webhook.tokenHint || 'no secret'})`),
      h('div', { class: 'row' }, h('button', { type: 'button', 'data-act': 'secret', onclick: secret(a, 'secret') }, 'Show secret'), h('button', { type: 'button', 'data-act': 'rotate', onclick: secret(a, 'rotate') }, 'New secret')),
      h('div', { class: 'secret', hidden: true }),
    );
  return h(
    'div',
    { class: 'card' },
    h('h2', {}, 'Automations'),
    h('p', { class: 'muted small' }, 'Things the assistant does by itself: ask it in the chat (“every weekday at 10, …”, “when this webhook is called, …”). They run here, whether or not this page is open.'),
    S.automations.length
      ? h('ul', { class: 'list' }, S.automations.map((a) => h('li', { 'data-automation': a.id }, h('span', {}, h('b', {}, a.name), ' ', h('span', { class: 'muted small' }, a.triggerText ?? '', a.paused ? ' · paused' : '')), h('span', { class: 'row' }, h('button', { type: 'button', 'data-act': 'run', onclick: act(a, 'run') }, 'Run now'), h('button', { type: 'button', 'data-act': 'pause', onclick: act(a, a.paused ? 'resume' : 'pause') }, a.paused ? 'Resume' : 'Pause')), a.webhook ? hookRow(a) : null)))
      : h('p', { class: 'muted small' }, 'None yet.'),
    $m,
    hooksForm(),
  );
}

function hooksForm() {
  const H = S.hooks;
  const $m = msg();
  const $url = h('input', { type: 'url', placeholder: 'https://hooks.example.com/kriya', value: H.mode === 'url' ? H.url || '' : '', 'aria-label': 'Public webhook address' });
  const $save = h('button', { type: 'submit', 'data-act': 'save-hooks' }, 'Save');
  const radio = (v, label, note) => h('label', { class: 'choice' }, h('input', { type: 'radio', name: 'hooks', value: v, checked: H.mode === v || null, onchange: () => ($url.disabled = v !== 'url') }), h('span', {}, h('b', {}, label), h('span', { class: 'muted small' }, note)));
  $url.disabled = H.mode !== 'url';
  const status =
    H.mode === 'funnel'
      ? H.base
        ? h('p', { class: 'small' }, h('span', { class: 'pill ok' }, 'public'), ' ', h('code', { class: 'sel' }, H.base))
        : h('p', { class: 'small' }, h('span', { class: 'pill' }, 'not on yet'), ' On this computer, run ', h('code', { class: 'sel' }, 'sh deploy/one/kriya-native.sh funnel on --name <name>'), H.funnel?.error ? h('span', { class: 'msg err' }, ` Last try: ${H.funnel.error}`) : null)
      : H.mode === 'url' && H.base
        ? h('p', { class: 'small' }, h('span', { class: 'pill ok' }, 'public'), ' ', h('code', { class: 'sel' }, H.base), h('span', { class: 'muted' }, ` → forward it to ${H.local}`))
        : h('p', { class: 'small muted' }, `Only programs on this machine can call the webhooks: ${H.local}/<id>`);
  return h(
    'form',
    {
      class: 'sub',
      onsubmit: (e) => {
        e.preventDefault();
        busy($save, async () => {
          try {
            const mode = e.target.querySelector('input[name=hooks]:checked')?.value || 'off';
            setS(await api('/api/one/hooks', { mode, url: $url.value.trim() }));
            render();
            const now = S.hooks;
            const wait = now.mode === 'funnel' && !now.base;
            say($m, wait ? 'Saved. One more step on the host: the command is above.' : 'Saved.', wait ? 'warn' : 'ok');
          } catch (err) {
            say($m, err.message, 'err');
          }
        });
      },
    },
    h('h3', {}, 'Webhook address'),
    h('p', { class: 'muted small' }, 'For services on the internet to start a webhook automation. Each webhook has its own secret.'),
    radio('off', 'This machine only', 'The default: nothing is public.'),
    radio('funnel', 'Tailscale Funnel', 'Only the webhook paths go public, on a port of their own. Runs on this computer (kriya-native.sh funnel on).'),
    radio('url', 'My own public address', 'Your reverse proxy or tunnel forwards it to this machine’s webhooks.'),
    $url,
    status,
    h('div', { class: 'row' }, $save),
    $m,
  );
}

export function boardCard() {
  return h('div', { class: 'card' }, h('h2', {}, 'Task board'),
    h('p', { class: 'muted small' }, 'Your cards (Inbox, To do, Doing, Review, Done). Assign a card to yourself and the assistant picks it up; ask it to “show the task board” to see it on the canvas.'),
    h('div', { class: 'row' }, h('a', { href: '/ui/board.html', target: '_blank', rel: 'noopener' }, h('button', { type: 'button' }, 'Open the board'))));
}
