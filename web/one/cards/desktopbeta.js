// NAT-DESKCTL1 (0.5.9, stream desktop-setup): "Desktop control (Beta)" section inside Settings → Devices → Machines.
// Uses pinned agent-desktop 1.4.1 downloaded on demand only when the signed-in user turns the switch on.
import { button, chip } from '../../kit/kit.js';
import { api } from '../core.js';
import { busy, copyBtn, h } from '../ui.js';

const OS_STEPS = [
  {
    id: 'darwin',
    label: 'macOS (Accessibility permission)',
    steps: [
      'Open System Settings → Privacy & Security → Accessibility.',
      (db) => `Turn on “${db?.permission?.entry ?? 'node'}”. That is the program inside Kriya One that does the work. Turning on “Kriya One” is not enough.`,
      (db) => [
        `Is “${db?.permission?.entry ?? 'node'}” not in the list? Press +, then Shift + Command + G, paste this path and press Open:`,
        db?.permission?.path
          ? h('div', { class: 'row db-path' }, h('code', { class: 'grow', 'data-desktop-beta-node': '' }, db.permission.path), nodeCopy(db.permission.path))
          : ' (the path is shown here when Kriya runs on that Mac)',
      ],
      'Press Check again. No restart is needed.',
      'First run: if macOS warns about an unidentified developer, open System Settings → Privacy & Security and click Open Anyway.',
    ],
  },
  {
    id: 'win32',
    label: 'Windows',
    steps: [
      'No extra permission is needed for regular apps.',
      'First run: Windows SmartScreen may ask once because agent-desktop.exe is unsigned — choose More info → Run anyway.',
      'Apps running as Administrator cannot be controlled.',
    ],
  },
  {
    id: 'linux',
    label: 'Linux',
    steps: [
      'Works inside a GNOME Wayland or X11 desktop session using Accessibility (AT-SPI); no admin password is needed.',
      'On GNOME, turn on Settings → Accessibility if apps do not show their buttons.',
      'For web pages, Kriya uses its browser tool instead of typing into browser windows.',
    ],
  },
];

function nodeCopy(path) {
  const b = copyBtn(path);
  b.setAttribute('aria-label', 'Copy the path of node');
  return b;
}

function statusChipOf(db) {
  if (!db) return chip('Loading', 'neutral');
  if (!db.supported || db.install?.state === 'unsupported') return chip('Not available', 'warn');
  if (db.install?.state === 'downloading') return chip('Downloading…', 'info', { dot: true });
  if (db.install?.state === 'failed') return chip('Download failed', 'down', { dot: true });
  if (!db.on) return chip('Off', 'neutral');
  if (db.install?.state !== 'installed') return chip('Not installed', 'warn');
  if (db.check?.accessibility === 'granted') return chip('Ready', 'ok', { dot: true });
  if (db.check?.accessibility === 'denied') return chip('Needs permission', 'warn', { dot: true });
  return chip('On', 'ok', { dot: true });
}

function statusLineOf(db) {
  if (!db) return 'Checking desktop control status…';
  if (!db.supported || db.install?.state === 'unsupported') {
    return db.install?.why || `No official agent-desktop ${db.version} release is published for ${db.platform}/${db.arch}.`;
  }
  if (db.install?.state === 'downloading') {
    const loaded = db.install.loaded ?? 0;
    const total = db.install.total;
    if (total) return `Downloading agent-desktop ${db.version} (${Math.round((loaded / total) * 100)}%)…`;
    return `Downloading agent-desktop ${db.version}…`;
  }
  if (db.install?.state === 'failed') {
    return db.install.why || 'Download failed. Check your connection and try again.';
  }
  if (!db.on) {
    return db.install?.state === 'installed'
      ? `Off · agent-desktop ${db.version} is already installed on this computer.`
      : `Off · turning this on downloads agent-desktop ${db.version} into Kriya’s data folder and checks its SHA-256.`;
  }
  if (db.check?.accessibility === 'granted') {
    return `On · ${db.check.version || `agent-desktop ${db.version}`} is installed and Accessibility permission is granted.`;
  }
  if (db.check?.accessibility === 'denied') {
    return `On · ${db.check.version || `agent-desktop ${db.version}`} is installed, but Accessibility permission is needed.`;
  }
  return `On · agent-desktop ${db.version} is installed.`;
}

function formatCheckTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

/**
 * Render the "Desktop control (Beta)" panel inside Settings → Devices → Machines.
 */
