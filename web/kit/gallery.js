// The kit's gallery (/kit, web/kit/gallery.html): each building block of web/kit/kit.js, live. The tests and the
// screenshots drive it (test/kit-browser.test.ts): keep the data-demo / data-act hooks.
import { h } from './dom.js';
import { followScroll, keyed, sync } from './live.js';
import { button, card, chip, confirm, copyButton, dialog, disclosure, emptyState, field, formRow, kbd, kicker, loading, openMenu, rows, segmented, skeleton, skeletonCard, status, statusDot, tabs, toast, toggle } from './kit.js';

const $log = h('p', { id: 'log', class: 'muted', role: 'status' });
const log = (t) => ($log.textContent = t);
const section = (title, note, ...kids) => h('section', { 'data-demo': title.toLowerCase().split(' ')[0] }, h('h2', {}, title), note ? h('p', { class: 'muted' }, note) : null, ...kids);

const themeBtn = button({ label: 'Theme', variant: 'icon', icon: 'sun', onClick: () => {
  const next = { system: 'light', light: 'dark', dark: 'system' }[window.TSKit.mode()];
  window.TSKit.setMode(next);
  toast(`Theme: ${next}`, { status: 'info', ms: 1500 });
} });
document.getElementById('theme-slot').append(themeBtn);

const more = button({ label: 'More', variant: 'icon', icon: 'ellipsis', attrs: { id: 'menu-demo' } });
let speak = true;
more.addEventListener('click', () => openMenu(more, [
  { heading: 'Views' },
  { label: 'Workers', icon: 'bot', run: () => log('Picked: Workers') },
  { label: 'Tools', icon: 'wrench', run: () => log('Picked: Tools') },
  { label: 'Memory', icon: 'database', run: () => log('Picked: Memory') },
  '-',
  { label: 'Spoken replies', icon: 'volume-x', checked: speak, run: () => ((speak = !speak), log(`Spoken replies: ${speak ? 'on' : 'off'}`)) },
  { label: 'Disabled item', disabled: true },
  '-',
  { label: 'Restart', icon: 'refresh-cw', danger: true, run: () => log('Picked: Restart') },
], { label: 'More' }));

const sw = toggle({ label: 'Hands-free', checked: true, onChange: (on) => log(`Hands-free: ${on ? 'on' : 'off'}`) });
const failing = toggle({ label: 'Fails (goes back)', onChange: async () => { await new Promise((r) => setTimeout(r, 300)); throw new Error('no'); } });

const removeBtn = button({ label: 'Remove', variant: 'danger-quiet', size: 'sm', attrs: { 'data-demo': 'remove' } });
removeBtn.addEventListener('click', async () => {
  const yes = await confirm({ title: 'Remove Granite Speech?', message: 'Kriya will stop using it; you can add it again later.', ok: 'Remove', danger: true });
  log(yes ? 'Removed (not really: a demo).' : 'Kept.');
  if (yes) toast('Granite Speech removed.', { status: 'ok', action: { label: 'Undo', run: () => log('Undone.') } });
});

// ---- the second set: tabs, segmented, card, field, rows, status, dot, empty state, skeleton, copy, disclosure

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const lines = (...t) => t.map((x) => h('p', { class: 'muted' }, x));

const tabsDemo = tabs({
  label: 'Settings sections', name: 'demo', onChange: (id) => log(`Tab: ${id}`),
  tabs: [
    { id: 'general', label: 'General', icon: 'settings', panel: h('div', {}, lines('The first panel: a Node, there from the start.')) },
    { id: 'models', label: 'Models & services', icon: 'server', badge: 3, panel: () => h('div', { 'data-built': Date.now() }, lines('Built the first time its tab was shown: panel is a function.')) },
    { id: 'voice', label: 'Voice', icon: 'mic', panel: () => h('div', {}, lines('← → move and select, Home and End jump to the ends.')) },
    { id: 'phones', label: 'Phones', icon: 'smartphone', badge: 'new', panel: () => h('div', {}, lines('A badge is a small count or a word after the label.')) },
    { id: 'security', label: 'Security', icon: 'shield-check', panel: () => h('div', {}, lines('On a narrow screen the tablist scrolls sideways and snaps; it never wraps.')) },
    { id: 'about', label: 'About', panel: () => h('div', {}, lines('The last one: → from here wraps to the first.')) },
  ],
});

