// Settings → Appearance → Theme, and the same picker on the setup's first page after the password (0.4.14 UI2):
// like VS Code's first-start theme picker, five tiles, each a small picture of the page in that theme drawn with the
// brand pack's own tokens. Follow my system is the default. The pick applies at once (web/kit/theme.js) and is kept
// for the user (POST /api/one/appearance, by web/themeprefs.js keepTheme: web/one/shell.js arms it).
import { icon } from '../../icons.js';
import { THEMES } from '../../themeprefs.js';
import { h, msg, say } from '../ui.js';

const KEYS = ['--ts-bg', '--ts-surface', '--ts-border-strong', '--ts-text', '--ts-text-muted', '--ts-primary', '--ts-text-on-brand', '--ts-link'];

/** A theme's colours, read from the tokens with <html>'s attributes switched for a moment (style only: no paint). */
function colours(mode) {
  const r = document.documentElement;
  const was = { theme: r.dataset.theme, contrast: r.dataset.contrast };
  const set = (k, v) => (v === undefined ? delete r.dataset[k] : (r.dataset[k] = v));
  set('theme', mode.replace(/^hc-/, ''));
  set('contrast', mode.startsWith('hc-') ? 'more' : undefined);
  const cs = getComputedStyle(r);
  const out = Object.fromEntries(KEYS.map((k) => [k, cs.getPropertyValue(k).trim()]));
  set('theme', was.theme);
  set('contrast', was.contrast);
  return out;
}

/** The small picture of a page: a bar, a card with a heading, a muted line, a link and a button. */
function preview(mode) {
  const pic = (c) => {
    const el = h('span', { class: 'th-pic', 'aria-hidden': 'true' },
      h('span', { class: 'th-card' }, h('span', { class: 'th-h' }), h('span', { class: 'th-l' }), h('span', { class: 'th-a' }), h('span', { class: 'th-b' })));
    for (const [k, v] of Object.entries(c)) el.style.setProperty(k.replace('--ts-', '--p-'), v);
    return el;
  };
  if (mode !== 'system') return pic(colours(mode));
  // Follow my system: half light, half dark.
  return h('span', { class: 'th-split', 'aria-hidden': 'true' }, pic(colours('light')), pic(colours('dark')));
}

/**
 * The picker: a radio group (arrow keys move, Space picks). onPick(theme) after a pick (the setup's Continue).
 * `setup`: the first-run wording.
 */
export function themePicker({ setup = false } = {}) {
  const $m = msg();
  const cur = () => window.TSKit?.mode() ?? 'system';
  const osNow = () => (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const $sys = h('span', { class: 'muted small th-now' });
  const showNow = () => ($sys.textContent = `Now ${osNow()}`);
  showNow();
  const tiles = THEMES.map((t) =>
    h('label', { class: 'th-tile', 'data-theme-option': t.id },
      h('input', {
        type: 'radio', name: 'ui-theme', value: t.id, checked: cur() === t.id,
        onchange: (e) => {
          if (!e.target.checked) return;
          window.TSKit?.setMode(t.id);
          say($m, `${t.label}${t.id === 'system' ? `: now ${osNow()}, and it follows your computer` : ''}. Saved for you.`, 'ok');
        },
      }),
      preview(t.id),
      h('span', { class: 'th-name' }, icon(t.icon), h('b', {}, t.label), t.id === 'system' ? $sys : null),
      h('span', { class: 'muted small' }, t.line)));
  const $grid = h('div', { class: 'th-grid', role: 'radiogroup', 'aria-label': 'Theme' }, tiles);
  // Another tab, or the header's ◐, changed it; the OS switched light / dark (the "Now" of Follow my system).
  // (A redraw replaces the card: the old one's listener goes once it is out of the page.)
  const sync = () => {
    if (!$grid.isConnected) return window.removeEventListener('ts-themechange', sync), media.removeEventListener('change', sync);
    showNow();
    for (const i of $grid.querySelectorAll('input')) i.checked = i.value === cur();
  };
  const media = matchMedia('(prefers-color-scheme: dark)');
  window.addEventListener('ts-themechange', sync);
  media.addEventListener('change', sync);
  return h('div', { class: 'card', 'data-setting': 'theme' },
    h('h2', {}, setup ? 'Choose your look' : 'Theme'),
    h('p', { class: 'muted small' }, setup
      ? 'Pick how Kriya One looks. You can change it any time in Settings → Appearance.'
      : 'Kept for you: every device you sign in on uses it.'),
    $grid,
    h('p', { class: 'muted small' }, 'Every theme keeps text readable (WCAG AA); the high-contrast ones go further (AAA, 7:1).'),
    $m);
}

export const appearanceCard = () => themePicker();
