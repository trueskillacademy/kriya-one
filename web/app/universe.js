// Kriya Universe in the main window: its button in the top bar and its item in the ⋯ menu, only while "(Beta)" is on. In the
// desktop app it opens in a full-screen window of its own (desktop/universewin.mjs), and this window is quiet while that
// one is on the screen; in a browser it is a page, and its Back comes back here. The shell is told of the switch, and of
// the visible name, for its tray entry (local and remote alike).
import { icon } from '/ui/icons.js';
import { quietFor } from '/ui/app/companion.js';
import { S } from '/ui/app/state.js';

const desk = window.kriyaDesktop?.universe ?? null;
let now = null; // { name } while it is on

const open = () => (desk ? void desk.open() : void (location.href = '/universe'));

/** After every load of the panel's state, and when the setting changes. */
export async function universeSetting(want = S.config?.universe ?? null) {
  if (JSON.stringify(want) === JSON.stringify(now) && (now || !desk)) return;
  now = want;
  const b = document.getElementById('btn-universe');
  b.hidden = !now;
  if (now) {
    b.title = `${now.name}: a full screen of apps that Kriya works in`;
    b.replaceChildren(icon('layout-grid'), Object.assign(document.createElement('span'), { className: 'lbl', textContent: now.name }));
    b.setAttribute('aria-label', now.name);
    b.onclick = open;
  }
  if (desk) quietFor('universe', !!(await desk.on(!!now, now?.name ?? '').catch(() => null))?.open);
}
desk?.onOpen((on) => quietFor('universe', on));

/** The ⋯ menu's item, or null. */
export const universeItem = () => (now ? { id: 'universe', icon: 'layout-grid', label: now.name, sub: 'full screen of apps that Kriya works in', action: true, run: open } : null);

// Switched on or off in Settings while this page is open (server event `universe`, passed on by web/app/boot.js).
addEventListener('kriya:universe', (e) => void universeSetting(e.detail));
