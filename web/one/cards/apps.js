// Kriya One → Settings → Sign-ins → Connected apps (server/sdk.ts, docs/sdk/README.md): the apps that may use this
// Kriya with a key of their own. A name and what it may do make a key, shown once with Copy; the list says when each was
// used last; Remove cuts one off at once. The key is only ever in this page's memory, until Done.
import { confirm } from '../../kit/kit.js';
import { api } from '../core.js';
import { busy, copyBtn, every, h, live, msg, say } from '../ui.js';

const MAY = [
  ['listen', 'Listen', 'Turn recordings the app sends into text.'],
  ['speak', 'Speak', 'Turn text into speech.'],
  ['worker', 'AI worker', 'Run one AI worker that can only use the app’s own actions. It uses your AI plan. On Claude, it knows the email of your account.'],
];
const LABEL = Object.fromEntries(MAY.map(([id, label]) => [id, label]));
const WORKER = { starting: ', its AI worker is starting', ready: ', its AI worker is ready', busy: ', its AI worker is working' };
const when = (iso) => new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** The installed apps that may use the microphone in the desktop app (server/appmic.ts, web/app/appmic.js). */
function micApps() {
  const $m = msg();
  const $box = h('div', { 'data-mic-list': '' });
  const draw = (apps) => $box.replaceChildren(apps.length ? h('ul', { class: 'list' }, apps.map((a) => h('li', { 'data-mic-app': a.slug },
    h('span', { class: 'apps-main' }, h('b', {}, a.name), h('span', { class: 'muted small' }, `Allowed since ${when(a.since)}`)),
    h('button', { type: 'button', class: 'small-btn', 'aria-label': `Take the microphone back from ${a.name}`, onclick: (e) => busy(e.currentTarget, async () => {
      try {
        await api(`/api/one/mic-apps/${encodeURIComponent(a.slug)}`, undefined, 'DELETE');
        await refresh();
        say($m, `${a.name} can’t use the microphone any more. It asks you again when it needs it.`, 'ok');
      } catch (err) {
        say($m, err.message, 'err');
      }
    }) }, 'Take back')))) : h('p', { class: 'muted small' }, 'No app may use it.'));
  let shown = '';
  const refresh = async () => {
    const { apps } = await api('/api/one/mic-apps');
    const key = JSON.stringify(apps);
    if (key !== shown) (shown = key), draw(apps);
  };
  const $el = h('section', { id: 'apps-mic', 'aria-label': 'Microphone' },
    h('h3', {}, 'Microphone'),
    h('p', { class: 'muted small' }, 'Apps you installed that may listen in Kriya’s desktop app. Each one asks you the first time. In a browser, the browser asks.'),
    $box, $m);
  return { $el, refresh };
}

