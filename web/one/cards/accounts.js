// Kriya One → Settings → Accounts → GitHub (GH1, server/githubaccount.ts, docs/kriya-one/GITHUB.md).
import { button, chip, confirm, statusDot } from '../../kit/kit.js';
import { api } from '../core.js';
import { patch } from '../../kit/live.js';
import { S } from '../state.js';
import { busy, copyBtn, every, h, live, msg, say } from '../ui.js';
import { qrLib, qrSvg } from './phone.js';
import { canHostSignIn, openMachineSignin, signinPanelEl, SIGNIN_ENGINES } from './machinesignin.js';

// "Sign in to GitHub" with a link and a code (GitHub's device flow): the card shows GitHub's page and a short code;
// the user types the code there, picks the repositories, and the card sees the sign-in finish by itself (it asks every
// 2 s while a code waits). Signed in: the account, the repositories or scopes, when it renews, when it was last used,
// Choose repositories, Sign out (revoked at GitHub). The token never reaches this page. Patched in place
// (web/kit/live.js). The engines per machine (EN3) are the card after it, engineAccountsCard.
const when = (iso) => new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const time = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function githubCard() {
  const $card = h('div', { class: 'card', id: 'github' });
  const $m = msg();
  let shown = '';

  const refresh = async (force = false) => {
    const v = await api('/api/one/accounts/github');
    if (!force && JSON.stringify(v) === shown) return;
    S.github = v;
    draw();
  };
  const run = (btn, path, ok) =>
    busy(btn, async () => {
      try {
        S.github = await api(path, {});
        draw();
        if (ok) say($m, typeof ok === 'function' ? ok(S.github) : ok, 'ok');
      } catch (err) {
        await refresh(true).catch(() => {});
        say($m, err.message, 'err');
      }
    });

  const $head = [
    h('h2', {}, 'GitHub'),
    h('p', { class: 'muted small' }, 'Let the assistant and its workers put what they build on GitHub. You sign in on GitHub’s own page with a short code and choose which repositories Kriya may use. The sign-in stays on this machine: the assistant never sees it, and pushes still go through your approvals as before.'),
  ];

  const startBtn = (label) => h('button', { type: 'button', class: 'primary', 'data-act': 'start', onclick: (e) => run(e.currentTarget, '/api/one/accounts/github/start') }, label);

  const signedOut = (G) => [
    h('p', { 'data-key': 'state' }, h('span', { class: 'pill' }, 'Not signed in')),
    G.error ? h('p', { class: 'msg err', 'data-key': 'error' }, G.error) : null,
    G.configured
      ? h('div', { class: 'row', 'data-key': 'actions' }, startBtn('Sign in to GitHub'))
      : h('p', { class: 'muted', 'data-key': 'not-set-up' }, 'Signing in to GitHub isn’t set up in this version of Kriya One yet. Until it is, a GitHub token in Security & logins → Secrets (GH_TOKEN, with “Commands may use this”) still works.'),
  ];

  const waiting = (G) => {
    const p = G.pending;
    const $qr = h('div', { class: 'qr', role: 'img', 'aria-label': `QR code for ${p.verificationUri}` });
    qrLib().then((q) => $qr.replaceChildren(qrSvg(q, p.verificationUri))).catch(() => $qr.replaceChildren(h('span', { class: 'muted small' }, 'Open the link instead.')));
    return [
      h('div', { class: 'pairbox', 'data-key': 'pending' },
        h('b', {}, 'Sign in on GitHub'),
        h('ol', { class: 'small gh-steps' },
          h('li', {}, 'Open GitHub’s sign-in page, on this computer or your phone:',
            h('div', { class: 'row gh-open' },
              h('a', { href: p.verificationUri, target: '_blank', rel: 'noopener noreferrer', 'data-link': '' }, h('button', { type: 'button', class: 'primary' }, 'Open github.com/login/device')),
              $qr)),
          h('li', {}, 'Enter this code there:',
            h('div', { class: 'row' }, h('p', { class: 'devcode', 'aria-label': 'One-time code', 'data-code': '' }, p.userCode), copyBtn(p.userCode, 'Copy code'))),
          h('li', {}, 'Press ', h('b', {}, 'Authorize'), ' and choose the repositories Kriya may use.')),
        h('p', { class: 'muted small' }, `This page sees the sign-in finish by itself. The code works until ${time(p.expiresAt)}.`),
        h('div', { class: 'row' }, h('button', { type: 'button', class: 'link', 'data-act': 'cancel', onclick: (e) => run(e.currentTarget, '/api/one/accounts/github/cancel', 'Cancelled: nothing was signed in.') }, 'Cancel'))),
    ];
  };

  const access = (a) => {
    if (a.kind === 'oauth') return a.scopes.length ? `Scopes: ${a.scopes.join(', ')}` : 'No scopes';
    if (!a.repos.length) return 'No repositories yet: choose them on GitHub';
    return a.repos.map((r) => (r.selection === 'all' ? `All repositories of ${r.owner}` : `${r.count === null ? 'Chosen repositories' : plural(r.count, 'chosen repository', 'chosen repositories')} of ${r.owner}`)).join(' · ');
  };
  const renews = (a) => {
    if (!a.expiresAt) return 'Doesn’t run out (until you sign out or revoke it on GitHub)';
    if (a.refreshExpiresAt) return `Renews by itself every 8 hours; sign in again after ${when(a.refreshExpiresAt)} if it isn’t used`;
    return `Runs out ${when(a.expiresAt)}`;
  };

  const signedIn = (G) => {
    const a = G.account;
    const expired = G.state === 'expired';
    return [
      h('p', { 'data-key': 'state' },
        expired ? h('span', { class: 'pill err' }, 'Signed out by GitHub') : h('span', { class: 'pill ok' }, 'Signed in'), ' as ',
        h('a', { href: `https://github.com/${encodeURIComponent(a.login)}`, target: '_blank', rel: 'noopener noreferrer' }, h('b', {}, a.name ? `${a.name} (@${a.login})` : `@${a.login}`))),
      expired ? h('p', { class: 'msg err', 'data-key': 'expired' }, 'GitHub no longer accepts this sign-in (it wasn’t used for months, or it was revoked on GitHub). Sign in again.') : null,
      h('dl', { class: 'facts small', 'data-key': 'facts' },
        h('dt', {}, 'Access'), h('dd', { 'data-access': '' }, access(a)),
        h('dt', {}, 'Sign-in'), h('dd', {}, renews(a)),
        h('dt', {}, 'Signed in'), h('dd', {}, when(a.signedInAt)),
        h('dt', {}, 'Last used'), h('dd', {}, a.lastUsedAt ? when(a.lastUsedAt) : 'Not used yet')),
      h('div', { class: 'row', 'data-key': 'actions' },
        expired ? startBtn('Sign in again') : null,
        a.kind === 'app' ? h('a', { href: G.manageUrl, target: '_blank', rel: 'noopener noreferrer' }, h('button', { type: 'button' }, 'Choose repositories')) : null,
        h('button', { type: 'button', class: 'danger', 'data-act': 'signout', onclick: async (e) => {
          const btn = e.currentTarget;
          if (await confirm({ title: 'Sign out of GitHub?', message: 'Kriya forgets the sign-in and asks GitHub to cancel it. The assistant can’t push to GitHub until you sign in again.', ok: 'Sign out', danger: true }))
            run(btn, '/api/one/accounts/github/signout', (v) => (v.revoked ? 'Signed out, and cancelled on GitHub.' : 'Signed out here. GitHub didn’t answer: you can also remove Kriya on github.com → Settings → Applications.'));
        } }, 'Sign out')),
    ];
  };

  const notes = h('details', { class: 'small', 'data-key': 'notes' },
    h('summary', {}, 'Which GitHub sign-in is used'),
    h('ol', { class: 'small' },
      h('li', {}, 'A ', h('code', {}, 'GH_TOKEN'), ' you let commands use (Security & logins → Secrets) comes first.'),
      h('li', {}, 'Then this sign-in, for the assistant’s and its workers’ git and gh.'),
      h('li', {}, 'A ', h('code', {}, 'gh auth login'), ' you run yourself in the Developer terminal stays that terminal’s own: the assistant’s commands never see it, and signing out here doesn’t touch it.')));

  const draw = () => {
    const G = S.github;
    shown = JSON.stringify(G);
    const body = G.state === 'waiting' && G.pending ? waiting(G) : G.account ? signedIn(G) : signedOut(G);
    patch($card, [...$head, ...body, notes, $m]);
  };
  S.github ??= { configured: false, state: 'signed-out', manageUrl: '' };
  draw();
  let round = 0;
  every($card, 2000, () => (S.github?.state === 'waiting' || ++round % 15 === 0 ? refresh() : null));
  return live($card, () => JSON.stringify(S.github) !== shown && draw());
}

