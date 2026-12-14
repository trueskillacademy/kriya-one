// Kriya One → Settings → Accounts → GitHub (GH1, GH2: server/githubaccount.ts, docs/kriya-one/GITHUB.md).
import { button, chip, confirm, statusDot } from '../../kit/kit.js';
import { liveDownloadSlot } from '../../downloads.js';
import { api, panelCall } from '../core.js';
import { patch } from '../../kit/live.js';
import { S } from '../state.js';
import { authLink, busy, copyBtn, every, h, live, msg, say } from '../ui.js';
import { qrLib, qrSvg } from './phone.js';
import { canHostSignIn, openMachineSignin, signinPanelEl, SIGNIN_ENGINES } from './machinesignin.js';

// "Sign in to GitHub" with GitHub CLI (GH2): the server runs `gh auth login --web` itself, in its own private folder;
// the card shows GitHub's page, the one-time code (Copy), a QR code, and sees the sign-in finish by itself (it asks
// every 2 s while a code waits). Signed in: the account, its permissions (gh's scopes), where it came from, when it
// was last used, Sign out (gh auth logout, revoked at GitHub; the link to remove GitHub CLI's grant there). A `gh auth
// login` made in the Developer terminal is offered ("Use this GitHub sign-in for Kriya's workers too"). An
// organisation's own GitHub App is an optional setting. Host workers on a joined machine use its own GitHub login if it
// has one, otherwise this sign-in (no setting). The token never reaches this page. Patched in place (web/kit/live.js). The engines per
// machine (EN3) are the card after it, engineAccountsCard.
const when = (iso) => new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const time = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const ext = (href, label, attrs = {}) => h('a', { href, target: '_blank', rel: 'noopener noreferrer', ...attrs }, label);
const SCOPES = { repo: 'your repositories (read and push)', 'read:org': 'see your organisations', gist: 'gists', workflow: 'GitHub Actions workflows' };
const PREPARING = 'Preparing GitHub sign-in…';
const scopeWords = (s) => s.map((x) => SCOPES[x] ?? x).join(' · ');

