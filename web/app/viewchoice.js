// The OS view from Classic, for good: Kriya opens there from then on, on every device (server/osdesk.ts keeps it). For the top
// bar and the menu (web/app/universe.js); Settings has its own way to the server (web/one/cards/view.js).
import { panelFetch } from '/ui/panelauth.js';

const desk = window.kriyaDesktop?.universe ?? null;
const keep = (view) => panelFetch('/api/os/desk/view', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ view }) }).catch(() => {});

/** The OS view opens, also when the choice could not be kept: then only the next start is as before. */
export async function toOsView() {
  await keep('os');
  if (desk) await desk.open();
  else location.href = '/universe';
}
// The desktop app's menu switched at once (desktop/universewin.mjs); the page that was there keeps the choice.
desk?.onKeep?.((view) => void keep(view));