export function appsCard() {
  const mic = micApps();
  const $m = msg();
  const $list = h('div', { 'data-apps-list': '' }, h('p', { class: 'muted small' }, 'Loading…'));
  const $new = h('div', { 'data-apps-new': '' });
  let shown = '';

  const refresh = async (force = false) => {
    const { apps } = await api('/api/one/sdk/apps');
    const key = JSON.stringify(apps);
    if (!force && key === shown) return;
    shown = key;
    draw(apps);
  };

  const row = (a) => {
    const remove = async (e) => {
      const btn = e.currentTarget;
      if (!(await confirm({ title: `Remove ${a.name}?`, message: 'Its key stops working at once, and its AI worker ends. To use the app again, make a new key.', ok: 'Remove', danger: true }))) return;
      await busy(btn, async () => {
        try {
          await api(`/api/one/sdk/apps/${encodeURIComponent(a.id)}`, undefined, 'DELETE');
          await refresh(true);
          say($m, `${a.name} is removed.`, 'ok');
          $name.focus();
        } catch (err) {
          say($m, err.message, 'err');
        }
      });
    };
    return h('li', { 'data-app': a.id },
      h('span', { class: 'apps-main' },
        h('b', {}, a.name),
        h('span', { class: 'muted small' }, a.permissions.map((p) => LABEL[p] ?? p).join(', ')),
        h('span', { class: 'muted small' }, a.connected ? `Connected now${WORKER[a.worker] ?? ''}` : a.lastUsed ? `Last used ${when(a.lastUsed)}` : 'Not used yet')),
      h('button', { type: 'button', class: 'small-btn', 'data-act': 'remove', 'aria-label': `Remove ${a.name}`, onclick: remove }, 'Remove'));
  };
  const draw = (apps) => {
    const at = $list.contains(document.activeElement) ? document.activeElement.closest('[data-app]')?.dataset.app : null;
    $list.replaceChildren(apps.length ? h('ul', { class: 'list' }, apps.map(row)) : h('p', { class: 'muted small' }, 'No app is connected.'));
    if (at) $list.querySelector(`[data-app="${CSS.escape(at)}"] button`)?.focus({ preventScroll: true });
  };

  // ---- made once: what is typed stays while the list is drawn again
  const $name = h('input', { id: 'apps-name', name: 'apps-name', class: 'text', type: 'text', maxlength: '60', required: true, autocomplete: 'off', placeholder: 'Live Captions' });
  const boxes = MAY.map(([id]) => h('input', { type: 'checkbox', name: `apps-may-${id}`, value: id }));
  const $make = h('button', { class: 'primary', type: 'submit' }, 'Create key');

  const showKey = ({ key, app }) => {
    const $key = h('code', { class: 'apps-key', tabindex: '0', 'aria-label': `Key for ${app.name}` }, key);
    const $done = h('button', { type: 'button', class: 'small-btn', 'data-act': 'done', onclick: () => ($new.replaceChildren(), $name.focus()) }, 'Done');
    $new.replaceChildren(h('section', { class: 'apps-new', 'aria-label': `The key for ${app.name}` },
      h('b', {}, `The key for ${app.name}`),
      h('p', { class: 'small' }, 'Copy it now and paste it into the app. Kriya shows it only this once.'),
      $key,
      h('div', { class: 'row' }, copyBtn(key), $done)));
    $new.querySelector('button').focus();
  };
  const create = (e) => {
    e.preventDefault();
    return busy($make, async () => {
      try {
        const permissions = boxes.filter((b) => b.checked).map((b) => b.value);
        if (!permissions.length) throw new Error('Choose what the app may do.');
        const r = await api('/api/one/sdk/apps', { name: $name.value, permissions });
        $name.value = '';
        for (const b of boxes) b.checked = false;
        await refresh(true);
        say($m, '');
        showKey(r);
      } catch (err) {
        say($m, err.message, 'err');
      }
    });
  };

  const $card = h('div', { class: 'card', id: 'apps' },
    h('h2', {}, 'Connected apps'),
    h('p', { class: 'muted small' }, 'Let an app you made or trust use this Kriya for speech, or for an AI worker of its own. Each app gets its own key. It can’t see your chats, files or settings.'),
    $list,
    h('h3', {}, 'Connect an app'),
    h('form', { onsubmit: create },
      h('label', { for: 'apps-name' }, 'Name of the app'),
      $name,
      h('fieldset', { class: 'apps-may' }, h('legend', {}, 'It may'),
        MAY.map(([, label, about], i) => h('label', {}, boxes[i], h('span', {}, h('b', {}, label), h('span', { class: 'muted small' }, about))))),
      h('div', { class: 'row' }, $make)),
    $new,
    $m,
    mic.$el);

  refresh(true).catch((err) => $list.replaceChildren(h('p', { class: 'msg err' }, err.message)));
  mic.refresh().catch(() => mic.$el.remove());
  const both = () => Promise.all([refresh(), mic.refresh()]);
  every($card, 10_000, both);
  return live($card, both);
}
