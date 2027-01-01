// Kriya One → Settings → Sign-ins → Google Cloud → Google Cloud CLI (server/gcloudtool.ts, server/gcloudaccount.ts).
// gcloud on demand: Install (with progress), its version, sign in with a link and a code, the account and project in
// use, sign out, remove. The sign-in stays sealed on this computer and never reaches the browser or the assistant.
import { chip, confirm } from '../../kit/kit.js';
import { getDownload, liveDownloadSlot } from '../../downloads.js';
import { patch } from '../../kit/live.js';
import { api, panelCall } from '../core.js';
import { authLink, busy, copyBtn, every, h, live, msg, say } from '../ui.js';

const URL_ = '/api/one/accounts/gcloud';
const mb = (n) => `${Math.round((n ?? 0) / 1048576)} MB`; // as the progress counts it
/** Codes and IDs, not prose. */
const EXACT = { autocomplete: 'off', autocapitalize: 'none', autocorrect: 'off', spellcheck: false };

export function gcloudCard() {
  const $card = h('div', { class: 'card', id: 'gcloud', 'data-gcloud': '' });
  const $m = msg();
  const $dl = liveDownloadSlot({ id: 'tool:gcloud', call: panelCall, onDone: () => void refresh(true).catch(() => {}), compact: true, dataKey: 'dl-gcloud' });
  // Kept, so that a refresh never drops the focus or what was typed.
  const $code = h('input', { id: 'gcloud-code', name: 'gcloud-code', 'data-transient': '', enterkeyhint: 'done', 'aria-describedby': 'gcloud-code-help', ...EXACT, autocomplete: 'one-time-code' });
  const $project = h('input', { id: 'gcloud-project', name: 'gcloud-project', list: 'gcloud-projects', enterkeyhint: 'done', 'aria-describedby': 'gcloud-project-help', ...EXACT });
  const $projects = h('datalist', { id: 'gcloud-projects' });
  let V = null;
  let shown = '';
  let listedFor = null;

  const take = (v) => {
    const before = V;
    V = v;
    shown = JSON.stringify(v);
    if (before?.project !== v.project || before?.account !== v.account) $project.value = v.project || '';
    if (v.connected && listedFor !== v.account) {
      listedFor = v.account;
      // To choose from. Without it the ID can still be typed.
      api(`${URL_}/projects`).then((r) => $projects.replaceChildren(...r.projects.map((p) => h('option', { value: p.id }, p.name))), () => {});
    }
    if (!v.connected) {
      listedFor = null;
      $projects.replaceChildren();
    }
    draw();
  };
  const refresh = async (force = false) => {
    const v = await api(URL_);
    if (force || JSON.stringify(v) !== shown) take(v);
  };
  const act = (btn, path, body, done) =>
    busy(btn, async () => {
      try {
        const r = await api(`${URL_}/${path}`, body);
        take(r);
        say($m, typeof done === 'function' ? done(r) : done || '', 'ok');
      } catch (err) {
        say($m, err.message, 'err');
        void refresh().catch(() => {});
      }
    });
  const button = (name, label, onclick, cls = '') => h('button', { type: 'button', class: cls, 'data-act': name, onclick }, label);

  const installButton = (label) => button('gcloud-install', label, (e) => act(e.currentTarget, 'install', {}), 'primary');
  const removeButton = (v) =>
    button('gcloud-remove', 'Remove', async (e) => {
      const btn = e.currentTarget;
      if (await confirm({ title: 'Remove the Google Cloud CLI?', message: `Kriya deletes its copy${v.connected ? ' and signs out' : ''}. Nothing changes in Google Cloud, and a gcloud you installed yourself stays.`, ok: 'Remove', danger: true })) act(btn, 'remove', {}, 'Removed.');
    });

  const installBody = (v) => {
    const i = v.install;
    if (i.state === 'unsupported') return [h('p', { 'data-key': 'state' }, chip('Not available', 'warn')), h('p', { class: 'muted small', 'data-key': 'why' }, 'Kriya can’t install the Google Cloud CLI on this computer.')];
    if (i.state === 'installing') return getDownload('tool:gcloud') ? [] : [h('p', { class: 'muted small', 'data-key': 'wait' }, 'Installing…')];
    if (i.state === 'error') return getDownload('tool:gcloud') ? [] : [h('p', { class: 'msg err', role: 'alert', 'data-key': 'err' }, i.error), h('div', { class: 'row', 'data-key': 'go' }, installButton('Try again'))];
    return [
      h('p', { 'data-key': 'state' }, chip('Not installed', '')),
      h('p', { class: 'muted small', 'data-key': 'what' }, `A download of ${mb(i.size)} from Google, about 500 MB on disk, into Kriya’s own folder. It needs no administrator and changes nothing else on this computer.`),
      h('div', { class: 'row', 'data-key': 'go' }, installButton('Install')),
    ];
  };

  const versionLine = (v) =>
    h('p', { class: 'gc-state', 'data-key': 'version' }, chip('Installed', 'ok', { dot: true }), h('span', { class: 'muted small', 'data-gcloud-version': '' }, `Version ${v.install.version}`),
      v.install.version !== v.install.latest ? button('gcloud-update', `Update to ${v.install.latest}`, (e) => act(e.currentTarget, 'install', {}), 'link') : null);

  const waitingBody = (v) => {
    const $finish = h('button', { type: 'submit', class: 'primary', 'data-act': 'gcloud-finish' }, 'Finish sign-in');
    return h('div', { class: 'pairbox gc-auth', 'data-key': 'auth' },
      h('b', {}, 'Sign in to Google Cloud'),
      h('ol', { class: 'small' },
        h('li', {}, 'Open this link on any device and sign in with Google:',
          h('div', { class: 'row' }, authLink(v.loginFlow.url, h('button', { type: 'button', class: 'primary' }, 'Open Google sign-in'), { 'data-gcloud-open': '' }), copyBtn(v.loginFlow.url, 'Copy link'))),
        h('li', {}, 'Google then shows a code. Copy it and paste it here.')),
      h('form', {
        class: 'gc-form',
        'aria-label': 'Google Cloud sign-in code',
        onsubmit: (e) => {
          e.preventDefault();
          const code = $code.value.trim();
          if (!code) return $code.focus();
          $code.value = '';
          void act($finish, 'code', { code }, (r) => `Signed in as ${r.account}.`);
        },
      },
        h('label', { for: 'gcloud-code' }, 'Code from Google'),
        h('div', { class: 'row' }, h('div', { class: 'grow' }, $code), $finish),
        h('p', { class: 'muted small', id: 'gcloud-code-help' }, 'The link and the code work once, for 15 minutes.')),
      h('div', { class: 'row' }, button('gcloud-cancel', 'Cancel', (e) => act(e.currentTarget, 'cancel', {}, 'Sign-in cancelled.'), 'link')));
  };

  const signedInBody = (v) => {
    const $save = h('button', { type: 'submit', 'data-act': 'gcloud-project-save' }, 'Save');
    return [
      h('dl', { class: 'gc-facts small', 'data-key': 'facts' },
        h('dt', {}, 'Account'), h('dd', {}, h('b', { 'data-gcloud-account': '' }, v.account)),
        h('dt', {}, 'Project'), h('dd', { 'data-gcloud-project': '' }, v.project ? h('code', {}, v.project) : 'None chosen')),
      h('form', {
        class: 'gc-form',
        'data-key': 'project',
        'aria-label': 'Google Cloud project',
        onsubmit: (e) => {
          e.preventDefault();
          void act($save, 'project', { project: $project.value.trim() }, (r) => (r.project ? `Commands now use ${r.project}.` : 'No project chosen.'));
        },
      },
        h('label', { for: 'gcloud-project' }, 'Project ID to use'),
        h('div', { class: 'row' }, h('div', { class: 'grow' }, $project, $projects), $save),
        h('p', { class: 'muted small', id: 'gcloud-project-help' }, 'The ID, like my-project-123. A command can still name another project; its approval card shows it.')),
    ];
  };

  const draw = () => {
    const head = [
      h('h2', {}, 'Google Cloud CLI'),
      h('p', { class: 'muted small' }, 'Google’s gcloud tool, so your assistant can look things up in your Google Cloud and change them when you approve. The Firebase sign-in above is separate.'),
    ];
    if (!V) return patch($card, [...head, h('p', { class: 'muted small', 'data-key': 'loading' }, 'Loading…'), $m]);
    const v = V;
    // With an older copy installed, a failed or running update leaves the rest of the card usable.
    const body = !v.install.version
      ? installBody(v)
      : [
          versionLine(v),
          v.connected ? signedInBody(v) : v.loginFlow ? waitingBody(v) : h('p', { class: 'muted small', 'data-key': 'out' }, 'Not signed in. Sign in with a link and a code, also from your phone.'),
          h('p', { class: 'muted small', 'data-key': 'rule' }, 'Common commands that only read run at once. Every other command waits for your approval. The sign-in stays encrypted on this computer; the assistant never sees it.'),
          h('div', { class: 'row', 'data-key': 'actions' },
            v.connected
              ? button('gcloud-signout', 'Sign out', async (e) => {
                  const btn = e.currentTarget;
                  if (await confirm({ title: 'Sign out of Google Cloud?', message: 'Kriya deletes the sign-in from this computer and ends it at Google. Nothing else changes in Google Cloud.', ok: 'Sign out', danger: true }))
                    act(btn, 'signout', {}, (r) => (r.revoked ? 'Signed out.' : 'Signed out on this computer. Google couldn’t be told: end it yourself at myaccount.google.com/connections.'));
                }, 'danger')
              : v.loginFlow
                ? null
                : button('gcloud-signin', 'Sign in', (e) => act(e.currentTarget, 'start', {}, 'The link is ready.'), 'primary'),
            removeButton(v)),
        ];
    patch($card, [...head, $dl, ...body.flat().filter(Boolean), $m]);
  };

  draw();
  void refresh(true).catch((e) => say($m, e.message, 'err'));
  every($card, 5_000, () => refresh().catch(() => {}));
  return live($card, () => refresh().catch(() => {}));
}
