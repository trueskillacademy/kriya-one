// NAT-TOOLS1 · Programming tools on this computer (Setup summary + Settings → System → Programming tools):
// lists Node.js (bundled with Kriya or user's newer version), Python (on-demand via uv, ~40 MB, removable), Git
// (macOS Command Line Tools one-time offer with no silent trigger; Windows portable MinGit, removable), and tools
// Kriya does not bundle (Swift/Xcode, Java, C/C++ compilers) with official installer links.
import { liveDownloadSlot } from '../../downloads.js';
import { chip, confirm } from '../../kit/kit.js';
import { patch } from '../../kit/live.js';
import { api } from '../core.js';
import { reload, render } from '../state.js';
import { busy, h, live, msg, say } from '../ui.js';

function toolRow(t, { onInstall, onRemove, onDismiss }) {
  const pill =
    t.state === 'ready'
      ? chip(t.version ? `v${t.version}` : 'Ready', 'ok')
      : t.state === 'installing'
        ? chip('Installing…', 'info', { dot: true })
        : chip('Not installed', 'muted');

  const actions = [];
  if (t.state === 'missing' && t.installKind === 'uv-python') {
    const $btn = h(
      'button',
      { type: 'button', class: 'primary small-btn', 'data-act': 'install-python', onclick: () => busy($btn, () => onInstall('python')) },
      `Install Python (${t.installSizeLabel || '~40 MB'})`,
    );
    actions.push($btn);
  } else if (t.state === 'missing' && t.installKind === 'mingit') {
    const $btn = h(
      'button',
      { type: 'button', class: 'primary small-btn', 'data-act': 'install-git', onclick: () => busy($btn, () => onInstall('git')) },
      `Install portable MinGit (${t.installSizeLabel || '~35 MB'})`,
    );
    actions.push($btn);
  } else if (t.state === 'missing' && t.installKind === 'macos-clt') {
    const $btn = h(
      'button',
      { type: 'button', class: 'primary small-btn', 'data-act': 'install-git', onclick: () => busy($btn, () => onInstall('git')) },
      `Install Apple Command Line Tools (${t.installSizeLabel || '~1 GB'})`,
    );
    actions.push($btn);
    if (!t.offerDismissed && onDismiss) {
      const $dis = h('button', { type: 'button', class: 'small-btn', 'data-act': 'dismiss-git', onclick: () => busy($dis, onDismiss) }, 'Not now');
      actions.push($dis);
    }
  }
  if (t.state === 'ready' && t.removable) {
    const $rm = h(
      'button',
      { type: 'button', class: 'small-btn', 'data-act': `remove-${t.id}`, onclick: () => busy($rm, () => onRemove(t)) },
      'Remove',
    );
    actions.push($rm);
  }

  return h(
    'li',
    { 'data-key': t.id, 'data-prog-tool': t.id, 'data-tool-state': t.state },
    h('div', { class: 'row' }, h('b', {}, t.name), ' ', pill, ' ', h('span', { class: 'muted small' }, t.sourceLabel)),
    h('div', { class: 'muted small' }, 'Commands: ', h('code', {}, t.commands.join(', ')), t.path ? [' · ', h('code', {}, t.path)] : null),
    t.state !== 'ready' && t.installHint ? h('p', { class: 'muted small' }, t.installHint) : null,
    actions.length ? h('div', { class: 'row' }, ...actions) : null,
    t.id === 'python' ? liveDownloadSlot('tool:python') : t.id === 'git' ? liveDownloadSlot('tool:git') : null,
  );
}

