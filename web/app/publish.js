// PUB1: Per-app "Publish / Status" panel ON THE APP (canvas item bar + item ⋯ menu), never global.
// Shown ONLY for apps whose per-app record (`app.json`) is publishable (`publishable === true`).
// Personal Kriya tools (`stack: 'kriya-tool'`, `publishable: false`) and ordinary canvas pages get NO publish button or panel.
import { icon } from '/ui/icons.js';
import { chip, confirm } from '/ui/kit/kit.js';
import { api } from '/ui/app/api.js';
import { agentsFirst, agentsPart, agentsRev } from '/ui/app/publishagents.js';
import { registerItemActions, registerItemMenuExtra, registerItemPanel, renderCanvas } from '/ui/app/canvas.js';
import { h, toast } from '/ui/app/dom.js';
import { S } from '/ui/app/state.js';

const when = (iso) =>
  iso ? new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';
const fmtBytes = (b) =>
  b < 1024 ? `${b} B` : b < 1024 ** 2 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1024 ** 2).toFixed(2)} MB`;
const shortVer = (name) => String(name || '').split('/').pop() || '—';

const openPanelFor = new Set(); // canvas item IDs whose per-app Publish / Status panel is open
let fetching = null;

/** Refresh all per-app publish records & item bindings from the server (owner panel only). */
export function refreshPublishApps() {
  if (S.viewer?.role === 'shared') return Promise.resolve();
  return (fetching ??= api('/api/publish/apps')
    .then((v) => {
      const prev = JSON.stringify(S.publish);
      S.publish = v;
      if (JSON.stringify(v) !== prev && !S.view) renderCanvas();
      return v;
    })
    .catch(() => null)
    .finally(() => {
      fetching = null;
    }));
}

/** Return the publishable AppRecord for a canvas item, or null (Kriya tools & non-publishable items return null). */
export function publishableAppFor(item) {
  if (!item || S.viewer?.role === 'shared') return null;
  const app = S.publish?.itemApps?.[item.id] ?? null;
  if (!app || app.publishable !== true) return null;
  return app;
}

function stackName(stackId) {
  const found = (S.publish?.stacks ?? []).find((s) => s.id === stackId);
  return found?.name || stackId;
}

function togglePanel(itemId) {
  if (openPanelFor.has(itemId)) openPanelFor.delete(itemId);
  else openPanelFor.add(itemId);
  renderCanvas();
}

/** The panel of this item, open (the OS view: web/universe/newapp/desktop.js). */
export const showPublish = (itemId) => openPanelFor.has(itemId) || togglePanel(itemId);

/** Per-app Publish / Live button on .item-bar (ONLY for publishable apps). */
function itemPublishAction(item) {
  const app = publishableAppFor(item);
  if (!app) return null;
  const open = openPanelFor.has(item.id);
  const live = Boolean(app.liveUrl);
  const label = live ? (app.deployTarget === 'emulator' ? 'Emulator · Status' : 'Live · Publish') : 'Publish';
  return h('button', {
    type: 'button',
    class: `ghost app-pub-btn${open ? ' active' : ''}${live ? ' is-live' : ''}`,
    'data-app-publish-btn': app.id,
    'aria-expanded': String(open),
    title: `Publish & status for ${app.title}`,
    onclick: () => togglePanel(item.id),
  }, live ? h('span', { class: 'app-pub-dot', 'aria-hidden': 'true' }) : icon('network'), h('span', {}, label));
}

/** Per-app "Publish / Status" item inside the canvas item's ⋯ menu (ONLY for publishable apps). */
function itemPublishMenuEntries(item) {
  const app = publishableAppFor(item);
  if (!app) return [];
  return [{ label: 'Publish / Status', icon: 'network', run: () => togglePanel(item.id) }];
}

/** Docked per-app Publish / Status panel rendered right ON THE APP inside #canvas-body. */
function itemPublishPanel(item) {
  const app = publishableAppFor(item);
  if (!app || !openPanelFor.has(item.id)) return null;

  const prov = S.publish?.provider ?? null;
  const rels = app.releases ?? [];
  const prevRelease = app.deployTarget !== 'emulator' ? rels.find((r) => r.versionName && r.versionName !== app.currentVersion) : null;
  const rev = JSON.stringify({ app, connected: prov?.connected, account: prov?.account, agents: agentsRev(app) });

  const $proj = h('input', { type: 'text', class: 'text', name: 'app-project', value: app.projectId || '', placeholder: 'my-firebase-project', autocomplete: 'off' });
  const $site = h('input', { type: 'text', class: 'text', name: 'app-site', value: app.siteId || '', placeholder: app.id, autocomplete: 'off' });

  const statusChip = app.liveUrl
    ? chip(app.deployTarget === 'emulator' ? 'Hosting emulator' : 'Live', app.deployTarget === 'emulator' ? 'info' : 'ok', { dot: true })
    : chip('Not published yet', 'neutral');

  const copyUrl = (url) => {
    navigator.clipboard?.writeText(url).then(() => toast('Copied URL'), () => toast('Could not copy URL'));
  };

  const askAssistant = async () => {
    const needsProv = app.provisionIntent?.projectMode === 'create' && app.provisionIntent.status !== 'provisioned';
    const prompt = needsProv
      ? `Provision new Firebase project "${app.provisionIntent.projectId}" for "${app.title}" (app_id: ${app.id}) with publish_create_project, then run publish_plan, publish_preview, and ask my approval via publish_deploy.`
      : app.lastPreviewError
        ? `Fix the last preview error for "${app.title}" (app_id: ${app.id}: ${app.lastPreviewError.message}), then re-run publish_plan, publish_preview, and ask my approval via publish_deploy.`
        : app.liveUrl
          ? `Update and publish app "${app.title}" (app_id: ${app.id}) — run publish_plan, publish_preview, and ask my approval via publish_deploy.`
          : `Put app "${app.title}" (app_id: ${app.id}) online — run publish_plan, publish_preview, and ask my approval via publish_deploy.`;
    try {
      await api(`/api/canvas/${item.id}/send`, { text: prompt + agentsFirst(app) });
      toast(`Asked assistant to publish “${app.title}”`);
    } catch (e) {
      toast(e.message);
    }
  };

  const saveConfig = async (e) => {
    e.preventDefault();
    try {
      const r = await api(`/api/publish/apps/${encodeURIComponent(app.id)}/config`, {
        projectId: $proj.value.trim(),
        siteId: $site.value.trim(),
      });
      S.publish = { ...S.publish, ...r };
      toast('Saved project & site for this app');
      renderCanvas();
    } catch (err) {
      toast(err.message);
    }
  };

  const doRefresh = async () => {
    try {
      const r = await api(`/api/publish/apps/${encodeURIComponent(app.id)}/refresh`, {});
      S.publish = { ...S.publish, ...r };
      toast('Release history refreshed');
      renderCanvas();
    } catch (err) {
      toast(err.message);
    }
  };

  const doRollback = async () => {
    if (!prevRelease) return;
    const ok = await confirm({
      title: `Roll back ${app.title}?`,
      message: `Restore ${app.siteId}.web.app to release ${shortVer(prevRelease.versionName)} from ${when(prevRelease.releaseTime)}.`,
      ok: 'Roll back',
      danger: true,
    });
    if (!ok) return;
    try {
      const r = await api(`/api/publish/apps/${encodeURIComponent(app.id)}/rollback`, { versionName: prevRelease.versionName });
      S.publish = { ...S.publish, ...r };
      toast(`Rolled back ${app.title} to ${shortVer(prevRelease.versionName)}`);
      renderCanvas();
    } catch (err) {
      toast(err.message);
    }
  };

  const acctRow = prov?.connected
    ? h('div', { class: 'app-pub-acct small' },
        chip('Firebase signed in', 'ok', { dot: true }),
        h('span', {}, prov.account || 'Connected'),
        S.mode === 'one' ? h('a', { href: '/setup#settings/accounts/firebase', class: 'small' }, 'Manage account') : null)
    : h('div', { class: 'app-pub-acct small' },
        chip('Firebase not signed in', 'warn'),
        h('span', { class: 'muted' }, 'Sign in once to publish to your Firebase project.'),
        S.mode === 'one' ? h('a', { href: '/setup#settings/accounts/firebase', class: 'small' }, 'Settings → Accounts') : null);

  return h('section', { class: 'app-pub-panel', 'data-app-publish-panel': app.id, 'data-pub-rev': rev, 'aria-label': `Publish and status for ${app.title}` },
    h('div', { class: 'app-pub-head' },
      h('div', { class: 'app-pub-title' },
        h('b', {}, app.title),
        h('code', { class: 'small' }, app.id),
        statusChip,
        app.tier ? chip(app.tier, 'info') : null,
        app.rulesChecked ? chip('Rules checked', 'ok', { dot: true }) : null),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'primary', 'data-act': 'app-pub-ask', onclick: askAssistant }, app.liveUrl ? 'Publish update' : 'Publish with assistant'),
        h('button', { type: 'button', class: 'ghost icon-btn', title: 'Close Publish panel', 'aria-label': 'Close Publish panel', onclick: () => togglePanel(item.id) }, icon('x')))),

    h('div', { class: 'app-pub-stack small muted' },
      h('b', { style: 'color:var(--ts-text)' }, stackName(app.stack)),
      app.stack === 'browser-only-hosting' ? ' · Data stays in your browser (localStorage / IndexedDB)' : null),

    acctRow,

    h('form', { class: 'app-pub-cfg', onsubmit: saveConfig },
      h('label', { class: 'small' }, h('span', { class: 'muted' }, 'Firebase project ID'), $proj),
      h('label', { class: 'small' }, h('span', { class: 'muted' }, 'Hosting site ID'), $site),
      h('button', { type: 'submit', 'data-act': 'app-pub-save' }, 'Save target')),

    app.lastPreviewError
      ? h('div', { class: 'app-pub-error small', 'data-app-preview-error': app.lastPreviewError.code || 'ERROR', role: 'alert' },
          h('div', { class: 'app-pub-error-head' },
            chip('Last preview failed', 'down'),
            h('span', { class: 'muted' }, when(app.lastPreviewError.at))),
          h('p', { class: 'app-pub-error-msg' }, app.lastPreviewError.message),
          app.lastPreviewError.hint ? h('p', { class: 'app-pub-error-hint muted' }, `How to fix: ${app.lastPreviewError.hint}`) : null)
      : null,

    h('dl', { class: 'app-pub-facts small' },
      h('dt', {}, 'URL'),
      h('dd', { class: 'row' },
        app.liveUrl
          ? [
              h('a', { href: app.liveUrl, target: '_blank', rel: 'noopener noreferrer', class: 'mono' }, app.liveUrl),
              h('button', { type: 'button', class: 'ghost small', onclick: () => copyUrl(app.liveUrl) }, icon('copy'), 'Copy'),
            ]
          : h('span', { class: 'muted' }, 'Not published yet — preview and approve in chat to publish.')),
      app.previewUrl ? [h('dt', {}, 'Last preview'), h('dd', {}, h('a', { href: app.previewUrl, target: '_blank', rel: 'noopener noreferrer', class: 'mono' }, app.previewUrl))] : null,
      app.lastDeployAt ? [h('dt', {}, 'Last deploy'), h('dd', {}, `${when(app.lastDeployAt)} · ${shortVer(app.currentVersion)}${app.deployTarget === 'emulator' ? ' (Firebase Hosting emulator)' : ''}`)] : null,
      app.fileCount ? [h('dt', {}, 'Bundle'), h('dd', {}, `${app.fileCount} file${app.fileCount === 1 ? '' : 's'} (${fmtBytes(app.totalBytes)})`)] : null,
      app.rulesSummary ? [h('dt', {}, 'Firestore rules'), h('dd', {}, app.rulesSummary)] : null),

    agentsPart(app, renderCanvas),

    rels.length
      ? h('div', { class: 'app-pub-rels' },
          h('div', { class: 'app-pub-rels-head small' },
            h('b', {}, 'Release history'),
            h('div', { class: 'row' },
              app.deployTarget !== 'emulator' ? h('button', { type: 'button', class: 'ghost small', 'data-act': 'app-pub-refresh', onclick: doRefresh }, icon('refresh-cw'), 'Refresh') : null,
              app.deployTarget !== 'emulator'
                ? h('button', { type: 'button', class: 'danger small', 'data-act': 'app-pub-rollback', disabled: !prevRelease, title: prevRelease ? `Roll back to ${shortVer(prevRelease.versionName)}` : 'Deploy at least twice to enable rollback', onclick: doRollback }, icon('rotate-ccw'), 'Roll back')
                : null)),
          h('ul', { class: 'app-pub-rel-list small' },
            ...rels.slice(0, 5).map((r) =>
              h('li', { 'data-pub-release-type': r.type },
                chip(r.type, r.type === 'ROLLBACK' ? 'warn' : r.versionName === app.currentVersion ? 'ok' : 'neutral'),
                h('code', {}, shortVer(r.versionName)),
                h('span', { class: 'muted' }, when(r.releaseTime)),
                r.message ? h('span', { class: 'muted' }, `· ${r.message}`) : null))))
      : null,

    h('p', { class: 'app-pub-foot small muted' }, `${app.agents ? 'The app is free on the Firebase Spark plan; the server for AI agents needs pay-as-you-go (2 million calls a month free).' : 'Free on Firebase Spark plan (Hosting 10 GB storage, 360 MB/day transfer).'} Every live publish previews first and asks for your approval card.`),
  );
}

registerItemActions(itemPublishAction);
registerItemPanel(itemPublishPanel);
registerItemMenuExtra(itemPublishMenuEntries);
