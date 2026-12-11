// HS1 · the guard of one machine joined with Kriya Host (Settings → Devices → Machines): host workers there run in an
// OS sandbox (server/hosts/guard.ts, host/sandbox*.go). UI1 (0.4.12): the machine's row has an actionable Guard
// button ("Guard: Guarded ▾"; it opens the machine's dialog on its Guard tab, machinedialog.js); the dialog's head has
// the guard's chip; the Guard tab is guardPanel: what workers always have (any command, the full network, Docker: the
// founder's decisions of 9 Dec 2026, with Docker's trade-off said plainly), folders read-write / read-only / blocked,
// the home folder ("~": the home minus the key files), the key files (always hidden), "Allow everything" (a confirm, a
// warning, red) and "Run unguarded" (the owner's explicit choice where the machine can't guard).
import { button, chip, confirm } from '../../kit/kit.js';
import { icon } from '../../icons.js';
import { api } from '../core.js';
import { busy, h } from '../ui.js';

// The key files (server/hosts/guard.ts KEY_FILES_TEXT) and Docker's trade-off (DOCKER_NOTE), in the same words.
export const KEY_FILES = 'SSH and GPG keys, Claude Code’s sign-in, git’s sign-ins, Kriya’s own keys and tokens, browser profiles, cloud credentials, password stores';
export const DOCKER_NOTE = 'With Docker, workers can reach everything on this machine, including the hidden key files.'; // native-copy: allow (Docker installed on a joined machine)
const ALLOW_ALL_WARNING =
  `Host workers on this machine get every folder its user can open: they can read, change or delete any of it. Only the key files stay out of reach (${KEY_FILES}). A worker that goes wrong, or is talked into it by what it reads, can damage what is there.`;
const UNGUARDED_WARNING =
  'Host workers on this machine will run with no guard at all: every folder, the key files (SSH keys, sign-ins, credentials) too. Choose it only for a machine you would hand to the worker anyway.';

// pending (HS1 rollout): joined before the guard, an older Kriya Host: running unguarded until it is updated (yellow).
// outdated (KH1): guarded on bubblewrap by a Kriya Host older than the 0.4.13 fix: refused until it is updated (amber).
export const GUARD_STATUS = { guarded: 'ok', 'allow-all': 'down', unguarded: 'down', unavailable: 'warn', pending: 'warn', outdated: 'warn' };
// The words on the row's button: short, the state only.
const SHORT = { guarded: 'Guarded', 'allow-all': 'Allow everything', unguarded: 'Unguarded', unavailable: 'Unavailable', pending: 'Pending', outdated: 'Update Kriya Host' };
const iconOf = (state) => (state === 'guarded' ? 'shield-check' : 'triangle-alert');


/** The guard's status chip (the dialog's head, the Overview): green Guarded, red Allow everything / Unguarded, amber. */
export function guardBadge(mc) {
  const g = mc.guard;
  if (!g) return null;
  return h('span', { 'data-guard-badge': g.state }, chip(g.label, GUARD_STATUS[g.state] ?? 'neutral', { dot: true, icon: iconOf(g.state), title: g.line }));
}

/** The row's Guard button: a button-chip in the guard's colour with a chevron; it opens the dialog on Guard. */
export function guardButton(mc, onOpen) {
  const g = mc.guard;
  if (!g) return null;
  return h(
    'button',
    { type: 'button', class: 'guard-btn', name: 'machine-guard', 'data-key': `${mc.id}-guard-btn`, 'data-guard-tone': g.state, title: 'Change the folders workers get', 'aria-label': `Guard on ${mc.label}: ${g.label}. Change the folders workers get`, onclick: onOpen },
    icon(iconOf(g.state)),
    h('span', {}, `Guard: ${SHORT[g.state] ?? g.label}`),
    icon('chevron-down', 'guard-btn-chev'),
  );
}

// Install guidance: its words, and the commands to run (after "as root:") as code.
const hintOf = (t) => {
  const i = t.indexOf('as root: ');
  return i < 0 ? h('span', { class: 'mc-g-hint' }, ' ', t) : h('span', { class: 'mc-g-hint' }, ' ', t.slice(0, i + 8), h('code', { class: 'mc-g-cmd' }, t.slice(i + 9)));
};
const BACKEND = { bwrap: 'bubblewrap + seccomp', landlock: 'Landlock + seccomp', seatbelt: 'Seatbelt' };

/**
 * The Guard tab of a machine's dialog. ctx: refresh(), say(text, kind), updateHost(e), and now(): the machine's
 * settings as last read (a redraw keeps a button that looks the same, with the handler it was made with: the handlers
 * read the folders from now(), never from the drawing they came with).
 */