const themeSeg = segmented({
  label: 'Theme', name: 'theme', value: window.TSKit.mode(), onChange: (v) => (window.TSKit.setMode(v), log(`Theme: ${v}`)),
  options: [{ value: 'system', label: 'System', icon: 'monitor' }, { value: 'light', label: 'Light', icon: 'sun' }, { value: 'dark', label: 'Dark', icon: 'moon' }],
});
const failingSeg = segmented({
  label: 'Engine (fails)', name: 'failing', value: 'a', size: 'sm', onChange: async () => { await wait(300); throw new Error('no'); },
  options: [{ value: 'a', label: 'Stays' }, { value: 'b', label: 'Fails (goes back)' }],
});

const nameInput = h('input', { type: 'text', name: 'agent', value: 'Kriya', autocomplete: 'off' });
const nameField = field({ label: 'Assistant name', hint: 'Shown in the title bar and spoken in replies.', control: nameInput });
nameInput.addEventListener('input', () => nameField.setError(nameInput.value.trim() ? null : 'Give the assistant a name.'));
const urlField = field({ label: 'Service address', hint: 'http://host:port', error: 'Nothing listens at this address.', control: h('input', { type: 'url', class: 'k-mono', value: 'http://localhost:815' }) });
const langField = field({ label: 'Reply language', optional: true, control: h('select', {}, ['English', 'ಕನ್ನಡ', 'हिन्दी'].map((l) => h('option', {}, l))) });

function demoRows() {
  const st = status();
  const restart = button({ label: 'Restart', size: 'sm', icon: 'refresh-cw', attrs: { 'data-act': 'restart' } });
  restart.addEventListener('click', async () => {
    restart.setAttribute('aria-busy', 'true');
    st.set('Restarting…', 'busy');
    await wait(700);
    restart.removeAttribute('aria-busy');
    st.set('Restarted', 'ok', { ms: 2500 });
  });
  return rows(
    formRow({ label: 'Hands-free', hint: 'Keep listening after each reply.', control: toggle({ checked: true, name: 'handsfree' }) }),
    formRow({ label: 'Voice', hint: 'Where speech is recognised and spoken.', control: segmented({ label: 'Voice', size: 'sm', value: 'browser', options: [{ value: 'browser', label: 'Browser' }, { value: 'server', label: 'Server' }, { value: 'off', label: 'Off' }] }) }),
    formRow({ label: 'Reply language', control: h('select', { class: 'k-input' }, ['English', 'ಕನ್ನಡ', 'हिन्दी'].map((l) => h('option', {}, l))) }),
    formRow({ label: 'Restart the assistant', hint: 'The conversation is kept.', control: restart, status: st }),
  );
}

const saveStatus = status();
const saveBtn = button({ label: 'Save', variant: 'primary', attrs: { 'data-act': 'save' } });
saveBtn.addEventListener('click', async () => {
  saveBtn.setAttribute('aria-busy', 'true');
  saveStatus.set('Saving…', 'busy');
  await wait(600);
  saveBtn.removeAttribute('aria-busy');
  saveStatus.set('Saved', 'ok', { ms: 2500 });
});

// loading(): Start shows the skeleton; Finish / Fail settle the promise.
const loadSlot = h('div', { 'data-slot': 'loading' }, h('p', { class: 'muted' }, 'Press Start.'));
let settle = null;
const startLoad = () => {
  const p = new Promise((resolve, reject) => (settle = { resolve, reject }));
  loadSlot.replaceChildren(loading(p, { skeleton: () => skeleton({ lines: 3 }), render: (v) => h('p', { 'data-loaded': '' }, `Loaded: ${v.count} services.`) }));
};

const CMD = 'kriya one start --port 8443';

// ---- live.js: a keyed list (rows patched in place) and a follow-scroll box (sticks to the bottom only when there)

