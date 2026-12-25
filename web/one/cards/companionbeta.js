// "Companion (Beta)" in Settings → Devices → Machines, its one card: on and off (server/companion.ts), and the set-up of
// working in the user's apps (server/agentdesktop.ts), which Companion's own window offers too (web/companion/setup.js).
import { button, chip } from '../../kit/kit.js';
import { api } from '../core.js';
import { busy, copyBtn, h } from '../ui.js';

const STEPS = {
  darwin: (p) => [
    'Open System Settings → Privacy & Security → Accessibility.',
    `Turn on “${p?.entry ?? 'node'}”. That is the program inside Kriya One that does the work. Turning on “Kriya One” is not enough.`,
    [`Is “${p?.entry ?? 'node'}” not in the list? Press +, then Shift + Command + G, paste this path and press Open:`, p?.path ? h('div', { class: 'row db-path' }, h('code', { class: 'grow', 'data-node-path': '' }, p.path), nodeCopy(p.path)) : ''],
    'Press Check again. No restart is needed.',
    'If macOS warns about an unidentified developer the first time, open System Settings → Privacy & Security and click Open Anyway.',
  ],
  win32: () => ['No extra permission is needed for regular apps.', 'Windows SmartScreen may ask once, because agent-desktop.exe is unsigned: choose More info → Run anyway.', 'Apps running as administrator can’t be used.'],
  linux: () => ['It works in a GNOME desktop session (Wayland or X11); no admin password is needed.', 'If an app does not show its buttons, turn on Settings → Accessibility on this computer.', 'For web pages, Kriya uses its own browser.'],
};
const OS = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };

function nodeCopy(path) {
  const b = copyBtn(path);
  b.setAttribute('aria-label', 'Copy the path of node');
  return b;
}

/** What each state of the set-up says: [chip, its look, the line]. */
const SAYS = {
  ready: () => ['Ready', 'ok', 'Kriya can use the apps on this computer.'],
  new: () => ['Not set up', 'neutral', 'To let Kriya use the apps on this computer, set that up once. It downloads a small program into Kriya’s data folder and checks it. Until then Companion can talk with you and work on files.'],
  off: () => ['Off', 'neutral', 'You switched this off, so Kriya does not use the apps on this computer. Press Set it up if you want that again.'],
  downloading: (s) => ['Downloading…', 'info', `Getting the program for it…${s.percent === null ? '' : ` ${s.percent}%`}`],
  failed: (s) => ['Download failed', 'down', s.why || 'The download failed. Check your connection and try again.'],
  missing: () => ['Not set up', 'warn', 'The program for it is not here any more. Press Set it up to get it again.'],
  permission: (s) => ['Needs permission', 'warn', s.why || 'This computer has not allowed it yet. Follow the steps below, then press Check again.'],
  unsupported: (s) => ['Not available', 'neutral', s.why || 'This does not work on this kind of computer yet.'],
};

