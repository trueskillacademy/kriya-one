// SET2 Sign-ins: one grid of tiles, one per account Kriya signs in to: the AI you already pay for (Claude, ChatGPT,
// Google Gemini: each opens its own sign-in, engine.js signInBox), Telegram, and publishing with Google (Firebase);
// Gmail and Instagram only once their connectors are there (Q1: no "coming soon" tiles). Its AI brain (Express): which
// of the signed-in AIs the assistant thinks with. Email & social: the connectors that are set up.
import { confirm } from '../../kit/kit.js';
import { icon } from '../../icons.js';
import { api } from '../core.js';
import { modeOf, reload, render, S } from '../state.js';
import { busy, every, h, live, msg, pill, restartNotice, say } from '../ui.js';
import { signInBox } from './engine.js';

/** The AIs by the names a business knows them by. */
export const AI_NAMES = { claude: 'Claude', codex: 'ChatGPT', agy: 'Google Gemini' };
const AI_PLAN = {
  claude: 'Your Claude account (Pro or Max).',
  codex: 'Your ChatGPT account (Plus, Pro or Business).',
  agy: 'Your Google account.',
};
const AI_IDS = ['claude', 'codex', 'agy'];
const chosenId = () => (S.engine.chosen ?? S.engine.running)?.id;
const aiList = () => AI_IDS.map((id) => S.engine.list.find((e) => e.id === id)).filter(Boolean);

/** One tile: a mark, a name, a line, its state, one action. */
function tile({ id, mark, name, line, state, kind, action, current = false, note = null }) {
  return h('li', { class: `signin-tile${current ? ' current' : ''}`, 'data-signin': id },
    h('span', { class: 'st-mark', 'aria-hidden': 'true' }, icon(mark)),
    h('span', { class: 'st-text' }, h('b', {}, name), h('span', { class: 'muted small' }, line), note ? h('span', { class: 'note small st-note', 'data-signin-tile-note': id }, note) : null),
    h('span', { class: 'st-foot' }, pill(kind, state), action));
}

export function signinsCard() {
  const $card = h('section', { class: 'card signins-card' });
  const $m = msg();
  const boxes = new Map(); // engine id → its sign-in box (made once: it keeps a sign-in going while another is looked at)
  let open = null; // the engine whose sign-in shows under the grid
  // NAT-AGY6 (C3) / NAT-CDX2: the registry's note for a "not signed in" (a sign-in only in the OS store, which Kriya's
  // sandbox can't read; or a check the guard can't run), shown on the tile itself, once per look at the card.
  let notes = {};
  api('/api/one/engines')
    .then((d) => {
      notes = Object.fromEntries((d?.engines ?? []).filter((x) => x.note).map((x) => [x.id, x.note]));
      if (Object.keys(notes).length) draw();
    })
    .catch(() => {});
  const boxOf = (e) => {
    if (!boxes.has(e.id)) boxes.set(e.id, signInBox({ ...e, label: AI_NAMES[e.id] ?? e.label }, async () => (await reload(), draw(), render()), { plain: modeOf() === 'express' }));
    return boxes.get(e.id);
  };
  const signOut = async (b, e) => {
    if (!(await confirm({ title: `Sign out of ${AI_NAMES[e.id]}?`, message: `Your assistant can’t use ${AI_NAMES[e.id]} until you sign in again. You can sign in again right away.`, ok: 'Sign out', danger: true }))) return;
    open = e.id;
    draw();
    await busy(b, () => boxOf(e).run('logout'));
  };
  const draw = () => {
    const ai = aiList();
    const cur = chosenId();
    const tg = S.telegram ?? {};
    const tgOn = !!(tg.owner && tg.on);
    const pub = S.publish?.account ?? null;
    const adv = modeOf() === 'advanced';
    const tiles = [
      ...ai.map((e) =>
        tile({
          id: e.id,
          mark: `engine-${e.id}`,
          name: AI_NAMES[e.id],
          line: AI_PLAN[e.id],
          state: e.signedIn ? 'Signed in' : e.signedIn === null ? 'Not checked yet' : 'Not signed in',
          kind: e.signedIn ? 'ok' : 'off',
          current: e.id === cur,
          // The tile keeps the note's first sentence (the whole one is in the engine's sign-in box).
          note: e.signedIn || !notes[e.id] ? null : notes[e.id].replace(/^(.*?sign in once from Kriya\.).*$/s, '$1'),
          action: h('span', { class: 'st-acts' },
            h('button', { type: 'button', class: `small-btn${e.signedIn ? '' : ' primary'}`, 'data-act': `signin-open-${e.id}`, 'aria-expanded': String(open === e.id), onclick: () => ((open = open === e.id ? null : e.id), draw(), boxOf(e).check?.()) }, open === e.id ? 'Close' : e.signedIn ? 'Manage' : 'Sign in'),
            // NAT-AGY3: Sign out on the tile itself (asked first; the answer, and Force sign out if needed, in its box).
            e.signedIn ? h('button', { type: 'button', class: 'k-btn k-btn--sm k-btn--danger-quiet', 'data-act': `signin-signout-${e.id}`, 'aria-label': `Sign out of ${AI_NAMES[e.id]}`, onclick: (ev) => signOut(ev.currentTarget, e) }, 'Sign out') : null),
        }),
      ),
      tile({ id: 'telegram', mark: 'send', name: 'Telegram', line: 'Chat with your assistant from Telegram.', state: tgOn ? 'Connected' : tg.owner ? 'Paused' : 'Not connected', kind: tgOn ? 'ok' : 'off', action: h('a', { class: 'small', href: '#settings/signins/telegram' }, tgOn ? 'Manage ›' : 'Connect ›') }),
      tile({ id: 'firebase', mark: 'external-link', name: 'Publish with Google', line: 'Publish websites and apps with your Google account.', state: pub ? 'Signed in' : 'Not signed in', kind: pub ? 'ok' : 'off', action: h('a', { class: 'small', href: adv ? '#settings/signins/firebase' : '#settings/files/firebase' }, pub ? 'Manage ›' : 'Sign in ›') }),
      ...(S.connectors?.gmail ? [tile({ id: 'gmail', mark: 'message-square', name: 'Gmail', line: 'Your assistant can read and draft email.', state: 'Connected', kind: 'ok', action: h('a', { class: 'small', href: '#settings/signins/email' }, 'Details ›') })] : []),
      ...(S.connectors?.instagram ? [tile({ id: 'instagram', mark: 'sparkles', name: 'Instagram', line: 'Post and schedule from chat.', state: 'Connected', kind: 'ok', action: h('a', { class: 'small', href: '#settings/signins/email' }, 'Details ›') })] : []),
    ];
    const e = open ? ai.find((x) => x.id === open) : null;
    $card.replaceChildren(...[
      h('h2', {}, 'Sign-ins'),
      h('p', { class: 'muted small' }, 'Sign in once to the accounts your assistant uses. Pick the AI you already pay for: Claude, ChatGPT or Google Gemini.'),
      h('ul', { class: 'signin-grid', 'aria-label': 'Accounts' }, tiles),
      e ? h('div', { class: 'signin-open', 'data-signin-open': e.id }, h('h3', {}, `${AI_NAMES[e.id]} sign-in`), boxOf(e).el) : null,
      adv ? h('p', { class: 'muted small' }, 'Each computer’s own AI sign-ins are in its dialog under Your computers; the engines’ models and limits are under AI engines & models.') : null,
      $m,
    ].filter(Boolean));
  };
  draw();
  // A sign-in that finishes by itself (ChatGPT's device code) is heard here.
  every($card, () => (open && boxes.get(open)?.pace?.()) || 3000, () => open && boxes.get(open)?.poll?.());
  return live($card, draw);
}