export function guardPanel(mc, ctx) {
  const g = mc.guard;
  if (!g) return [h('p', { class: 'muted small' }, 'This machine reports no guard.')];
  const s = g.settings;
  const now = () => ctx.now?.() ?? s;
  const save = (change, done) => async (e) => {
    await busy(e.currentTarget ?? e.target, async () => {
      try {
        await api(`/api/one/machines/${mc.id}/guard`, change);
        await ctx.refresh();
        ctx.say(done, 'ok');
      } catch (err) {
        ctx.say(err.message, 'err');
      }
    });
  };
  const folderRow = (p, kind) =>
    h(
      'li',
      { class: 'mc-g-folder', 'data-key': `${mc.id}-g-${kind}-${p}`, 'data-guard-folder': kind },
      h('code', {}, p),
      chip(kind === 'rw' ? 'read-write' : kind === 'ro' ? 'read-only' : 'blocked', kind === 'rw' ? 'info' : kind === 'ro' ? 'neutral' : 'down'),
      button({ label: `Remove ${p}`, variant: 'icon', size: 'sm', icon: 'x', attrs: { name: 'guard-folder-remove' }, onClick: (e) => save({ [kind]: now()[kind].filter((x) => x !== p) }, `${p} removed from ${mc.label}’s guard.`)(e) }),
    );
  // Typed text survives the 5 s redraw (web/kit/live.js patch keeps form state by name).
  const $path = h('input', { type: 'text', name: `guard-path-${mc.id}`, placeholder: '~/projects/site or /data/models', 'aria-label': `Folder on ${mc.label}`, autocomplete: 'off', spellcheck: 'false' });
  const $access = h('select', { name: `guard-access-${mc.id}`, 'aria-label': 'Access' }, h('option', { value: 'rw' }, 'Read-write'), h('option', { value: 'ro' }, 'Read-only'), h('option', { value: 'blocked' }, 'Blocked'));
  // The inputs are read at the click (a redraw may have put the live ones, which hold the typing, in their place).
  const addFolder = async (e) => {
    const box = (e.currentTarget ?? e.target).closest('.mc-g-add');
    const $p = box?.querySelector('input') ?? $path;
    const p = $p.value.trim();
    const kind = box?.querySelector('select')?.value ?? $access.value;
    if (!p) return ctx.say('Type a folder first (absolute, or ~/… under the home).', 'err');
    const $btn = box?.querySelector('button') ?? e.currentTarget;
    await save({ [kind]: [...now()[kind], p] }, `${p} ${kind === 'blocked' ? 'blocked' : `allowed (${kind === 'rw' ? 'read-write' : 'read-only'})`} on ${mc.label}.`)({ currentTarget: $btn });
    $p.value = '';
  };
  // Enter in the path adds it (inside the dialog's form it would otherwise submit the form: close the dialog).
  $path.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault();
    void addFolder(e);
  });
  // The home folder: a plain grant ("~" read-write), the key files still hidden inside it.
  const homeOn = s.rw.includes('~');
  const setHome = (e) => save({ rw: e.target.checked ? [...s.rw, '~'] : s.rw.filter((p) => p !== '~') }, e.target.checked ? `${mc.label}: host workers get the home folder (minus the key files).` : `${mc.label}: the home folder no longer given.`)(e);
  const setAllowAll = async (e) => {
    const on = e.target.checked;
    e.target.checked = !on;
    if (on && !(await confirm({ title: `Allow everything on ${mc.label}?`, message: ALLOW_ALL_WARNING, ok: 'Allow everything', danger: true }))) return;
    await save({ allowAll: on }, on ? `${mc.label}: every folder allowed, except the key files.` : `${mc.label}: back to the allowed folders only.`)(e);
  };
  const setUnguarded = async (e) => {
    const on = e.target.checked;
    e.target.checked = !on;
    if (on && !(await confirm({ title: `Run host workers on ${mc.label} unguarded?`, message: UNGUARDED_WARNING, ok: 'Run unguarded', danger: true }))) return;
    await save({ unguarded: on }, on ? `${mc.label}: host workers run unguarded.` : `${mc.label}: host workers run inside the guard again.`)(e);
  };
  // HS1 rollout: a machine joined before the guard. One click updates Kriya Host there; or the guard can be required now.
  // KH1: also a Kriya Host too old for the guard here (outdated): the same one click.
  const updating = mc.update?.state === 'updating' || !!mc.hostUpdate;
  const pendingBox = () =>
    h(
      'div',
      { class: 'mc-g-pending-box', 'data-guard-pending': '', role: 'note' },
      h('span', {}, updating ? `Updating Kriya Host on ${mc.label}. ${g.state === 'outdated' ? 'Guarded host workers start there once it is back.' : 'Its host workers run unguarded until it reports the guard.'}` : g.state === 'outdated' ? g.line : `${mc.label} was joined before the guard. Its host workers still run as before, without it. Update Kriya Host there and the guard turns on by itself.`),
      h('div', { class: 'row', style: 'gap:8px;flex-wrap:wrap' },
        button({ label: updating ? 'Updating…' : 'Update Kriya Host', variant: 'primary', size: 'sm', icon: 'refresh-cw', attrs: { name: 'guard-update-host' }, disabled: !mc.online || updating, onClick: ctx.updateHost }),
        g.state === 'outdated' ? null : button({ label: 'Require the guard now', size: 'sm', attrs: { name: 'guard-require' }, onClick: save({ pending: false }, `${mc.label}: host workers need the guard now (refused until Kriya Host there has it).`) }),
      ),
      mc.online ? null : h('span', { class: 'muted small' }, `${mc.label} is offline: update it when it is back.`),
    );
  const caps = g.caps;
  const always = caps?.blocked ?? [];
  const sandbox = caps?.available
    ? `Sandbox: ${BACKEND[caps.backend] ?? caps.backend}${caps.reason ? ` (${caps.reason})` : ''}. It limits files only. Every worker gets its job folder (read-write), the folders below, the harness and its runtime (read-only) and a private tmp; the rest of the home is hidden.`
    : caps?.reason || g.line;
  return [
    h(
      'div',
      { class: 'mc-guard-panel', 'data-machine-guard': mc.id, 'data-state': g.state },
      h('p', { class: `small ${g.state === 'unavailable' ? 'note' : 'muted'}`, 'data-guard-reason': '' }, sandbox, caps?.hint ? hintOf(caps.hint) : null),
      g.state === 'allow-all' ? h('p', { class: 'mc-g-warn', role: 'note', 'data-guard-warning': '' }, ALLOW_ALL_WARNING) : null,
      g.state === 'unguarded' ? h('p', { class: 'mc-g-warn', role: 'note', 'data-guard-warning': '' }, UNGUARDED_WARNING) : null,
      g.state === 'pending' || g.state === 'outdated' ? pendingBox() : null,
      h(
        'div',
        { class: 'mc-g-sec', 'data-guard-open': '' },
        h('span', { class: 'small' }, h('b', {}, 'Always open'), h('span', { class: 'muted' }, ' · any command, the full network, Docker (no approval)')), // native-copy: allow (Docker on a joined Kriya Host machine)
        h('p', { class: 'mc-g-warn small', role: 'note', 'data-guard-docker': '' }, DOCKER_NOTE),
      ),
      h(
        'div',
        { class: 'mc-g-sec' },
        h('span', { class: 'small' }, h('b', {}, 'Folders'), h('span', { class: 'muted' }, ' · beyond the job folder')),
        s.rw.length + s.ro.length + s.blocked.length ? h('ul', { class: 'mc-g-list' }, [...s.rw.map((p) => folderRow(p, 'rw')), ...s.ro.map((p) => folderRow(p, 'ro')), ...s.blocked.map((p) => folderRow(p, 'blocked'))]) : h('span', { class: 'muted small' }, 'No more folders: the job folder only.'),
        h('div', { class: 'mc-g-add' }, $path, $access, button({ label: 'Add', size: 'sm', icon: 'plus', attrs: { name: 'guard-folder-add' }, onClick: addFolder })),
        h('label', { class: 'choice' }, h('input', { type: 'checkbox', name: 'guard-home', checked: homeOn, disabled: g.state === 'unguarded' || s.allowAll, onchange: setHome }), h('span', {}, h('b', {}, 'The home folder'), h('span', { class: 'muted small' }, 'All of ~ read-write (install apps, set up PATH, shell start files), minus the key files'))),
        h('p', { class: 'small muted mc-g-always', 'data-guard-always': '' }, h('b', {}, 'Key files, always hidden'), ` (even in a folder given, even with Allow everything): ${KEY_FILES}.`, always.length ? h('span', { class: 'mono' }, ' ', always.join(' · ')) : null),
      ),
      h(
        'div',
        { class: 'mc-danger-grid' },
        h('label', { class: 'choice mc-g-danger' }, h('input', { type: 'checkbox', name: 'guard-allow-all', checked: s.allowAll, disabled: g.state === 'unguarded', onchange: setAllowAll }), h('span', {}, h('b', {}, 'Allow everything'), h('span', { class: 'muted small' }, 'Every folder, except the key files'))),
        h('label', { class: 'choice mc-g-danger' }, h('input', { type: 'checkbox', name: 'guard-unguarded', checked: s.unguarded, onchange: setUnguarded }), h('span', {}, h('b', {}, 'Run unguarded'), h('span', { class: 'muted small' }, g.state === 'unavailable' ? 'This machine can’t guard its workers: let them run without it' : 'No OS sandbox at all on this machine'))),
      ),
    ),
  ];
}