/** Settings → System → Programming tools card. */
export function progToolsCard() {
  const $m = msg();
  const $body = h('div', {}, h('p', { class: 'muted small' }, 'Checking programming tools…'));
  let data = null;
  let shown = '';

  const install = async (id) => {
    try {
      say($m, id === 'python' ? 'Downloading uv and installing Python (~40 MB)…' : 'Installing Git…');
      const r = await api(`/api/one/tools/${id}/install`, {});
      if (r.tools) data = r.tools;
      say($m, r.message || `${id === 'python' ? 'Python' : 'Git'} is ready.`, 'ok');
      shown = '';
      await refresh(true);
    } catch (err) {
      say($m, err.message, 'err');
    }
  };

  const remove = async (t) => {
    const ok = await confirm({
      title: `Remove ${t.name}?`,
      message: `Removes Kriya’s copy of ${t.name} from Kriya’s folder. Any projects you already created keep their files; you can install it again anytime.`,
      ok: 'Remove',
    });
    if (!ok) return;
    try {
      const r = await api(`/api/one/tools/${t.id}`, undefined, 'DELETE');
      if (r.tools) data = r.tools;
      say($m, `Removed Kriya’s ${t.name}.`, 'ok');
      shown = '';
      await refresh(true);
    } catch (err) {
      say($m, err.message, 'err');
    }
  };

  const dismissGit = async () => {
    try {
      await api('/api/one/tools/git/dismiss', {});
      shown = '';
      await refresh(true);
    } catch (err) {
      say($m, err.message, 'err');
    }
  };

  const dismissOffer = async () => {
    try {
      await api('/api/one/tools/offer/dismiss', {});
      shown = '';
      await refresh(true);
    } catch (err) {
      say($m, err.message, 'err');
    }
  };

  const $refresh = h('button', { type: 'button', class: 'small-btn', 'data-act': 'tools-refresh', onclick: () => busy($refresh, () => refresh(true)) }, 'Check again');

  function draw(v) {
    const offer = v.pendingOffer;
    const offerBox = offer
      ? h(
          'div',
          { class: 'msg warn', 'data-key': 'pending-offer', 'data-tool-offer': offer.tool },
          h('p', {}, h('b', {}, offer.tool === 'python' ? 'This needs Python, install it? ~40 MB' : 'Git was requested'), offer.reason ? ` (${offer.reason})` : ''),
          h('p', { class: 'small' }, offer.message),
          h(
            'div',
            { class: 'row' },
            h(
              'button',
              { type: 'button', class: 'primary small-btn', 'data-act': 'offer-install', onclick: (ev) => busy(ev.currentTarget, () => install(offer.tool)) },
              `Install (${offer.sizeLabel})`,
            ),
            h(
              'button',
              { type: 'button', class: 'small-btn', 'data-act': 'offer-dismiss', onclick: (ev) => busy(ev.currentTarget, dismissOffer) },
              'Not now',
            ),
          ),
        )
      : null;

    const nbRows = (v.notBundled ?? []).map((nb) =>
      h(
        'li',
        { 'data-key': nb.id, 'data-not-bundled': nb.id },
        h('b', {}, nb.name),
        ' ',
        chip(nb.installed ? (nb.version ? `v${nb.version}` : 'Installed') : 'Not bundled', nb.installed ? 'ok' : 'muted'),
        ' ',
        h('span', { class: 'muted small' }, nb.installed ? nb.sourceLabel : nb.message),
        nb.installed ? null : [' ', h('a', { href: nb.installerUrl, target: '_blank', rel: 'noopener', class: 'small' }, nb.installerLabel)],
      ),
    );

    patch($body, [
      h('p', { class: 'muted small' }, 'Tools available to your assistant and workers inside the safety fence. Everything Kriya installs stays in user space inside Kriya’s folder and can be removed here.'),
      offerBox,
      h('ul', { class: 'list' }, ...(v.tools ?? []).map((t) => toolRow(t, { onInstall: install, onRemove: remove, onDismiss: dismissGit }))),
      h('h3', { class: 'small' }, 'Not bundled by Kriya'),
      h('p', { class: 'muted small' }, 'These large toolchains are installed from their official sites if you need them:'),
      h('ul', { class: 'list' }, ...nbRows),
      h(
        'details',
        { class: 'small', 'data-key': 'tools-paths' },
        h('summary', { class: 'muted' }, 'Node.js PATH rule and Kriya cache folders'),
        h('p', { class: 'muted small' }, v.nodeRule),
        h('p', { class: 'muted small' }, 'npm cache: ', h('code', {}, v.npmCacheDir), ' · npm global prefix: ', h('code', {}, v.npmPrefixDir)),
      ),
      h('div', { class: 'row' }, $refresh),
    ]);
  }

  const refresh = async (force = false) => {
    try {
      const v = await api(force ? '/api/one/tools?refresh=1' : '/api/one/tools');
      const sig = JSON.stringify(v);
      if (sig === shown) return;
      shown = sig;
      data = v;
      draw(v);
    } catch (err) {
      if (!data) patch($body, [h('p', { class: 'msg err' }, err.message)]);
    }
  };

  refresh();
  return live(h('div', { class: 'card', 'data-prog-tools': '' }, h('h2', {}, 'Programming tools'), $body, $m), () => refresh(false));
}

/** Compact Setup screen summary (like browserLine): lists Node.js, Python, Git and optional macOS CLT one-time note. */
export function progToolsSetupLine(pt) {
  if (!pt || !Array.isArray(pt.tools)) return null;
  const parts = pt.tools.map((t) => {
    if (t.state === 'ready') return `${t.name}${t.version ? ` ${t.version}` : ''} (${t.sourceLabel})`;
    if (t.id === 'python') return 'Python (on demand, ~40 MB)';
    if (t.id === 'git' && t.installKind === 'macos-clt') return 'Git (Apple Command Line Tools, ~1 GB)';
    if (t.id === 'git' && t.installKind === 'mingit') return 'Git (portable MinGit on demand, ~35 MB)';
    return `${t.name} (not installed)`;
  });
  const git = pt.tools.find((t) => t.id === 'git');
  const showMacCltNote = git && git.state === 'missing' && git.installKind === 'macos-clt' && !git.offerDismissed;
  const $m = msg();
  return h(
    'div',
    { class: 'pt-setup', 'data-prog-tools-setup': '' },
    h('p', { class: 'muted small' }, 'Programming tools: ', h('b', {}, parts.join(' · '))),
    showMacCltNote
      ? h(
          'div',
          { class: 'row small', 'data-mac-clt-offer': '' },
          h('span', { class: 'muted' }, 'Need Git on this Mac? Apple’s Command Line Tools (~1 GB) open Apple’s installer window. '),
          h(
            'button',
            {
              type: 'button',
              class: 'small-btn',
              'data-act': 'setup-install-git',
              onclick: (ev) =>
                busy(ev.currentTarget, async () => {
                  try {
                    const r = await api('/api/one/tools/git/install', {});
                    say($m, r.message || 'Opened Apple’s installer.', 'ok');
                    await reload();
                    render();
                  } catch (err) {
                    say($m, err.message, 'err');
                  }
                }),
            },
            'Install Apple Command Line Tools',
          ),
          h(
            'button',
            {
              type: 'button',
              class: 'small-btn',
              'data-act': 'setup-dismiss-git',
              onclick: (ev) =>
                busy(ev.currentTarget, async () => {
                  await api('/api/one/tools/git/dismiss', {}).catch(() => {});
                  await reload();
                  render();
                }),
            },
            'Not now',
          ),
        )
      : null,
    $m,
  );
}
