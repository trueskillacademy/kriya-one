// Kriya One → Settings → Devices → Telegram (server/telegram.ts, docs/kriya-one/TELEGRAM.md).
import { confirm } from '../../kit/kit.js';
import { api } from '../core.js';
import { patch } from '../../kit/live.js';
import { S } from '../state.js';
import { busy, copyBtn, every, h, live, msg, say } from '../ui.js';

// Three steps: make a bot with @BotFather, paste its token (kept by the server only, never shown again), pair the
// chat with a one-time link. Then the state: the bot, the paired chat, the last message, messages ignored from other
// chats; the on/off switch, Test, Unpair, and (folded) Remove the bot. Patched in place (web/kit/live.js): a poll every
// 10 s, every 2 s while a pairing link waits, so "Paired" shows by itself.
const when = (iso) => new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

let pairing = null; // {link, command, expiresAt}: the open pairing link, kept in this page only (the server keeps a hash)

export function telegramCard() {
  const $card = h('div', { class: 'card', id: 'telegram' });
  const $m = msg();
  const $token = h('input', { id: 'telegram-token', name: 'telegram-token', type: 'password', autocomplete: 'off', autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false', required: '', placeholder: '123456789:AA…', 'aria-describedby': 'telegram-token-hint', 'data-transient': '' });
  const $connect = h('button', { class: 'primary', type: 'submit' }, 'Connect');
  const $on = h('input', { type: 'checkbox', switch: '', name: 'telegram-on', id: 'telegram-on' });
  let shown = '';

  const refresh = async (force = false) => {
    const v = await api('/api/one/telegram');
    if (!force && JSON.stringify(v) === shown) return;
    S.telegram = v;
    draw();
  };
  const run = (btn, fn, ok) =>
    busy(btn, async () => {
      try {
        const r = await fn();
        if (r && typeof r === 'object' && 'configured' in r) S.telegram = r;
        draw();
        say($m, typeof ok === 'function' ? ok(r) : ok, 'ok');
      } catch (err) {
        await refresh(true).catch(() => {});
        say($m, err.message, 'err');
      }
    });

  // ---- made once: the heading, the token form (its field keeps what is typed), the switch
  const $head = [
    h('h2', {}, 'Telegram'),
    h('p', { class: 'muted small' }, 'Talk to the assistant from Telegram: your messages go into the same conversation as here, and its replies come back to Telegram. Only the one chat you pair is heard; approvals stay here.'),
  ];
  const $form = h('form', { 'data-key': 'token', 'aria-labelledby': 'telegram-steps', onsubmit: (e) => (e.preventDefault(), run($connect, async () => {
    const v = await api('/api/one/telegram/token', { token: $token.value.trim() });
    $token.value = '';
    return v;
  }, (v) => `Connected as @${v.bot.username}. Now pair your chat.`)) },
    h('ol', { class: 'small', id: 'telegram-steps' },
      h('li', {}, 'In Telegram, open ', h('a', { href: 'https://t.me/BotFather', target: '_blank', rel: 'noopener' }, '@BotFather'), ' and send ', h('code', {}, '/newbot'), '.'),
      h('li', {}, 'Give it a name, then a username that ends in ', h('code', {}, 'bot'), ' (e.g. ', h('code', {}, 'asha_kriya_bot'), ').'),
      h('li', {}, 'BotFather answers with a token. Copy it and paste it here.')),
    h('label', { for: 'telegram-token' }, 'Bot token'),
    h('div', { class: 'row' }, h('span', { class: 'grow' }, $token), $connect),
    h('p', { class: 'muted small', id: 'telegram-token-hint' }, 'Kept on this machine by Kriya One itself, never shown again and never given to the assistant.'));
  $on.onchange = () => {
    const on = $on.checked;
    busy($on, async () => {
      try {
        S.telegram = await api('/api/one/telegram/on', { on });
        if (!on) pairing = null;
        draw();
        say($m, on ? 'Telegram is on.' : 'Telegram is off: nothing comes in or goes out.', 'ok');
      } catch (err) {
        $on.checked = !on;
        say($m, err.message, 'err');
      }
    });
  };
  const $switch = h('label', { class: 'switch', for: 'telegram-on', 'data-key': 'on' }, $on, h('span', {}, 'On'));

  const statusLine = (T) => {
    const pills = [];
    if (!T.on) pills.push(h('span', { class: 'pill' }, 'off'));
    else if (T.polling === 'ok') pills.push(h('span', { class: 'pill ok' }, 'listening'));
    else if (T.polling === 'stopped') pills.push(h('span', { class: 'pill err' }, 'stopped'));
    else pills.push(h('span', { class: 'pill' }, T.polling === 'retrying' ? 'reconnecting' : 'starting'));
    return h('p', { 'data-key': 'bot' }, 'Bot ', h('a', { href: `https://t.me/${T.bot.username}`, target: '_blank', rel: 'noopener' }, h('b', {}, `@${T.bot.username}`)), ' ', ...pills);
  };

  const facts = (T) =>
    h('dl', { class: 'facts small', 'data-key': 'facts' },
      h('dt', {}, 'Paired chat'), h('dd', {}, T.owner ? `${T.owner.name}${T.owner.username ? ` (@${T.owner.username})` : ''}, since ${when(T.owner.pairedAt)}` : 'none yet'),
      h('dt', {}, 'Last message'), h('dd', {}, T.last ? `${T.last.dir === 'in' ? 'from Telegram' : 'to Telegram'}: ${T.last.what}, ${when(T.last.at)}` : 'none yet'),
      T.ignored ? [h('dt', {}, 'Ignored'), h('dd', {}, `${T.ignored.count} message${T.ignored.count === 1 ? '' : 's'} from other chats (last ${when(T.ignored.lastAt)})`)] : null);

  const pairBox = (T) => {
    if (!pairing) return null;
    if (T.owner) return h('div', { class: 'pairbox done', 'data-key': 'pair-done' }, h('p', {}, h('span', { class: 'pill ok' }, 'Paired'), ` with ${T.owner.name}.`), h('div', { class: 'row' }, h('button', { type: 'button', 'data-act': 'pair-done', onclick: () => ((pairing = null), draw()) }, 'Done')));
    if (!T.pairing) return h('div', { class: 'row', 'data-key': 'pair-gone' }, h('p', { class: 'msg err' }, 'That link expired before it was used. Make a new one.'), h('button', { type: 'button', 'data-act': 'pair-again', onclick: () => ((pairing = null), draw()) }, 'OK'));
    return h('div', { class: 'pairbox', 'data-key': 'pairing' },
      h('b', {}, 'Pair your Telegram'),
      h('ol', { class: 'small' },
        h('li', {}, 'On the phone or computer where you use Telegram, open this link and press ', h('b', {}, 'Start'), ':',
          h('div', { class: 'row' }, h('a', { class: 'url grow', href: pairing.link, target: '_blank', rel: 'noopener', 'data-link': '' }, pairing.link), copyBtn(pairing.link, 'Copy link'))),
        h('li', {}, 'Or send the bot this message: ', h('code', {}, pairing.command), '.')),
      h('p', { class: 'muted small' }, `Works once, until ${when(pairing.expiresAt)}. Only the chat that sends it is heard from then on. Waiting…`),
      h('div', { class: 'row' }, h('button', { class: 'link', type: 'button', 'data-act': 'pair-cancel', onclick: (e) => run(e.currentTarget, async () => {
        pairing = null;
        return api('/api/one/telegram/pair', undefined, 'DELETE');
      }, 'Pairing cancelled.') }, 'Cancel')));
  };

  const actions = (T) =>
    h('div', { class: 'row', 'data-key': 'actions' },
      T.owner || pairing ? null : h('button', { class: 'primary', type: 'button', 'data-act': 'pair', disabled: !T.on, onclick: (e) => run(e.currentTarget, async () => (pairing = await api('/api/one/telegram/pair', {})), 'A pairing link is ready: open it in Telegram.') }, 'Pair my chat'),
      h('button', { type: 'button', 'data-act': 'test', disabled: !T.on, onclick: (e) => run(e.currentTarget, () => api('/api/one/telegram/test', {}), (r) => r.text) }, 'Test'),
      T.owner ? h('button', { type: 'button', 'data-act': 'unpair', onclick: async (e) => {
        const btn = e.currentTarget;
        if (await confirm({ title: `Unpair ${T.owner.name}?`, message: 'The bot stops listening to that chat. To use Telegram again, pair a chat again.', ok: 'Unpair', danger: true })) run(btn, () => api('/api/one/telegram/unpair', {}), 'Unpaired: the bot listens to nobody now.');
      } }, 'Unpair') : null);

  const remove = h('details', { 'data-key': 'remove' },
    h('summary', { class: 'small' }, 'Another bot, or remove it'),
    h('p', { class: 'small muted' }, 'Removing forgets the token and the paired chat here. To stop the bot for good, also send /deletebot to @BotFather (or /revoke for a new token).'),
    h('button', { type: 'button', class: 'danger', 'data-act': 'disconnect', onclick: async (e) => {
      const btn = e.currentTarget;
      if (await confirm({ title: 'Remove the Telegram bot?', message: 'Kriya forgets its token and the paired chat. You can connect a bot again any time.', ok: 'Remove', danger: true })) {
        pairing = null;
        run(btn, () => api('/api/one/telegram', undefined, 'DELETE'), 'Removed: Telegram is not set up now.');
      }
    } }, 'Remove the bot'));

  const draw = () => {
    const T = S.telegram;
    shown = JSON.stringify(T);
    if (!T?.configured) return patch($card, [...$head, $form, $m]);
    $on.checked = T.on;
    patch($card, [
      ...$head,
      statusLine(T),
      T.error ? h('p', { class: 'msg err', 'data-key': 'error' }, T.error) : null,
      $switch,
      facts(T),
      pairBox(T),
      actions(T),
      remove,
      $m,
    ]);
  };
  S.telegram ??= { configured: false };
  draw();
  let round = 0;
  every($card, 2000, () => (pairing || ++round % 5 === 0 ? refresh() : null));
  return live($card, () => JSON.stringify(S.telegram) !== shown && draw());
}
