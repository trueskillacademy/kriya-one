// The OS view in the main window: its button in the top bar and its item in the ⋯ menu, only while "(Beta)" is on. In the
// desktop app it opens in a full-screen window of its own (desktop/universewin.mjs), and this window is quiet while that
// one is on the screen; in a browser it is a page, and its Back comes back here. The shell is told of the switch, and of
// the visible name, for its tray entry (local and remote alike).
//   The view Kriya was last used in is remembered by the server (server/osdesk.ts): "Switch to ..." here and "Switch to
// Classic" there set it, and Kriya's plain address opens in it. Only when this page is opened, never in the middle of a
// chat; and an address that names a place in Classic (#..., ?...) goes there.
import { icon } from '/ui/icons.js';
import { quietFor } from '/ui/app/companion.js';
import { S } from '/ui/app/state.js';
import { panelFetch } from '/ui/panelauth.js';

const desk = window.kriyaDesktop?.universe ?? null;
let now = null; // { name } while it is on
let opened = false; // the first state of this page was looked at

const go = () => (desk ? void desk.open() : void (location.href = '/universe'));
async function open() {
  // Not kept: it opens all the same, only the next start is in Classic.
  await panelFetch('/api/os/desk/view', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ view: 'os' }) }).catch(() => {});
  go();
}

/** After every load of the panel's state, and when the setting changes. */
export async function universeSetting(want = S.config?.universe ?? null) {
  const first = !opened;
  opened = true;
  if (first && want?.view === 'os' && S.viewer?.role !== 'shared' && location.pathname === '/' && !location.hash && !location.search) {
    if (!desk) {
      // The browser loaded this tab again by itself (or it was F5): the OS view then takes nothing from another window
      // (web/universe/universe.js, `takes`).
      if (document.wasDiscarded || ['reload', 'back_forward'].includes(performance.getEntriesByType('navigation')[0]?.type)) {
        try {
          sessionStorage.setItem('kriya-universe', JSON.stringify({ ...JSON.parse(sessionStorage.getItem('kriya-universe') ?? '{}'), byItself: true }));
        } catch {}
      }
      return void location.replace('/universe');
    }
    setTimeout(go); // after the shell was told below that it is on
  }
  want &&= { name: want.name };
  if (JSON.stringify(want) === JSON.stringify(now) && (now || !desk)) return;
  now = want;
  const b = document.getElementById('btn-universe');
  b.hidden = !now;
  if (now) {
    b.title = `${now.name}: a full screen of apps that Kriya works in`;
    b.replaceChildren(icon('layout-grid'), Object.assign(document.createElement('span'), { className: 'lbl', textContent: `Switch to ${now.name}` }));
    b.setAttribute('aria-label', `Switch to ${now.name}`);
    b.onclick = open;
  }
  if (desk) quietFor('universe', !!(await desk.on(!!now, now?.name ?? '').catch(() => null))?.open);
}
desk?.onOpen((on) => quietFor('universe', on));

/** The ⋯ menu's item, or null. */
export const universeItem = () => (now ? { id: 'universe', icon: 'layout-grid', label: `Switch to ${now.name}`, sub: 'full screen of apps that Kriya works in', action: true, run: open } : null);

// Switched on or off in Settings while this page is open (server event `universe`, passed on by web/app/boot.js).
addEventListener('kriya:universe', (e) => void universeSetting(e.detail));