let jobs = [{ id: 'tts', name: 'tts-service', state: 'running', n: 3 }, { id: 'seo', name: 'seo-report', state: 'done', n: 12 }, { id: 'crawl', name: 'site-crawl', state: 'failed', n: 7 }, { id: 'batch', name: 'batch-publish', state: 'running', n: 1 }];
let made = 0;
const jobList = h('ul', { class: 'live-list', 'data-live': 'list' });
const drawJobs = () => keyed(jobList, jobs, {
  key: (j) => j.id,
  create: (j) => (made++, h('li', {}, h('button', { type: 'button', class: 'k-btn k-btn--sm', 'data-job': j.id }, j.name), chip(j.state, j.state === 'running' ? 'info' : j.state === 'done' ? 'ok' : 'down', { dot: true }), h('span', { class: 'k-mono n' }, `${j.n} steps`))),
  // In place: the row stays the same node; sync() brings its chip in line with a freshly drawn one.
  update: (li, j) => { sync(li.children[1], chip(j.state, j.state === 'running' ? 'info' : j.state === 'done' ? 'ok' : 'down', { dot: true })); li.lastChild.textContent = `${j.n} steps`; },
});
drawJobs();
const jobActs = h('div', { class: 'row' },
  button({ label: 'Update', size: 'sm', attrs: { 'data-act': 'live-update' }, onClick: () => { jobs = jobs.map((j) => ({ ...j, n: j.n + 1, state: j.id === 'tts' && j.n >= 4 ? 'done' : j.state })); drawJobs(); log(`Rows made so far: ${made}`); } }),
  button({ label: 'Reverse', size: 'sm', attrs: { 'data-act': 'live-reverse' }, onClick: () => { jobs = jobs.toReversed(); drawJobs(); } }),
  button({ label: 'Add', size: 'sm', attrs: { 'data-act': 'live-add' }, onClick: () => { jobs = [{ id: `job${made}`, name: `job-${made}`, state: 'running', n: 0 }, ...jobs]; drawJobs(); } }),
  button({ label: 'Remove last', size: 'sm', variant: 'danger-quiet', attrs: { 'data-act': 'live-remove' }, onClick: () => { jobs = jobs.slice(0, -1); drawJobs(); } }));

const logBox = h('pre', { class: 'live-log', tabindex: '0', 'data-live': 'log' }, Array.from({ length: 14 }, (_, i) => `[${String(i + 1).padStart(2, '0')}] line of output`).join('\n'));
const logWrap = h('div', { class: 'k-follow' }, logBox);
const logFollow = followScroll(logBox, { pill: true });
let logN = 14;
const addLines = () => logFollow.update(() => logBox.append(`\n${Array.from({ length: 3 }, () => `[${String(++logN).padStart(2, '0')}] line of output`).join('\n')}`));

