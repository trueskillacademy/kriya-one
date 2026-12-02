// Agent panel: "Update / reload app" in the Settings menu (the gear by the voice controls). The panel has no service
// worker of its own; the browser (Android Chrome, desktop Chrome, the Kriya Desktop shell) may still hold its files, so
// this empties any caches on the panel's origin, asks a service worker that may control it to update, and reloads from
// the network. After the reload, "Updated to <version>" (the agent's version, from /healthz). The launchpad's own
// button is launchpad/web/appupdate.js.

const FLAG = 'kriya-panel-update';

/** The agent's version ("0.1.0+2c5529f"), or '' when /healthz can't be read. */
export async function panelVersion() {
  try {
    return String((await (await fetch('/healthz', { cache: 'no-store' })).json()).version ?? '');
  } catch {
    return '';
  }
}

export async function updatePanel({ reload = () => location.reload() } = {}) {
  try {
    sessionStorage.setItem(FLAG, JSON.stringify({ from: await panelVersion(), at: Date.now() }));
  } catch {}
  for (const reg of (await navigator.serviceWorker?.getRegistrations().catch(() => [])) ?? []) await reg.update().catch(() => {});
  if (window.caches) for (const k of await caches.keys().catch(() => [])) await caches.delete(k).catch(() => {});
  reload();
}

/** At start: after an update, the toast. */
export async function announcePanelUpdate(toast) {
  let was = null;
  try {
    was = JSON.parse(sessionStorage.getItem(FLAG) ?? 'null');
    sessionStorage.removeItem(FLAG);
  } catch {}
  if (!was || Date.now() - was.at > 120_000) return;
  const now = await panelVersion();
  toast(now ? `Updated to ${now}${was.from && was.from !== now ? ` (was ${was.from})` : ''}` : 'Reloaded');
}
