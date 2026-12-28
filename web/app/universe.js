// The way to the OS view from Classic: a button in the top bar and an item in the ⋯ menu. In the desktop app the OS view
// lies over this page, in the same window (desktop/universewin.mjs): this page is then quiet, and the keyboard and a screen
// reader pass it by. In a browser it is a page of its own, and its Back comes back here. The shell is told the visible
// name, for its menu (local and remote alike). Which view Kriya opens in: web/viewgate.js.
import { icon } from '/ui/icons.js';
import { quietFor } from '/ui/app/companion.js';
import { S } from '/ui/app/state.js';
import { hasToken } from '/ui/panelauth.js';
import { toOsView } from '/ui/app/viewchoice.js';

const desk = window.kriyaDesktop?.universe ?? null;
let name = '';

function covered(on) {
  document.body.inert = on;
  quietFor('universe', on);
}
/** After every load of the panel's state. */
export async function universeSetting() {
  const want = (hasToken() && S.config?.universe?.name) || ''; // without its key (web/viewgate.js) the OS view can do nothing
  if (want !== name) {
    name = want;
    const b = document.getElementById('btn-universe');
    b.hidden = !name;
    b.title = `${name}: a full screen of apps that Kriya works in`;
    b.replaceChildren(icon('layout-grid'), Object.assign(document.createElement('span'), { className: 'lbl', textContent: `Switch to ${name}` }));
    b.setAttribute('aria-label', `Switch to ${name}`);
    b.onclick = toOsView;
  }
  if (desk) covered(!!(await desk.on(!!name, name).catch(() => null))?.open);
}
desk?.onOpen(covered);

/** The ⋯ menu's item, or null. */
export const universeItem = () => (name ? { id: 'universe', icon: 'layout-grid', label: `Switch to ${name}`, sub: 'full screen of apps that Kriya works in', action: true, run: toOsView } : null);