export function githubCard() {
  const $card = h('div', { class: 'card', id: 'github' });
  const $m = msg();
  const $ghDl = liveDownloadSlot({
    id: 'tool:gh',
    call: panelCall,
    onDone: () => void refresh(true).catch(() => {}),
    compact: true,
    dataKey: 'dl-gh',
  });
  let shown = '';
  let workflow = false;
  let machines = null;

  const refresh = async (force = false) => {
    const v = await api('/api/one/accounts/github');
    if (!force && JSON.stringify(v) === shown) return;
    S.github = v;
    draw();
  };
  const loadMachines = async () => {
    try {
      const r = await api('/api/one/machines');
      const next = (r.machines ?? []).filter((x) => !x.revokedAt).map((x) => ({ id: x.id, label: x.label, online: !!x.online }));
      if (JSON.stringify(next) !== JSON.stringify(machines)) (machines = next), draw();
    } catch {
      if (machines === null) (machines = []), draw();
    }
  };
  const run = (btn, path, ok, body = {}) =>
    busy(btn, async () => {
      try {
        S.github = await api(path, body);
        draw();
        if (ok) say($m, typeof ok === 'function' ? ok(S.github) : ok, 'ok');
      } catch (err) {
        await refresh(true).catch(() => {});
        say($m, err.message, 'err');
      }
    });

  const head = (G) => [
    h('h2', {}, 'GitHub'),
    h('p', { class: 'muted small', 'data-key': 'about' }, 'Let the assistant and its workers put what they build on GitHub. Pushes still go through your approvals as before.'),
    h('p', { class: 'small gh-how', 'data-key': 'how' },
      G.method === 'app' && G.org
        ? `Signs in with your organisation’s own GitHub App (${G.org.app ? `“${G.org.app}”, ` : ''}Client ID ${G.org.clientId}). Kriya keeps the sign-in on this computer. The assistant can use git and gh with it; it never sees the token.`
        : 'Signs in with GitHub CLI (GitHub’s own app). Kriya keeps the sign-in on this computer. The assistant can use git and gh with it; it never sees the token.'),
  ];

  // NAT-GH1: with no GitHub CLI on this computer yet, the server downloads it first (pinned, checked): the button says so.
  const startBtn = (label, preparing = false) =>
    h('button', {
      type: 'button',
      class: 'primary',
      'data-act': 'start',
      disabled: preparing || undefined,
      onclick: (e) => {
        const btn = e.currentTarget;
        const slow = setTimeout(() => btn.isConnected && (btn.textContent = PREPARING), 400);
        void run(btn, '/api/one/accounts/github/start', null, { workflow }).finally(() => {
          clearTimeout(slow);
          if (btn.isConnected && btn.textContent === PREPARING) btn.textContent = label;
        });
      },
    }, preparing ? PREPARING : label);

  const permissions = () =>
    h('fieldset', { class: 'gh-perms small', 'data-key': 'perms' },
      h('legend', {}, 'What Kriya may do on GitHub'),
      h('label', { class: 'gh-perm' }, h('input', { type: 'radio', name: 'gh-perms', value: 'push', checked: !workflow, onchange: () => (workflow = false) }), h('span', {}, h('b', {}, 'Fewer permissions'), ': only what pushing needs (your repositories; GitHub CLI also always asks to see your organisations and gists)')),
      h('label', { class: 'gh-perm' }, h('input', { type: 'radio', name: 'gh-perms', value: 'workflow', checked: workflow, onchange: () => (workflow = true) }), h('span', {}, 'Also change GitHub Actions workflows (.github/workflows)')));

  const importOffer = (G) =>
    h('div', { class: 'pairbox gh-import', 'data-key': 'import' },
      h('p', {}, 'GitHub CLI is signed in as ', h('b', {}, `@${G.terminal.login}`), ' in the Developer terminal.'),
      h('div', { class: 'row' }, h('button', { type: 'button', class: 'primary', 'data-act': 'import', onclick: (e) => run(e.currentTarget, '/api/one/accounts/github/import', (v) => `Kriya’s workers now use @${v.account?.login}.`) }, 'Use this GitHub sign-in for Kriya’s workers too')),
      h('p', { class: 'muted small' }, 'Kriya copies it into its own private folder on this computer. The terminal keeps its own; the assistant still never sees it.'));

  const signedOut = (G) => [
    h('p', { 'data-key': 'state' }, h('span', { class: 'pill' }, 'Not signed in')),
    G.error ? h('p', { class: 'msg err', 'data-key': 'error' }, G.error) : null,
    G.terminal ? importOffer(G) : null,
    G.method === 'gh' ? permissions() : null,
    h('div', { class: 'row', 'data-key': 'actions' }, startBtn(G.terminal ? 'Sign in with another account' : 'Sign in to GitHub', !!G.preparing)),
    G.preparing ? h('p', { class: 'muted small', 'data-key': 'preparing', 'data-gh-preparing': '' }, 'Getting GitHub CLI ready on this computer (a one-time download from GitHub, checked before use). The code appears here in a moment.') : null,
  ];

  const waiting = (G) => {
    const p = G.pending;
    const $qr = h('div', { class: 'qr', role: 'img', 'aria-label': `QR code for ${p.verificationUri}` });
    qrLib().then((q) => $qr.replaceChildren(qrSvg(q, p.verificationUri))).catch(() => $qr.replaceChildren(h('span', { class: 'muted small' }, 'Open the link instead.')));
    return [
      h('div', { class: 'pairbox', 'data-key': 'pending' },
        h('b', {}, 'Sign in on GitHub'),
        h('ol', { class: 'small gh-steps' },
          h('li', {}, 'Copy this code:',
            h('div', { class: 'row' }, h('p', { class: 'devcode', 'aria-label': 'One-time code', 'data-code': '' }, p.userCode), copyBtn(p.userCode, 'Copy'))),
          h('li', {}, 'Open GitHub, on this computer or your phone, and enter it there:',
            h('div', { class: 'row gh-open' }, authLink(p.verificationUri, h('button', { type: 'button', class: 'primary' }, 'Open GitHub'), { 'data-link': '' }), $qr)),
          h('li', {}, 'Press ', h('b', {}, 'Authorize github'), ' (that is GitHub CLI).')),
        h('p', { class: 'muted small' }, `This page sees the sign-in finish by itself. The code works until ${time(p.expiresAt)}.`),
        h('div', { class: 'row' }, h('button', { type: 'button', class: 'link', 'data-act': 'cancel', onclick: (e) => run(e.currentTarget, '/api/one/accounts/github/cancel', 'Cancelled: nothing was signed in.') }, 'Cancel'))),
    ];
  };

  const access = (a) => {
    if (a.kind === 'gh' || a.kind === 'oauth') return a.scopes.length ? scopeWords(a.scopes) : 'No permissions';
    if (!a.repos.length) return 'No repositories yet: choose them on GitHub';
    return a.repos.map((r) => (r.selection === 'all' ? `All repositories of ${r.owner}` : `${r.count === null ? 'Chosen repositories' : plural(r.count, 'chosen repository', 'chosen repositories')} of ${r.owner}`)).join(' · ');
  };
  const how = (a) => (a.kind === 'gh' ? (a.source === 'terminal' ? 'GitHub CLI, from the Developer terminal' : 'GitHub CLI') : a.refreshExpiresAt ? `Your organisation’s app; renews every 8 hours (sign in again after ${when(a.refreshExpiresAt)} if unused)` : a.expiresAt ? `Runs out ${when(a.expiresAt)}` : 'Your organisation’s app');

  const signedIn = (G) => {
    const a = G.account;
    const expired = G.state === 'expired';
    return [
      h('p', { 'data-key': 'state' },
        expired ? h('span', { class: 'pill err' }, 'Signed out by GitHub') : h('span', { class: 'pill ok' }, 'Signed in'), ' as ',
        ext(`https://github.com/${encodeURIComponent(a.login)}`, h('b', {}, a.name ? `${a.name} (@${a.login})` : `@${a.login}`))),
      expired ? h('p', { class: 'msg err', 'data-key': 'expired' }, 'GitHub no longer accepts this sign-in (it wasn’t used for months, or it was revoked on GitHub). Sign in again.') : null,
      h('dl', { class: 'facts small', 'data-key': 'facts' },
        h('dt', {}, 'May use'), h('dd', { 'data-access': '' }, access(a)),
        h('dt', {}, 'Signed in with'), h('dd', {}, how(a)),
        h('dt', {}, 'Signed in'), h('dd', {}, when(a.signedInAt)),
        h('dt', {}, 'Last used'), h('dd', {}, a.lastUsedAt ? when(a.lastUsedAt) : 'Not used yet')),
      h('div', { class: 'row', 'data-key': 'actions' },
        expired ? startBtn('Sign in again') : null,
        a.kind === 'app' ? ext(G.manageUrl, h('button', { type: 'button' }, 'Choose repositories')) : null,
        h('button', { type: 'button', class: 'danger', 'data-act': 'signout', onclick: async (e) => {
          const btn = e.currentTarget;
          if (await confirm({ title: 'Sign out of GitHub?', message: 'Kriya signs GitHub CLI out here, asks GitHub to cancel the sign-in and deletes its private copy. The assistant can’t push to GitHub until you sign in again.', ok: 'Sign out', danger: true }))
            run(btn, '/api/one/accounts/github/signout', (v) => (v.revoked ? 'Signed out, and cancelled on GitHub. To remove GitHub CLI’s access completely, see GitHub → Settings → Applications.' : 'Signed out here. You can also remove the access on GitHub → Settings → Applications.'));
        } }, 'Sign out'),
        ext(G.manageUrl || 'https://github.com/settings/applications', 'Review on GitHub', { class: 'small', 'data-key': 'review' })),
    ];
  };

  // An organisation's own GitHub App (optional): its Client ID. Changed only while signed out.
  const orgApp = (G) => {
    const $id = h('input', { type: 'text', name: 'gh-client-id', placeholder: 'Iv23li…', value: G.org?.clientId ?? '', autocomplete: 'off', spellcheck: 'false' });
    const $slug = h('input', { type: 'text', name: 'gh-app', placeholder: 'your-app (optional)', value: G.org?.app ?? '', autocomplete: 'off', spellcheck: 'false' });
    const locked = G.state !== 'signed-out';
    return h('details', { class: 'small', 'data-key': 'org', open: G.method === 'app' ? '' : null },
      h('summary', {}, 'Use your organisation’s own GitHub App instead'),
      h('p', { class: 'muted' }, 'Optional. For an organisation that wants its own app (Device Flow switched on in its settings): its Client ID from the app’s page on GitHub. Without one, Kriya uses GitHub CLI.'),
      h('div', { class: 'gh-org' }, h('label', {}, 'Client ID', $id), h('label', {}, 'App name (github.com/apps/…)', $slug)),
      locked ? h('p', { class: 'muted' }, 'Sign out first to change this.') : null,
      h('div', { class: 'row' },
        h('button', { type: 'button', disabled: locked, 'data-act': 'org-save', onclick: (e) => run(e.currentTarget, '/api/one/accounts/github/org', 'Saved: Kriya signs in with your organisation’s app.', { clientId: $id.value, app: $slug.value }) }, 'Save'),
        G.method === 'app' ? h('button', { type: 'button', class: 'link', disabled: locked, 'data-act': 'org-clear', onclick: (e) => run(e.currentTarget, '/api/one/accounts/github/org', 'Kriya signs in with GitHub CLI again.', { clientId: '' }) }, 'Use GitHub CLI instead') : null));
  };

  // Part 3: joined machines. Host workers use the machine's own GitHub login if it has one, else this sign-in through
  // Kriya Host (GH2b: no setting).
  const hostMachines = () => {
    if (!machines?.length) return null;
    return h('section', { class: 'gh-hosts', 'data-key': 'hosts' },
      h('h3', {}, 'Host workers on your machines'),
      h('p', { class: 'muted small' }, 'Host workers use the machine’s own GitHub login if it has one, otherwise this sign-in. With this sign-in, Kriya Host asks Kriya for it at each push or gh command, for that one command, and never writes it on the machine.'));
  };

  const notes = h('details', { class: 'small', 'data-key': 'notes' },
    h('summary', {}, 'Which GitHub sign-in is used'),
    h('ol', { class: 'small' },
      h('li', {}, 'A ', h('code', {}, 'GH_TOKEN'), ' you let commands use (Security & logins → Secrets) comes first.'),
      h('li', {}, 'Then this sign-in, for the assistant’s and its workers’ git and gh.'),
      h('li', {}, 'A ', h('code', {}, 'gh auth login'), ' you run yourself in the Developer terminal stays that terminal’s own until you choose “Use this GitHub sign-in for Kriya’s workers too”.')));

  const draw = () => {
    const G = S.github;
    shown = JSON.stringify(G);
    const body = G.state === 'waiting' && G.pending ? waiting(G) : G.account ? signedIn(G) : signedOut(G);
    patch($card, [...head(G), $ghDl, ...body, orgApp(G), hostMachines(), notes, $m]);
  };
  S.github ??= { method: 'gh', org: null, state: 'signed-out', manageUrl: '' };
  draw();
  void refresh(true).catch(() => {});
  void loadMachines();
  let round = 0;
  every($card, 2000, () => (S.github?.state === 'waiting' || S.github?.preparing || ++round % 15 === 0 ? (round % 15 === 0 && void loadMachines(), refresh()) : null));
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