export function companionSection(on, setup, { refresh, tell }) {
  const s = setup ?? null;
  const state = s?.state ?? 'loading';
  const [label, look, line] = s ? SAYS[state](s) : ['Loading', 'neutral', ''];
  const uses = ['ready', 'permission', 'missing'].includes(state); // the user's yes stands
  const post = (path, body, done) => (e) => busy(e.currentTarget ?? e.target, async () => {
    try {
      const r = await api(path, body);
      await refresh();
      const said = done(r);
      if (said) tell(...said);
    } catch (err) {
      await refresh();
      tell(err.message, 'err');
    }
  });
  const toggle = (e) => {
    const next = e.target.checked;
    return busy(e.target, async () => {
      try {
        await api('/api/one/companion', { on: next });
        await refresh();
        tell(`Companion (Beta) is ${next ? 'on' : 'off'}.`, 'ok');
      } catch (err) {
        e.target.checked = !next;
        tell(err.message, 'err');
      }
    });
  };
  const after = (r) => (r.setup?.state === 'ready' ? ['Ready: Kriya can use the apps on this computer.', 'ok'] : r.setup ? [SAYS[r.setup.state](r.setup)[2], 'warn'] : null);
  const setItUp = post('/api/one/desktop-beta', { on: true, machine: 'local' }, after);
  const acts = [
    on && ['new', 'off', 'missing', 'failed'].includes(state) ? button({ label: state === 'failed' ? 'Try again' : 'Set it up', size: 'sm', variant: 'primary', icon: 'download', attrs: { name: 'companion-setup' }, onClick: setItUp }) : null,
    ['permission', 'ready'].includes(state) ? button({ label: 'Check again', size: 'sm', icon: 'refresh-cw', attrs: { name: 'companion-check' }, onClick: post('/api/one/desktop-beta/check', {}, after) }) : null,
    uses ? button({ label: 'Don’t use my apps', size: 'sm', attrs: { name: 'companion-no-apps' }, onClick: post('/api/one/desktop-beta', { on: false, machine: 'local' }, () => ['Kriya does not use the apps on this computer any more.', 'ok']) }) : null,
  ];
  const steps = STEPS[s?.platform];
  return h(
    'section',
    { class: 'db-card', 'data-companion-beta': on ? 'on' : 'off', 'data-companion-setup': state, 'aria-label': 'Companion (Beta)' },
    h('div', { class: 'db-head' }, h('div', { class: 'db-title-wrap' }, h('h3', { class: 'db-title' }, 'Companion'), chip('Beta', 'info')), chip(on ? 'On' : 'Off', on ? 'ok' : 'neutral', { dot: on })),
    h('p', { class: 'small db-desc' }, 'A small window that listens while it is open and works on this computer. Open it from the ⋯ menu, or from Kriya’s icon in the tray or menu bar. Nothing runs before that.'),
    h('p', { class: 'small muted db-never' }, 'It asks before it sends, pays or deletes anything. You can say yes to sending; paying and deleting need a click. It never reads or types passwords. Stop ends its work at once; moving the mouse does not.'),
    h('label', { class: 'choice db-switch' },
      h('input', { type: 'checkbox', name: 'companion-beta', 'aria-label': 'Companion (Beta)', checked: on, onchange: toggle }),
      h('span', { style: 'display:grid;gap:2px' },
        h('b', {}, `Companion (Beta): ${on ? 'on' : 'off'}`),
        h('span', { class: 'muted small', style: 'font-weight:400', 'data-companion-off': '' }, on
          ? 'Switching it off ends its work and any step in your apps, and takes it out of the menus. Kriya then does not use your apps when you ask in the chat either. Your set-up is kept.'
          : uses ? 'It is not in the menus. Kriya can still use your apps when you ask in the chat.' : 'It is not in the menus, and Kriya does not use your apps when you ask in the chat.'))),
    on || uses
      ? h('div', { class: 'db-steps', 'data-companion-apps': state },
          h('div', { class: 'db-head' }, h('b', { class: 'small' }, 'Working in your apps'), chip(label, look, { dot: look !== 'neutral' })),
          h('p', { class: 'small db-desc', role: 'status' }, line),
          state === 'ready' ? h('p', { class: 'small muted db-never' }, 'This works from Companion and from the chat, with the same questions before it sends, pays or deletes. One yes covers the same kind of step in the same app. It asks about each button whose words it can’t read (another language).') : null,
          state === 'downloading' && s.percent !== null ? h('progress', { class: 'dl', max: '100', value: String(s.percent), 'aria-label': 'Download progress' }) : null,
          acts.some(Boolean) ? h('div', { class: 'row db-actions' }, ...acts) : null,
          steps && !['unsupported', 'off'].includes(state)
            ? h('details', { class: 'db-os', 'data-os': s.platform, open: state === 'permission' }, h('summary', { class: 'small' }, `What ${OS[s.platform]} needs`), h('ol', { class: 'db-os-list small muted' }, ...steps(s.permission).map((x) => h('li', {}, x))))
            : null)
      : null,
  );
}
