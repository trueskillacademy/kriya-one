// Scroll while watching (item 104): what passes from this view to the remote page. With Take control everything does
// (clicks, keys, the mouse wheel, drags, paste). Without it, ONLY the clicker's configured scroll passes, and only when
// the panel's setting allows it (Settings → Clicker → "Scroll the live browser without Take control", on by default;
// the panel sends it as `watch` with each {upa:'browser-scroll'}). The assistant keeps every other control.
// Pure, so tools/web-browser/test/watchscroll-test.mjs checks it.

/** May an input of this kind reach the remote page? kind: 'scroll' (the clicker's scroll) | anything else (mouse,
 *  key, wheel, text, …). v = { ctl: the user has control, watch: the panel's setting for this scroll }. */
export function passes(kind, v) {
  if (v?.ctl) return true;
  return kind === 'scroll' && v?.watch === true;
}

/** How the clicker's scroll goes: 'control' (the user has control, as b26), 'watch' (only watching, the setting on),
 *  null (refused: take control). */
export function scrollMode(v) {
  if (v?.ctl) return 'control';
  return v?.watch === true ? 'watch' : null;
}