/** Express › Your assistant › Its AI brain: which AI the assistant thinks with (a restart moves it, as in Advanced). */
export function brainCard() {
  const $m = msg();
  const $card = h('section', { class: 'card brain-card' });
  const draw = () => {
    const cur = chosenId();
    const ai = aiList();
    const local = cur === 'local' || !AI_IDS.includes(cur);
    $card.replaceChildren(...[
      h('h2', {}, 'Its AI brain'),
      h('p', { class: 'muted small' }, 'Which AI should your assistant use? You can switch any time; it restarts in a few seconds.'),
      local ? h('p', { class: 'note', 'data-brain': 'own' }, 'Your assistant uses your own model (set up under Advanced).') : null,
      h('ul', { class: 'signin-grid', 'aria-label': 'Which AI' }, ai.map((e) =>
        tile({
          id: e.id,
          mark: `engine-${e.id}`,
          name: AI_NAMES[e.id],
          line: e.id === cur ? 'Your assistant uses this now.' : e.signedIn ? 'Signed in and ready.' : 'Sign in first (Sign-ins).',
          state: e.id === cur ? 'In use' : e.signedIn ? 'Ready' : 'Not signed in',
          kind: e.id === cur ? 'ok' : e.signedIn ? 'off' : 'warn',
          current: e.id === cur,
          action: e.id === cur
            ? null
            : e.signedIn
              ? h('button', { type: 'button', class: 'small-btn primary', 'data-act': `brain-use-${e.id}`, onclick: (ev) => busy(ev.currentTarget, () => use(e)) }, 'Use this')
              : h('a', { class: 'small', href: '#settings/signins/accounts' }, 'Sign in ›'),
        }))),
      $m,
    ].filter(Boolean));
  };
  const use = async (e) => {
    try {
      const r = await api('/api/one/engine', { id: e.id, model: '', effort: 'medium' });
      await reload();
      if (r.restart && r.canRestart) return restartNotice($m, `Your assistant restarts to use ${AI_NAMES[e.id]}…`);
      draw();
      render();
      say($m, r.restart ? `Saved. Your assistant uses ${AI_NAMES[e.id]} after its next restart.` : `Your assistant uses ${AI_NAMES[e.id]}.`, 'ok');
    } catch (err) {
      say($m, err.message, 'err');
    }
  };
  draw();
  return live($card, draw);
}

/** Email & social: the connectors that are set up (shown only then). */
export function connectorsCard() {
  const c = S.connectors ?? {};
  return h('section', { class: 'card' },
    h('h2', {}, 'Email & social'),
    h('ul', { class: 'signin-grid' },
      c.gmail ? tile({ id: 'gmail', mark: 'message-square', name: 'Gmail', line: 'Your assistant can read your email and write drafts; it asks you before it sends anything.', state: 'Connected', kind: 'ok', action: null }) : null,
      c.instagram ? tile({ id: 'instagram', mark: 'sparkles', name: 'Instagram', line: 'Post and schedule from chat.', state: 'Connected', kind: 'ok', action: null }) : null),
    h('p', { class: 'muted small' }, 'To change an account, ask your assistant in chat.'));
}
