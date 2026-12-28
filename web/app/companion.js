// COMPANION1: Companion in the main window: the ⋯ menu's item (only in the desktop app, only while "Companion (Beta)" is
// on), the shell told of that switch for its tray entry, and this window quiet while Companion's own is open. Quiet is
// what a panel hidden by the launchpad already is (web/onscreen.js): no hands-free, no take, no talk key, nothing read
// aloud, the microphone let go of. So only one window of Kriya ever listens.
import { setShown } from '/ui/onscreen.js';
import { onAppMic } from '/ui/app/appmic.js';
import { S } from '/ui/app/state.js';

const desk = window.kriyaDesktop?.companion ?? null;
let on = null;
let isOpen = false; // one of them is open
const others = new Set(); // which: 'companion', 'universe' (web/app/universe.js)
const wakers = new Set();

/** Companion's window, or the OS view's, is open: this one doesn't listen. */
export const companionOpen = () => isOpen;
/** f() when Companion closes. */
export const onCompanionClosed = (f) => void wakers.add(f);

/** A window of Kriya that listens by itself opened or closed. */
export function quietFor(who, open) {
  if (open) others.add(who);
  else others.delete(who);
  const now = others.size > 0;
  if (isOpen === now) return;
  isOpen = now;
  setShown(!now);
  if (!now) for (const f of wakers) f();
}
const opened = (on) => quietFor('companion', on);
onAppMic((name) => quietFor('app', !!name)); // an installed app has the microphone (appmic.js)

/** After every load of the panel's state, and when the setting changes: the shell shows or hides its tray entry. */
export async function companionSetting(want = S.config?.companion === true) {
  if (!desk || want === on) return;
  on = want;
  opened(!!(await desk.on(want).catch(() => null))?.open);
}

/** The ⋯ menu's item, or null. */
export const companionItem = () =>
  desk && on ? { id: 'companion', icon: 'laptop', label: 'Companion', sub: 'small window, hands-free, works in your apps', action: true, run: () => void desk.open() } : null;

desk?.onOpen(opened);

// In a browser there is no desktop app to say so: Companion's page holds a lock while it is open (web/companion/companion.js).
const LOCK = 'kriya-companion';
let watching = false;
async function watchLock() {
  if (desk || watching || !navigator.locks) return;
  watching = true;
  if ((await navigator.locks.query()).held.some((l) => l.name === LOCK)) {
    opened(true);
    await navigator.locks.request(LOCK, { mode: 'shared' }, () => {}); // given once that page is gone
    opened(false);
  }
  watching = false;
}
new BroadcastChannel(LOCK).onmessage = () => void watchLock();
void watchLock();
// Switched on or off in Settings while this page is open (server event `companion`, passed on by web/app/boot.js).
addEventListener('kriya:companion', (e) => void companionSetting(e.detail?.on === true));
