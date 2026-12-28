// Settings → Devices → Desktop and clicker (0.4.4 U12): the Kriya Desktop app is retired. On a computer, this app
// installed from the browser (the PWA) is the window; Kriya Host joined with --clicker brings the clicker (and, with
// desktop control, the PC itself). SET2: the retired Kriya Desktop pairing is gone (the installed app replaces it).
import { openFullscreen, setOpenFullscreen } from '../../onechrome.js';
import { initAppInstall, takeOffer } from '../../appinstall.js';
import { panelCall } from '../core.js';
import { modeOf } from '../state.js';
import { appWindow, busy, h, msg, say } from '../ui.js';

// An installed app opened on this page, or installed from it, reports in (web/appinstall.js; no first-run dialog here).
initAppInstall({ call: panelCall });
let installPrompt = null; // Chrome / Edge's beforeinstallprompt, kept for the Install button
addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  document.querySelector('[name=install-app]')?.removeAttribute('hidden');
});
export function desktopCard() {
  const installed = appWindow();
  installPrompt ??= takeOffer();
  const $m = msg();
  const $install = h('button', { type: 'button', class: 'primary', name: 'install-app', hidden: !installPrompt, onclick: () => {
    if (!installPrompt) return;
    busy($install, async () => {
      installPrompt.prompt();
      const r = await installPrompt.userChoice.catch(() => null);
      installPrompt = null;
      // The browser gives a prompt once: the button comes back with the next one (beforeinstallprompt).
      if (r?.outcome === 'accepted') say($m, 'Installed: open Kriya from your apps.', 'ok');
      else say($m, 'Not installed. The install icon in the address bar does the same any time.', 'warn');
      $install.hidden = true;
    });
  } }, 'Install this app');
  return h(
    'div',
    { class: 'card', id: 'desktop-card' },
    h('h2', {}, modeOf() === 'express' ? 'Add Kriya to your computer' : 'Desktop and clicker'),
    h('p', { class: 'small' }, h('b', {}, 'Install this app'), ': this chat in its own window on a computer. ', installed ? 'This window is the installed app.' : 'In Chrome or Edge: the install icon in the address bar (or ⋯ → Cast, save and share → Install). On an iPhone or iPad: Share → Add to Home Screen.'),
    installed ? null : h('div', { class: 'row' }, $install),
    h('p', { class: 'small', 'data-adv': '' }, h('b', {}, 'Add a machine'), ': join the computer with Kriya Host under ', h('a', { href: '#settings/devices/machines' }, 'Machines'), '. Add ', h('code', {}, '--clicker'), ' to its join command for the presenter clicker, and turn its Computer control on there to let the assistant use the computer itself (Linux for now).'),
    $m,
  );
}

// Settings for this browser only (localStorage): open full screen.
export function thisDeviceCard() {
  const $m = msg();
  const $on = h('input', {
    type: 'checkbox',
    name: 'open-fullscreen',
    checked: openFullscreen(),
    onchange: (e) => {
      setOpenFullscreen(e.target.checked);
      $state.textContent = e.target.checked ? 'On' : 'Off';
      say($m, e.target.checked ? 'On: from the next start, your first click or key makes Kriya One full screen.' : 'Off: Kriya One opens in its window.', 'ok');
    },
  });
  const $state = h('span', {}, openFullscreen() ? 'On' : 'Off');
  return h(
    'div',
    { class: 'card' },
    h('h2', {}, 'This device'),
    h('p', { class: 'muted small' }, 'Saved in this browser only: each computer, phone and TV keeps its own.'),
    h('div', { class: 'row' }, h('b', {}, 'Open full screen'), h('span', { class: 'sp', style: 'flex:1' }), h('label', { class: 'switch' }, $on, $state)),
    h('p', { class: 'muted small' }, 'Off unless you turn it on. When it is on, Kriya One goes full screen at your first click, tap or key (browsers go full screen only on something you do; a clicker press counts, and still does what it does). The full-screen button in the header, F11 and Esc switch it any time.'),
    h('p', { class: 'muted small', 'data-wco-hint': '' }, 'More room without full screen: in the installed app, click ⌃ in its title bar (Chrome or Edge: “Hide title bar”). The header then takes the title bar’s place, and the window keeps its own buttons.'),
    $m,
  );
}
