// NAT-TOOLS1 / NAT-TOOLS2 · Programming tools bundled in every native installer (Setup summary + Settings → System →
// Programming tools): Node.js, Python (+ uv), and Git are all bundled with Kriya with presence-decides precedence
// (if your computer already has a real binary on PATH, Kriya uses yours and leaves it untouched; otherwise Kriya
// exposes its bundled copy). On-demand download remains only as a fallback when a bundled copy is missing or corrupt.
import { liveDownloadSlot } from '../../downloads.js';
import { chip, confirm } from '../../kit/kit.js';
import { patch } from '../../kit/live.js';
import { api } from '../core.js';
import { busy, h, live, msg, say } from '../ui.js';

function toolRow(t, { onInstall, onRemove }) {
  const pill =
    t.state === 'ready'
      ? chip(t.version ? `v${t.version}` : 'Ready', 'ok')
      : t.state === 'installing'
        ? chip('Installing…', 'info', { dot: true })
        : chip('Not installed', 'muted');

  const actions = [];
  // Fallback install buttons appear ONLY when neither a system copy nor Kriya's bundled copy is present.
  if (t.state === 'missing' && t.installKind === 'uv-python') {
    const $btn = h(
      'button',
      { type: 'button', class: 'primary small-btn', 'data-act': 'install-python', onclick: () => busy($btn, () => onInstall('python')) },
      `Install fallback Python (${t.installSizeLabel || '~40 MB'})`,
    );
    actions.push($btn);
  } else if (t.state === 'missing' && t.installKind === 'portable-git') {
    const $btn = h(
      'button',
      { type: 'button', class: 'primary small-btn', 'data-act': 'install-git', onclick: () => busy($btn, () => onInstall('git')) },
      `Install fallback Git (${t.installSizeLabel || '~61 MB'})`,
    );
    actions.push($btn);
  } else if (t.state === 'missing' && t.installKind === 'mingit') {
    const $btn = h(
      'button',
      { type: 'button', class: 'primary small-btn', 'data-act': 'install-git', onclick: () => busy($btn, () => onInstall('git')) },
      `Install fallback MinGit (${t.installSizeLabel || '~38 MB'})`,
    );
    actions.push($btn);
  }
  // Only fallback Kriya-downloaded copies are removable (bundled copies ship inside the app and need no Remove button).
  if (t.state === 'ready' && t.removable) {
    const $rm = h(
      'button',
      { type: 'button', class: 'small-btn', 'data-act': `remove-${t.id}`, onclick: () => busy($rm, () => onRemove(t)) },
      'Remove fallback copy',
    );
    actions.push($rm);
  }

  const originText = t.state === 'ready' && t.path
    ? `${t.sourceLabel}${t.version ? ` (${t.path}, v${t.version})` : ` (${t.path})`}`
    : t.sourceLabel;

  return h(
    'li',
    { 'data-key': t.id, 'data-prog-tool': t.id, 'data-tool-state': t.state, 'data-tool-source': t.source },
    h('div', { class: 'row' }, h('b', {}, t.name), ' ', pill, ' ', h('span', { class: 'muted small' }, originText)),
    h('div', { class: 'muted small' }, 'Commands: ', h('code', {}, t.commands.join(', '))),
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
      say($m, id === 'python' ? 'Downloading fallback Python via uv (~40 MB)…' : 'Downloading fallback portable Git…');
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
      title: `Remove fallback ${t.name}?`,
      message: `Removes Kriya’s downloaded fallback copy of ${t.name} from Kriya’s folder. Any projects you already created keep their files.`,
      ok: 'Remove',
    });
    if (!ok) return;
    try {
      const r = await api(`/api/one/tools/${t.id}`, undefined, 'DELETE');
      if (r.tools) data = r.tools;
      say($m, `Removed fallback ${t.name}.`, 'ok');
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
          h('p', {}, h('b', {}, offer.tool === 'python' ? 'Fallback Python requested' : 'Fallback Git requested'), offer.reason ? ` (${offer.reason})` : ''),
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
      h(
        'p',
        { class: 'muted small' },
        'Node.js, Python and Git are bundled with Kriya so your assistant and workers work right away without extra downloads. For each tool independently, if you already have one on PATH, Kriya uses yours and never puts its bundled copy on PATH.',
      ),
      offerBox,
      h('ul', { class: 'list' }, ...(v.tools ?? []).map((t) => toolRow(t, { onInstall: install, onRemove: remove }))),
      h('h3', { class: 'small' }, 'Not bundled by Kriya'),
      h('p', { class: 'muted small' }, 'These large toolchains are installed from their official sites if you need them:'),
      h('ul', { class: 'list' }, ...nbRows),
      h(
        'details',
        { class: 'small', 'data-key': 'tools-paths' },
        h('summary', { class: 'muted' }, 'PATH precedence rules and Kriya cache folders'),
        h('p', { class: 'muted small' }, v.nodeRule),
        v.pythonRule ? h('p', { class: 'muted small' }, v.pythonRule) : null,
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

/** Compact Setup screen summary (like browserLine): Node.js, Python and Git bundled by default. */
export function progToolsSetupLine(pt) {
  if (!pt || !Array.isArray(pt.tools)) return null;
  const parts = pt.tools.map((t) => {
    if (t.state === 'ready') {
      const tag = t.source === 'bundled' ? 'bundled' : t.source === 'kriya' ? 'fallback' : 'system';
      return `${t.name}${t.version ? ` ${t.version}` : ''} (${tag})`;
    }
    if (t.state === 'installing') return `${t.name} (installing fallback…)`;
    return `${t.name} (not installed)`;
  });
  return h(
    'div',
    { class: 'pt-setup', 'data-prog-tools-setup': '' },
    h('p', { class: 'muted small' }, 'Programming tools (ready by default): ', h('b', {}, parts.join(' · '))),
  );
}