export function desktopBetaSection(db, { refresh, tell }) {
  const downloading = db?.install?.state === 'downloading';
  const failed = db?.install?.state === 'failed';
  const unsupported = db ? !db.supported || db.install?.state === 'unsupported' : false;
  const on = db?.on === true;

  const toggleBeta = (e) => busy(e.target, async () => {
    const next = e.target.checked;
    try {
      const r = await api('/api/one/desktop-beta', { on: next, machine: 'local' });
      await refresh();
      if (next) {
        tell(r.check?.summary || `Desktop control (Beta) is on (agent-desktop ${r.version}).`, r.check?.ok === false ? 'warn' : 'ok');
      } else {
        tell('Desktop control (Beta) is off.', 'ok');
      }
    } catch (err) {
      e.target.checked = !next;
      await refresh();
      tell(err.message, 'err');
    }
  });

  const retryInstall = (e) => busy(e.currentTarget ?? e.target, async () => {
    try {
      const r = await api('/api/one/desktop-beta', { on: true, machine: 'local' });
      await refresh();
      tell(r.check?.summary || `Desktop control (Beta) is on (agent-desktop ${r.version}).`, r.check?.ok === false ? 'warn' : 'ok');
    } catch (err) {
      await refresh();
      tell(err.message, 'err');
    }
  });

  const checkAgain = (e) => busy(e.currentTarget ?? e.target, async () => {
    try {
      await api('/api/one/desktop-beta/check', {});
      await refresh();
    } catch (err) {
      tell(err.message, 'err');
    }
  });

  const pct = downloading && db.install.total ? Math.min(100, Math.round(((db.install.loaded ?? 0) / db.install.total) * 100)) : null;
  const check = db?.check ?? null;
  const checkTime = formatCheckTime(check?.at);
  const currentOs = db?.platform || '';

  return h(
    'section',
    { class: 'db-card', 'data-desktop-beta': on ? 'on' : 'off', 'data-desktop-beta-state': db?.install?.state ?? 'loading', 'aria-label': 'Desktop control (Beta)' },
    h(
      'div',
      { class: 'db-head' },
      h('div', { class: 'db-title-wrap' }, h('h3', { class: 'db-title' }, 'Desktop control'), chip('Beta', 'info')),
      statusChipOf(db),
    ),
    h('p', { class: 'small db-desc' }, 'When you ask, your assistant can read the open window, click buttons, type text and open apps on this computer.'),
    h('p', { class: 'small muted db-never' }, 'It will never read or type passwords, and it will never send, pay or delete anything without asking you first. One yes covers the same kind of step in the same app. It asks about each button whose words it can’t read (another language).'),
    h('p', { class: 'small muted' }, 'To end it, press Stop in the bar at the top of Kriya: moving the mouse does not stop it.'),
    h(
      'label',
      { class: 'choice db-switch' },
      h('input', {
        type: 'checkbox',
        name: 'desktop-beta',
        'aria-label': 'Desktop control (Beta) on this computer',
        checked: on,
        disabled: downloading || (!on && unsupported),
        onchange: toggleBeta,
      }),
      h(
        'span',
        { style: 'display:grid;gap:2px' },
        h('b', {}, `Desktop control (Beta): ${on ? 'on' : 'off'}`),
        h('span', { class: 'muted small', style: 'font-weight:400', 'data-desktop-beta-status': '' }, statusLineOf(db)),
      ),
    ),
    downloading && pct !== null ? h('progress', { class: 'dl', max: '100', value: String(pct), 'aria-label': 'agent-desktop download progress' }) : null,
    h(
      'div',
      { class: 'row db-actions' },
      button({
        label: 'Check again',
        size: 'sm',
        icon: 'refresh-cw',
        disabled: downloading,
        attrs: { name: 'desktop-beta-check', 'aria-label': 'Check desktop control status and permissions again' },
        onClick: checkAgain,
      }),
      failed
        ? button({
            label: 'Retry download',
            size: 'sm',
            variant: 'primary',
            icon: 'download',
            attrs: { name: 'desktop-beta-retry', 'aria-label': 'Retry downloading agent-desktop' },
            onClick: retryInstall,
          })
        : null,
    ),
    check
      ? h(
          'div',
          { class: `db-result${check.ok ? ' db-result--ok' : ''}`, role: 'status', 'data-desktop-beta-result': '' },
          h('span', { class: 'small' }, checkTime ? `Checked at ${checkTime}: ${check.summary}` : check.summary),
          check.suggestion ? h('span', { class: 'small muted db-suggestion' }, check.suggestion) : null,
        )
      : null,
    h(
      'div',
      { class: 'db-steps', 'data-desktop-beta-steps': '' },
      h('span', { class: 'small muted db-steps-label' }, 'Setup steps by operating system'),
      ...OS_STEPS.map((os) =>
        h(
          'details',
          { class: 'db-os', 'data-os': os.id, open: currentOs === os.id || (!currentOs && os.id === 'darwin') },
          h('summary', { class: 'small' }, os.label),
          h('ol', { class: 'db-os-list small muted' }, ...os.steps.map((s) => h('li', {}, typeof s === 'function' ? s(db) : s))),
        ),
      ),
    ),
  );
}
