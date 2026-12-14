// Kriya One → Settings → Accounts → Firebase / Google Cloud (PUB1, server/publish.ts).
// Keeps ONLY the server-side provider sign-in (link + code via `firebase login --no-localhost`, or a least-privilege
// service account JSON key). Individual apps keep their own stack, Firebase project/site, URL, and release history on
// the app itself. Tokens stay sealed on this machine (.one/publish-secrets.json) and never reach the browser or assistant.
import { chip, confirm } from '../../kit/kit.js';
import { liveDownloadSlot } from '../../downloads.js';
import { patch } from '../../kit/live.js';
import { api, panelCall } from '../core.js';
import { S } from '../state.js';
import { authLink, busy, copyBtn, every, h, live, msg, say } from '../ui.js';

// NAT-FB1: a computer without the Firebase CLI gets Kriya's own (pinned firebase-tools) on the first sign-in.
const PREPARING = 'Preparing Firebase tools…';
const when = (iso) =>
  iso ? new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';

export function firebaseCard() {
  const $card = h('div', { class: 'card', id: 'firebase', 'data-firebase-account': '' });
  const $m = msg();
  const $fbDl = liveDownloadSlot({
    id: 'tool:firebase',
    call: panelCall,
    onDone: () => void refresh(true).catch(() => {}),
    compact: true,
    dataKey: 'dl-firebase',
  });

  // Persistent inputs so live polling never drops focus or typed text
  const $code = h('input', {
    name: 'fb-auth-code',
    'data-transient': '',
    autocomplete: 'off',
    placeholder: 'Paste the authorization code here',
    'aria-label': 'Firebase authorization code',
  });
  const $saJson = h('textarea', {
    name: 'fb-sa-json',
    'data-transient': '',
    rows: 5,
    placeholder: '{\n  "type": "service_account",\n  "project_id": "my-app",\n  "client_email": "…"\n}',
    'aria-label': 'Service account JSON key',
  });

  let V = null;
  let shown = '';

  const syncSummary = (v) => {
    if (!v) return;
    S.publish = {
      connected: Boolean(v.connected),
      mode: v.mode ?? null,
      account: v.account ?? null,
      defaultProjectId: v.defaultProjectId || null,
    };
  };

  const refresh = async (force = false) => {
    const v = await api('/api/one/accounts/firebase');
    const key = JSON.stringify(v);
    V = v;
    syncSummary(v);
    if (!force && key === shown) return;
    shown = key;
    draw();
  };

  const act = (btn, fn, okMsg) =>
    busy(btn, async () => {
      try {
        const r = await fn();
        if (r && typeof r === 'object' && 'connected' in r) {
          V = { ...V, ...r };
          shown = JSON.stringify(V);
          syncSummary(V);
        }
        draw();
        if (okMsg) say($m, typeof okMsg === 'function' ? okMsg(r) : okMsg, 'ok');
      } catch (err) {
        say($m, err.message, 'err');
      }
    });

  const $head = [
    h('h2', {}, 'Firebase / Google Cloud'),
    h('p', { class: 'muted small' }, 'Sign in once with your own Google / Firebase account so Kriya can put individual apps online when you ask. Each app picks its own Firebase project and site in its own Publish / Status panel. Credentials stay sealed on this machine and are never readable by the assistant.'),
  ];

  const signedInBody = (v) => {
    const modeLabel = v.mode === 'service-account' ? 'Least-privilege service account' : 'Google sign-in (link + code)';
    return [
      h('p', { class: 'fb-state', 'data-key': 'state' }, chip('Signed in', 'ok', { dot: true }), ' ', h('span', { class: 'muted small' }, modeLabel)),
      h('dl', { class: 'fb-facts small', 'data-key': 'facts' },
        h('dt', {}, 'Account'),
        h('dd', {}, h('b', { 'data-fb-account': '' }, v.account || 'Connected')),
        v.defaultProjectId ? [h('dt', {}, 'Default project'), h('dd', {}, h('code', {}, v.defaultProjectId))] : null,
        v.connectedAt ? [h('dt', {}, 'Signed in'), h('dd', {}, when(v.connectedAt))] : null),
      h('p', { class: 'muted small', 'data-key': 'perapp-note' }, 'Configure each app’s project, site, preview, and rollback from the Publish / Status panel on that app.'),
      h('div', { class: 'row', 'data-key': 'actions' },
        h('button', {
          type: 'button',
          class: 'danger',
          'data-act': 'fb-auth-signout',
          onclick: async (e) => {
            const btn = e.currentTarget;
            if (await confirm({
              title: 'Sign out of Firebase / Google Cloud?',
              message: 'Kriya One removes the saved credentials from this computer. Apps you already published stay online.',
              ok: 'Sign out',
              danger: true,
            })) {
              act(btn, () => api('/api/one/accounts/firebase', undefined, 'DELETE'), 'Signed out of Firebase / Google Cloud.');
            }
          },
        }, 'Sign out')),
    ];
  };

  const waitingBody = (v) => {
    const lf = v.loginFlow;
    const $finish = h('button', { type: 'submit', class: 'primary', 'data-act': 'fb-auth-finish' }, 'Finish sign-in');
    return [
      h('div', { class: 'pairbox fb-auth-box', 'data-key': 'auth-flow' },
        h('b', {}, 'Sign in to Firebase with a link and a code'),
        h('ol', { class: 'small' },
          lf.sessionId
            ? h('li', {}, 'Check that your session ID matches: ', h('code', { class: 'fb-sessid', 'data-fb-session-id': '' }, lf.sessionId))
            : null,
          h('li', {}, 'Open this sign-in link on this computer or your phone and sign in with Google:',
            h('div', { class: 'row', style: 'margin-top:6px' },
              authLink(lf.url, h('button', { type: 'button', class: 'primary' }, 'Open Firebase sign-in'), { 'data-fb-open': '' }),
              copyBtn(lf.url, 'Copy link')),
            h('div', { class: 'url', 'data-fb-auth-url': '' }, lf.url)),
          h('li', {}, 'Copy the authorization code shown at the end and paste it here:')),
        h('form', {
          class: 'row',
          onsubmit: (e) => {
            e.preventDefault();
            act($finish, async () => {
              const r = await api('/api/one/accounts/firebase/code', { code: $code.value.trim() });
              $code.value = '';
              return r;
            }, (r) => `Signed in as ${r.account}.`);
          },
        }, h('div', { class: 'grow' }, $code), $finish),
        h('div', { class: 'row' },
          h('button', {
            type: 'button',
            class: 'link',
            'data-act': 'fb-auth-cancel',
            onclick: (e) => act(e.currentTarget, () => api('/api/one/accounts/firebase/cancel', {}), 'Sign-in cancelled.'),
          }, 'Cancel'))),
    ];
  };

  const signedOutBody = (v) => {
    const canInstall = v?.cli?.canInstall === true;
    const installing = v?.cli?.installing === true;
    const cliMissing = v?.cli?.available === false && !canInstall;
    const willInstall = v?.cli?.available === false && canInstall;
    const $saSave = h('button', { type: 'submit', class: 'primary', 'data-act': 'fb-sa-save' }, 'Save service account');
    const $file = h('input', {
      type: 'file',
      accept: '.json,application/json',
      'aria-label': 'Load service account JSON file',
      onchange: async (e) => {
        const f = e.currentTarget.files?.[0];
        if (!f) return;
        $saJson.value = await f.text();
        e.currentTarget.value = '';
      },
    });
    return [
      h('p', { 'data-key': 'state' }, h('span', { class: 'pill' }, 'Not signed in')),
      h('div', { class: 'row', 'data-key': 'auth-start-row' },
        h('button', {
          type: 'button',
          class: 'primary',
          'data-act': 'fb-auth-start',
          disabled: cliMissing || installing || undefined,
          onclick: (e) => {
            const btn = e.currentTarget;
            const label = 'Sign in with Google (link + code)';
            const slow = setTimeout(() => btn.isConnected && (btn.textContent = PREPARING), 400);
            void act(btn, () => api('/api/one/accounts/firebase/start', {}), 'Sign-in link ready: open it and paste the code below.').finally(() => {
              clearTimeout(slow);
              if (btn.isConnected && btn.textContent === PREPARING) btn.textContent = label;
            });
          },
        }, installing ? PREPARING : 'Sign in with Google (link + code)')),
      cliMissing
        ? h('p', { class: 'muted small', 'data-fb-cli-missing': '', 'data-key': 'cli-missing' }, 'Google link-and-code sign-in needs the Firebase CLI, which is not installed on this computer. Install firebase-tools, or sign in with a service account key below.')
        : willInstall || installing
          ? h('p', { class: 'muted small', 'data-fb-cli-install': '', 'data-key': 'cli-install' }, installing ? 'Getting the Firebase tools ready on this computer (a one-time download). The sign-in link appears here in a moment.' : 'The first sign-in sets up the Firebase tools on this computer (a one-time download, about a minute). Nothing needs installing by hand.')
          : h('p', { class: 'muted small', 'data-key': 'auth-note' }, 'Uses ', h('code', {}, 'firebase login --no-localhost'), '. Tokens stay encrypted on this computer (mode 0600) — never shown again and never readable by the assistant.'),
      v?.cli?.error ? h('p', { class: 'msg err', 'data-key': 'cli-error' }, v.cli.error) : null,
      h('details', { class: 'fb-sa', 'data-fb-sa': '', 'data-key': 'sa-box' },
        h('summary', { class: 'small' }, 'Or connect a least-privilege service account key (for single-project isolation)'),
        h('p', { class: 'muted small' }, 'Create a dedicated service account in your own Google Cloud project with ONLY ', h('code', {}, 'roles/firebasehosting.admin'), ', ', h('code', {}, 'roles/serviceusage.apiKeysViewer'), ', ', h('code', {}, 'roles/firebase.viewer'), ' (plus ', h('code', {}, 'roles/firebaserules.admin'), ' for Firestore apps). Never grant ', h('code', {}, 'roles/owner'), ', ', h('code', {}, 'roles/editor'), ', or ', h('code', {}, 'roles/datastore.owner'), '.'),
        h('form', {
          class: 'fb-sa-form',
          onsubmit: (e) => {
            e.preventDefault();
            act($saSave, async () => {
              const r = await api('/api/one/accounts/firebase/service-account', { json: $saJson.value.trim() });
              $saJson.value = '';
              return r;
            }, (r) => `Connected service account ${r.account}.`);
          },
        },
          $saJson,
          h('div', { class: 'row' }, $saSave, $file),
          h('p', { class: 'muted small' }, 'Encrypted with AES-256-GCM on this machine. Never shown again and never given to the assistant.'))),
    ];
  };

  const draw = () => {
    if (!V) return patch($card, [...$head, h('p', { class: 'muted small', 'data-key': 'loading' }, 'Loading…'), $m]);
    const body = V.connected ? signedInBody(V) : V.loginFlow?.status === 'waiting-code' ? waitingBody(V) : signedOutBody(V);
    patch($card, [...$head, $fbDl, ...body, $m]);
  };

  draw();
  void refresh(true).catch((e) => say($m, e.message, 'err'));
  every($card, 10_000, () => refresh().catch(() => {}));
  return live($card, () => refresh().catch(() => {}));
}