// dev.5: Settings → Accounts → AI engines on your machines (EN3 joined to GH1). For each machine joined with Kriya
// Host: Claude Code, Codex and Antigravity, signed in or not, and the same inline "Sign in" (a link and a code,
// machinesignin.js) as Devices → Machines → the machine → Harnesses. The sign-in stays in the engine's own store on
// that machine. Installing an engine stays in Devices → Machines.
export function engineAccountsCard() {
  const $card = h('div', { class: 'card', id: 'engine-accounts' });
  const $m = msg();
  let M = null;
  let shown = '';
  const tell = (text, kind) => say($m, text, kind);
  const refresh = async () => {
    try {
      M = await api('/api/one/machines');
    } catch (err) {
      say($m, err.message, 'err');
      return;
    }
    const now = JSON.stringify(M?.machines ?? []);
    if (now !== shown) draw();
  };
  const engineRow = (mc, x) => {
    const signBtn = x?.installed && x.signedIn !== true
      ? button({
          label: 'Sign in',
          size: 'sm',
          variant: 'primary',
          icon: 'external-link',
          disabled: !mc.online,
          title: mc.online ? `Sign in to ${x.label} on ${mc.label}` : `${mc.label} is offline`,
          attrs: { name: 'account-signin', 'data-signin-engine': x.id, 'aria-label': `Sign in to ${x.label} on ${mc.label}` },
          onClick: () => {
            openMachineSignin(mc, x, { refresh, tell });
            draw();
          },
        })
      : null;
    const state = !x?.installed
      ? h('span', { class: 'muted small' }, 'Not installed (Devices → Machines)')
      : x.signedIn === true
        ? chip('Signed in', 'ok', { dot: true })
        : x.signedIn === false
          ? chip('Not signed in', 'warn')
          : chip('Unknown', 'neutral');
    return h(
      'li',
      { class: 'mc-harness', 'data-key': `acc-${mc.id}-${x.id}`, 'data-engine-account': x.id, 'data-state': x.installed ? 'installed' : 'missing', 'data-signed-in': x.signedIn === true ? '1' : x.signedIn === false ? '0' : '' },
      h('div', { class: 'mc-h-main' }, h('div', { class: 'mc-h-left' }, h('b', { class: 'mc-h-name' }, x.label)), h('div', { class: 'mc-h-right' }, state, signBtn)),
      x.installed ? signinPanelEl(mc, x, { refresh, tell }) : null,
    );
  };
  const draw = () => {
    const list = (M?.machines ?? []).filter((mc) => !mc.revokedAt);
    shown = JSON.stringify(M?.machines ?? []);
    const body = !M
      ? [h('p', { class: 'muted small', 'data-key': 'loading' }, 'Looking for your machines…')]
      : !list.length
        ? [h('p', { class: 'muted', 'data-key': 'none' }, 'No machine is joined yet. Join one in Devices → Machines; its AI engines then sign in here.')]
        : list.map((mc) => {
            const inv = (mc.harnessInventory ?? []).filter((x) => canHostSignIn(x.id));
            const rows = SIGNIN_ENGINES.map((id) => inv.find((x) => x.id === id) ?? { id, label: { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity' }[id], installed: false });
            return h('section', { class: 'eng-acc-machine', 'data-key': `acc-${mc.id}`, 'data-machine': mc.id },
              h('h3', {}, statusDot(mc.online ? 'ok' : 'neutral'), mc.label, mc.online ? null : h('span', { class: 'muted small' }, 'offline')),
              h('ul', { class: 'harness-list' }, ...rows.map((x) => engineRow(mc, x))));
          });
    patch($card, [
      h('h2', {}, 'AI engines on your machines'),
      h('p', { class: 'muted small' }, 'Claude Code, Codex and Antigravity on the machines you joined with Kriya Host sign in to your own accounts here, with a link and a code. The sign-in stays on that machine, in the engine’s own store: Kriya never sees it. Install an engine in Devices → Machines.'),
      ...body,
      $m,
    ]);
  };
  draw();
  void refresh();
  every($card, 5000, refresh);
  return $card;
}
