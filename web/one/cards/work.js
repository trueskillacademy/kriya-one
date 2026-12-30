// Kriya One → Settings → Work: the automations and their webhooks' public address, and the task board.
import { api } from '../core.js';
import { byDate, byText, plural } from '../lists.js';
import { listPage, summaryRow } from '../manage.js';
import { reload, render, S, setS } from '../state.js';
import { busy, h, msg, restartNotice, say } from '../ui.js';

const failed = (a) => ['failed', 'timeout'].includes(a.lastResult?.status);

export function automationsCard() {
  const l = S.automations;
  const paused = l.filter((a) => a.paused).length;
  const bad = l.filter(failed).length;
  return h(
    'div',
    { class: 'card' },
    h('h2', {}, 'Automations'),
    h('p', { class: 'muted small' }, 'Things the assistant does by itself: ask it in the chat (“every weekday at 10, …”, “when this webhook is called, …”). They run here, whether or not this page is open.'),
    l.length
      ? summaryRow({ key: 'automations', count: plural(l.length, 'automation'), facts: [paused ? { text: `${paused} paused`, f: 'paused' } : null, bad ? { text: `${bad} failed last time`, f: 'failed' } : null], label: 'Manage automations' })
      : summaryRow({ key: 'automations', count: 'No automations yet.', label: 'Open automations' }),
    hooksForm(),
  );
}

/** All automations (#settings/work/automations/all). */
export function automationsPage() {
  const $m = msg();
  const DONE = { run: 'Started', pause: 'Paused', resume: 'Resumed' };
  let shown = null; // the list as it is drawn now (JSON)
  const fresh = () => {
    const now = JSON.stringify(S.automations);
    const changed = now !== shown;
    shown = now;
    return changed;
  };
  // The list first (the row is drawn again), then the result: it lands at the row's new button.
  const act = (a, what) => (e) => busy(e.currentTarget, async () => {
    try {
      await api(`/api/one/automations/${a.id}/${what}`, {});
      await reload();
      fresh();
      page.draw();
      render();
      say($m, `${DONE[what]} ${a.name}.`, 'ok');
    } catch (err) {
      say($m, err.message, 'err');
    }
  });
  // A webhook's secret: fetched on request, shown in place (right under its button) until the page is left, also when
  // the list is drawn again meanwhile; never in the state the cards share.
  const secrets = new Map();
  const secret = (a, what) => (e) => {
    return busy(e.currentTarget, async () => {
      try {
        const r = await api(`/api/one/automations/${a.id}/${what}`, {});
        secrets.set(a.id, r.secret);
        page.draw();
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
      h('div', { class: 'row' }, h('button', { type: 'button', 'data-act': 'secret', 'aria-label': `Show secret of ${a.name}`, onclick: secret(a, 'secret') }, 'Show secret'), h('button', { type: 'button', 'data-act': 'rotate', 'aria-label': `New secret for ${a.name}`, onclick: secret(a, 'rotate') }, 'New secret')),
      h('div', { class: 'secret', hidden: !secrets.has(a.id) }, secrets.has(a.id) ? h('code', { class: 'sel' }, secrets.get(a.id)) : null),
    );
  const when = (iso) => new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const RESULT = { running: 'running', 'awaiting-approval': 'waits for your approval', done: 'done', failed: 'failed', timeout: 'took too long', skipped: 'skipped' };
  const times = (a) => [a.nextRunAt && !a.paused ? `Next: ${when(a.nextRunAt)}` : null, a.lastResult ? `Last: ${when(a.lastResult.at)}, ${RESULT[a.lastResult.status] ?? a.lastResult.status}` : null].filter(Boolean).join(' · ');
  const row = (a) =>
    h('li', { 'data-automation': a.id },
      h('span', { class: 'lp-main' }, h('span', {}, h('b', {}, a.name), ' ', h('span', { class: 'muted small' }, a.triggerText ?? '', a.paused ? ' · paused' : '')), times(a) ? h('span', { class: 'small' }, times(a)) : null),
      h('span', { class: 'row' },
        h('button', { type: 'button', 'data-act': 'run', 'aria-label': `Run ${a.name} now`, onclick: act(a, 'run') }, 'Run now'),
        h('button', { type: 'button', 'data-act': 'pause', 'aria-label': `${a.paused ? 'Resume' : 'Pause'} ${a.name}`, onclick: act(a, a.paused ? 'resume' : 'pause') }, a.paused ? 'Resume' : 'Pause')),
      a.webhook ? hookRow(a) : null);
  const page = listPage({
    key: 'automations', one: 'automation', many: 'automations', back: 'Webhook address', $m, row,
    items: () => S.automations,
    text: (a) => [a.name, a.triggerText, a.brief?.task, a.webhook?.url, a.paused ? 'paused' : null, a.lastResult?.summary],
    filters: [
      { id: 'active', label: 'Active', test: (a) => !a.paused },
      { id: 'paused', label: 'Paused', test: (a) => a.paused },
      { id: 'failed', label: 'Failed last time', test: failed },
      { id: 'webhook', label: 'Webhook', test: (a) => !!a.webhook },
    ],
    sorts: [
      { id: 'next', label: 'Next run', cmp: byDate((a) => (a.paused ? null : a.nextRunAt), { soonest: true }) },
      { id: 'name', label: 'Name', cmp: byText((a) => a.name) },
      { id: 'last', label: 'Last run', cmp: byDate((a) => a.lastResult?.at ?? a.lastRunAt) },
    ],
    empty: { title: 'No automations yet.', text: 'Ask Kriya in the chat: “every weekday at 10, check my inbox and summarise it”.' },
    refresh: fresh,
  });
  fresh();
  return page;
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
