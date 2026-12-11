// The themes as people see them (0.4.14 UI2), and keeping the user's pick (web/kit/theme.js applies it).
//   THEMES                      id, label, icon, a line of what it is: Follow my system (the default), Light, Dark,
//                               High-contrast light, High-contrast dark
//   themeLabel(mode)            "System" | "Light" | … for a menu line
//   keepTheme(save)             a pick made on this page is saved for the user (save(theme): the page's own call to
//                               POST /api/one/appearance); a pick this browser made before 0.4.14 is saved once
//   replayTheme()               once signed in: save a pick made while the save was skipped (NAT-FV1 F12)
//   nextTheme(mode)             the panel's quick switch: system → light → dark → high-contrast light → … → system
export const THEMES = [
  { id: 'system', label: 'Follow my system', short: 'System', icon: 'monitor', line: 'Light or dark as your computer or phone is set, and it changes when that does.' },
  { id: 'light', label: 'Light', short: 'Light', icon: 'sun', line: 'Dark text on light pages, always.' },
  { id: 'dark', label: 'Dark', short: 'Dark', icon: 'moon', line: 'Light text on dark pages, always.' },
  { id: 'hc-light', label: 'High-contrast light', short: 'High-contrast light', icon: 'contrast', line: 'Black on white with stronger borders: the most readable in daylight.' },
  { id: 'hc-dark', label: 'High-contrast dark', short: 'High-contrast dark', icon: 'contrast', line: 'White on black with stronger borders.' },
];

export const themeOf = (mode) => THEMES.find((t) => t.id === mode) ?? THEMES[0];
export const themeLabel = (mode) => themeOf(mode).short;
export const nextTheme = (mode) => THEMES[(THEMES.findIndex((t) => t.id === mode) + 1) % THEMES.length].id;

/** Does this page keep the pick for the user (Kriya One renders <meta name="ts-theme-saved">)? */
export const keepsTheme = () => !!document.querySelector('meta[name="ts-theme-saved"]');

/**
 * <meta name="ts-theme-saved"> mirrors what the server keeps, so it changes only after the server kept the pick: when
 * save() answered something (the call's 2xx body). A save that was skipped (no sign-in yet: it answers undefined) or
 * failed leaves it as it was (NAT-FV1 F2, specs/authTheme.qnt SavedMirrorTruthful).
 */
const mirror = (mode) => (r) => {
  if (r !== undefined && r !== null) document.querySelector('meta[name="ts-theme-saved"]')?.setAttribute('content', mode);
};

let kept = false;
let saveFn = null;
/** NAT-FV1 F12: the last pick whose save was skipped (no sign-in yet: it answered undefined), to replay once signed in. */
let unsent = null;
/** Save `mode`; the meta mirrors it only when the save answered (F2), else the pick waits for replayTheme(). */
function keep(mode) {
  unsent = mode;
  return Promise.resolve(saveFn(mode))
    .then((r) => {
      if (r !== undefined && r !== null && unsent === mode) unsent = null;
      mirror(mode)(r);
    })
    .catch(() => {});
}
export function keepTheme(save) {
  if (kept || !keepsTheme() || !window.TSKit) return;
  kept = true;
  saveFn = save;
  window.addEventListener('ts-themechange', (e) => {
    if (e.detail?.user) keep(e.detail.mode);
  });
  // Upgraded from 0.4.13: this browser's Light or Dark becomes the user's choice (the server had none).
  const old = window.TSKit.unsaved?.();
  if (old) keep(old);
}
/**
 * NAT-FV1 F12: a theme picked on /setup before the password was set (its save skipped: no sign-in yet) is saved once
 * the page is signed in. Call it only after the signed-in state is there (web/one/state.js load()); the page's save
 * callback decides again (`S ? … : …`), and the meta still changes only after that save answered.
 */
export function replayTheme() {
  if (!saveFn || unsent === null) return Promise.resolve();
  return keep(unsent);
}