document.getElementById('kit').replaceChildren(
  $log,
  section('Buttons', 'button({ label, variant, size, icon, onClick }): primary, secondary, danger, danger-quiet, icon; size "sm" for rows. A press sinks 1 px; aria-busy="true" shows a spinner and takes no clicks.',
    h('div', { class: 'row' },
      button({ label: 'Save', variant: 'primary', onClick: () => log('Save') }),
      button({ label: 'Cancel', onClick: () => log('Cancel') }),
      button({ label: 'Delete', variant: 'danger', onClick: () => log('Delete') }),
      button({ label: 'Remove', variant: 'danger-quiet', onClick: () => log('Remove') }),
      button({ label: 'Settings', variant: 'icon', icon: 'settings', onClick: () => log('Settings') }),
      button({ label: 'Disabled', disabled: true })),
    h('div', { class: 'row' }, button({ label: 'Test', size: 'sm' }), button({ label: 'Make default', size: 'sm' }), button({ label: 'Copy', size: 'sm', icon: 'copy' }),
      button({ label: 'Saving…', variant: 'primary', size: 'sm', busy: true }), button({ label: 'Checking…', size: 'sm', icon: 'refresh-cw', busy: true }))),
  section('Chips', 'chip(text, status, { dot }): ok, warn, down, info, off, neutral.',
    h('div', { class: 'row' }, chip('up · 3 ms', 'ok', { dot: true }), chip('slow', 'warn'), chip('down', 'down', { dot: true }), chip('default', 'info'), chip('not used', 'off'), chip('Text-to-speech'))),
  section('Switch', 'toggle({ label, checked, onChange }): a button[role=switch]; a rejected onChange puts it back.', h('div', { class: 'row' }, sw, failing)),
  section('Menu', 'openMenu(anchor, items): ↑ ↓ Home End, a letter jumps, Esc closes and gives the focus back.', h('div', { class: 'row' }, more, h('span', { class: 'muted' }, 'The ⋯ menu'))),
  section('Dialog and confirm', 'await confirm({ title, message, ok, danger }) → true / false. Esc, the backdrop and Cancel say no; a danger confirm starts on Cancel.',
    h('div', { class: 'row' },
      removeBtn,
      button({ label: 'Plain confirm', attrs: { 'data-demo': 'plain' }, onClick: async () => log(`confirm → ${await confirm('Restart the assistant session? The conversation is kept.')}`) }),
      button({ label: 'Three choices', onClick: async () => log(`dialog → ${await dialog({ title: 'Unsaved changes', body: 'Save them before leaving?', actions: [{ label: 'Cancel', value: null }, { label: 'Discard', value: 'discard', variant: 'danger-quiet' }, { label: 'Save', value: 'save', variant: 'primary' }] })}`) }))),
  section('Toast', 'toast(text, { status, ms, action }): announced politely; ms 0 stays until dismissed.',
    h('div', { class: 'row' },
      button({ label: 'Saved', onClick: () => toast('Saved.', { status: 'ok' }) }),
      button({ label: 'Warning', onClick: () => toast('Kriya One must restart to let this address through its firewall.', { status: 'warn', ms: 0 }) }))),
  section('A Services row', 'What Settings → Models & services draws with these (web/one-services.js).',
    h('div', { class: 'svc' },
      h('div', { class: 'svc-main' }, h('div', { class: 'row', style: 'gap:6px' }, h('b', {}, 'Granite Speech'), chip('Speech-to-text'), chip('not used', 'off'), chip('default', 'info')),
        h('span', { class: 'mono' }, 'http://localhost:8150'), h('span', { class: 'muted' }, 'Not used: voice is set to “In this browser”')),
      h('div', { class: 'svc-acts' }, button({ label: 'Test', size: 'sm' }), toggle({ label: 'On', checked: true }), button({ label: 'Remove', variant: 'danger-quiet', size: 'sm' })))),
  section('Tabs', 'tabs({ label, tabs: [{ id, label, icon, badge, panel }], selected, onChange }): ← → (wrap), Home, End move and select; a panel given as a function is built when first shown.', tabsDemo),
  section('Segmented', 'segmented({ label, options, value, onChange, size }): a radiogroup; arrow keys move and select; a rejected onChange puts it back.', h('div', { class: 'row' }, themeSeg, failingSeg)),
  section('Card', 'card({ title, kicker, icon, description, actions, level }, ...body): the titled section of a settings page.',
    h('div', { class: 'cols' },
      card({ title: 'Voice', kicker: kicker('audio', { prompt: '#' }), icon: 'mic', description: 'How Kriya listens and speaks on this device.', actions: button({ label: 'Test', size: 'sm' }) },
        h('p', { class: 'muted' }, 'The body: any nodes. Here, a line of text.')),
      card({ title: 'Without the extras', level: 3 }, h('p', { class: 'muted' }, 'Only a title (an h3 here) and a body.')))),
  section('Field', 'field({ label, hint, error, control, optional }): the label, the control, a hint, an error (role=alert); .setError(text | null).',
    h('div', { class: 'cols' }, nameField, urlField, langField)),
  section('Rows', 'formRow({ label, hint, control, status }) inside rows(...): a settings line; hairlines between; the control moves under the label when the container is narrow (a container query, not the screen).', // native-copy: allow (CSS container query)
    h('div', { class: 'cols cols--wide' },
      h('div', { 'data-rows': 'wide' }, card({ title: 'Assistant', kicker: 'general', attrs: { class: 'k-card--flush' } }, demoRows())),
      h('div', { 'data-rows': 'narrow' }, card({ title: 'The same, 300 px wide', kicker: 'narrow', attrs: { class: 'k-card--flush' } }, demoRows())))),
  section('Status', 'status(text, kind, { busy, icon }): an inline message next to the button that started the action; .set(text, kind, { ms }), .clear(). Empty takes no space.',
    h('div', { class: 'row' }, saveBtn, saveStatus),
    h('div', { class: 'row', style: 'gap:18px' }, status('Saved', 'ok'), status('Restart to apply', 'warn'), status('Not reachable', 'down'), status('3 updates', 'info'), status('Checking…', 'busy'), status('Never checked'))),
  section('Dot', 'statusDot(kind, { pulse, label }): ok, warn, down, info, neutral; pulse is a soft ring (still under reduced motion).',
    h('div', { class: 'row', style: 'gap:18px' },
      h('span', { class: 'row', style: 'gap:7px' }, statusDot('ok', { pulse: true, label: 'Running' }), h('span', { class: 'k-mono' }, 'running')),
      h('span', { class: 'row', style: 'gap:7px' }, statusDot('warn', { pulse: true }), 'slow'),
      h('span', { class: 'row', style: 'gap:7px' }, statusDot('down'), 'down'),
      h('span', { class: 'row', style: 'gap:7px' }, statusDot('info'), 'updating'),
      h('span', { class: 'row', style: 'gap:7px' }, statusDot(), 'off'))),
  section('Empty state', 'emptyState({ icon, title, text, action }): nothing here yet, and what to do about it.',
    card({}, emptyState({ icon: 'server', title: 'No services yet', text: 'Add a speech, image or model service and Kriya starts using it.', action: { label: 'Add a service', variant: 'primary', icon: 'plus', onClick: () => log('Add a service') } }))),
  section('Skeleton and loading', 'skeleton({ lines, width, height, block }), skeletonCard(), and loading(promise, { skeleton, render, error }): aria-busy until the promise settles, then the content in its place.',
    h('div', { class: 'cols' }, skeleton(), skeleton({ block: true, height: 64 }), skeletonCard()),
    h('div', { class: 'row' },
      button({ label: 'Start', size: 'sm', attrs: { 'data-act': 'load-start' }, onClick: startLoad }),
      button({ label: 'Finish', size: 'sm', attrs: { 'data-act': 'load-finish' }, onClick: () => settle?.resolve({ count: 3 }) }),
      button({ label: 'Fail', size: 'sm', variant: 'danger-quiet', attrs: { 'data-act': 'load-fail' }, onClick: () => settle?.reject(new Error('The server didn’t answer.')) })),
    loadSlot),
  section('Copy button', 'copyButton({ text, label, copied, size, variant, icon }): copies, shows a tick and “Copied” for 1.4 s, goes back.',
    h('div', { class: 'row' }, h('code', { class: 'cmd' }, h('span', { class: 'prompt', 'aria-hidden': 'true' }, '$ '), CMD), copyButton({ text: CMD, attrs: { 'data-act': 'copy' } }),
      copyButton({ text: () => CMD, label: 'Copy the command', variant: 'icon' }),
      copyButton({ text: () => Promise.reject(new Error('no')), label: 'Copy (fails)', attrs: { 'data-act': 'copy-fail' } }))),
  section('Disclosure', 'disclosure({ summary, open, name, hint }, ...body): a <details>; the same name makes an accordion (one open at a time).',
    disclosure({ summary: 'Advanced', hint: '3 settings', name: 'demo-acc', attrs: { 'data-d': 'a' } }, h('p', { class: 'muted' }, 'Opens smoothly where the browser can animate to height: auto, instantly elsewhere.'), h('div', { class: 'row' }, toggle({ label: 'Verbose logs' }))),
    disclosure({ summary: 'Diagnostics', name: 'demo-acc', attrs: { 'data-d': 'b' } }, h('p', { class: 'muted' }, 'Opening this one closes the other: they share a name.')),
    disclosure({ summary: 'Plain, open from the start', open: true, attrs: { class: 'k-disclosure--plain', 'data-d': 'c' } }, h('p', { class: 'muted' }, 'k-disclosure--plain: no box.'))),
  section('Keyed list', 'keyed(parent, items, { key, create, update }) from live.js: one node per key, updated in place, moved only when its place changed; the focus and the scroll stay. sync(el, fresh) brings a node in line with a freshly drawn one. Focus a row, then press Update or Reverse.',
    jobList, jobActs),
  section('Follow scroll', 'followScroll(box, { pill }) from live.js: the box follows new output only while you are at the bottom; scrolled up it stays put and a “Jump to latest” pill shows. Wrap the box in .k-follow.',
    logWrap, h('div', { class: 'row' }, button({ label: 'Add 3 lines', size: 'sm', attrs: { 'data-act': 'live-lines' }, onClick: addLines }))),
  section('Kicker and kbd', 'kicker(text, { prompt }), kbd(text), and the classes k-mono and k-grid-bg (a faint dot grid).',
    h('div', { class: 'row', style: 'gap:18px' }, kicker('system'), kicker('status', { prompt: '#' }), kicker('run', { prompt: '$' }),
      h('span', { class: 'row', style: 'gap:4px' }, kbd('Ctrl'), kbd('K')), h('span', { class: 'k-mono' }, 'k-mono: 0O 1lI')),
    h('div', { class: 'k-grid-bg tile' }, kicker('k-grid-bg', { prompt: '#' }))),
);
