// NAT-TOOLS1 / NAT-TOOLS2 · Programming tools available by default (Setup summary + Settings → System → Programming tools):
// Node.js (bundled with Kriya or user's newer version), Python (installed automatically on first start via uv, ~40 MB,
// removable), Git (user's Git if present, else portable Git auto-installed on first start without 1 GB macOS CLT,
// removable), and tools Kriya does not bundle (Swift/Xcode, Java, C/C++ compilers) with official installer links.
import { liveDownloadSlot } from '../../downloads.js';
import { chip, confirm } from '../../kit/kit.js';
import { patch } from '../../kit/live.js';
import { api } from '../core.js';
import { busy, h, live, msg, say } from '../ui.js';

function toolRow(t, { onInstall, onRemove, autoError }) {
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
      autoError ? `Retry Python install (${t.installSizeLabel || '~40 MB'})` : `Install Python (${t.installSizeLabel || '~40 MB'})`,
    );
    actions.push($btn);
  } else if (t.state === 'missing' && t.installKind === 'portable-git') {
    const $btn = h(
      'button',
      { type: 'button', class: 'primary small-btn', 'data-act': 'install-git', onclick: () => busy($btn, () => onInstall('git')) },
      autoError ? `Retry Git install (${t.installSizeLabel || '~61 MB'})` : `Install portable Git (${t.installSizeLabel || '~61 MB'})`,
    );
    actions.push($btn);
  } else if (t.state === 'missing' && t.installKind === 'mingit') {
    const $btn = h(
      'button',
      { type: 'button', class: 'primary small-btn', 'data-act': 'install-git', onclick: () => busy($btn, () => onInstall('git')) },
      autoError ? `Retry MinGit install (${t.installSizeLabel || '~38 MB'})` : `Install portable MinGit (${t.installSizeLabel || '~38 MB'})`,
    );
    actions.push($btn);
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
    t.state !== 'ready' && autoError ? h('p', { class: 'msg warn small' }, `Automatic install paused (${autoError}). Kriya will retry in the background, or you can retry now.`) : null,
    t.state !== 'ready' && !autoError && t.installHint ? h('p', { class: 'muted small' }, t.installHint) : null,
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
      say($m, id === 'python' ? 'Downloading uv and installing Python (~40 MB)…' : 'Downloading and installing portable Git…');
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
          h('p', {}, h('b', {}, offer.tool === 'python' ? 'This needs Python, install it? ~40 MB' : 'This needs Git, install portable Git?'), offer.reason ? ` (${offer.reason})` : ''),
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

    const autoErrors = v.autoInstallErrors ?? {};
    patch($body, [
      h(
        'p',
        { class: 'muted small' },
        'Node.js, Python and Git are installed by default so your assistant and workers can run scripts and install packages inside the safety fence without extra setup. Everything Kriya installs stays in user space inside Kriya’s folder and can be removed here.',
      ),
      offerBox,
      h('ul', { class: 'list' }, ...(v.tools ?? []).map((t) => toolRow(t, { onInstall: install, onRemove: remove, autoError: autoErrors[t.id] }))),
      h('h3', { class: 'small' }, 'Not bundled by Kriya'),
      h('p', { class: 'muted small' }, 'These large toolchains are installed from their official sites if you need them:'),
      h('ul', { class: 'list' }, ...nbRows),
      h(
        'details',
        { class: 'small', 'data-key': 'tools-paths' },
        h('summary', { class: 'muted' }, 'PATH precedence rules and Kriya cache folders'),
        h('p', { class: 'muted small' }, v.nodeRule),
        v.gitRule ? h('p', { class: 'muted small' }, v.gitRule) : null,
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

/** Compact Setup screen summary (like browserLine): Node.js, Python and Git installed by default, with live progress. */
export function progToolsSetupLine(pt) {
  if (!pt || !Array.isArray(pt.tools)) return null;
  const parts = pt.tools.map((t) => {
    if (t.state === 'ready') return `${t.name}${t.version ? ` ${t.version}` : ''} (${t.sourceLabel})`;
    if (t.state === 'installing') return `${t.name} (installing in background…)`;
    if (t.id === 'python') return `Python (installs automatically, ${t.installSizeLabel || '~40 MB'})`;
    if (t.id === 'git' && (t.installKind === 'portable-git' || t.installKind === 'mingit')) {
      return `Git (installs automatically, ${t.installSizeLabel || '~38 MB'})`;
    }
    return `${t.name} (not installed)`;
  });
  const pyInstalling = pt.tools.some((t) => t.id === 'python' && t.state === 'installing');
  const gitInstalling = pt.tools.some((t) => t.id === 'git' && t.state === 'installing');
  return h(
    'div',
    { class: 'pt-setup', 'data-prog-tools-setup': '' },
    h('p', { class: 'muted small' }, 'Programming tools (installed by default): ', h('b', {}, parts.join(' · '))),
    pyInstalling ? liveDownloadSlot('tool:python') : null,
    gitInstalling ? liveDownloadSlot('tool:git') : null,
  );
}
