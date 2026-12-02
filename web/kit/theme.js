/* Theme handling for any upa page, whatever the brand: System / Light / Dark.
 *
 * Load it synchronously in <head> (no defer/async) so the saved theme is applied before first paint:
 *
 *   <script src="/ui/kit/theme.js"></script>
 *
 * The theme follows the OS until the viewer picks one; setMode() cycles through System -> Light -> Dark and is
 * remembered per site in localStorage["ts-theme"]. It sets data-theme="light|dark" on <html> (unset = System),
 * which every brand pack's tokens.css understands. Pages that draw with canvas can listen for the "ts-themechange"
 * event on window and call TSKit.isDark() / TSKit.token("--ts-text") to repaint.
 *
 * <meta name="theme-color" data-scheme="light|dark" media="(prefers-color-scheme: …)"> tags follow the chosen mode.
 */
(function () {
  "use strict";

  const STORE_KEY = "ts-theme";
  const root = document.documentElement;
  const media = window.matchMedia("(prefers-color-scheme: dark)");

  function read() {
    try { return localStorage.getItem(STORE_KEY); } catch { return null; }
  }
  function write(v) {
    try { v ? localStorage.setItem(STORE_KEY, v) : localStorage.removeItem(STORE_KEY); } catch {}
  }

  function mode() {
    const t = root.dataset.theme;
    return t === "light" || t === "dark" ? t : "system";
  }
  function isDark() {
    const m = mode();
    return m === "dark" || (m === "system" && media.matches);
  }
  function token(name) {
    return getComputedStyle(root).getPropertyValue(name).trim();
  }
  function syncMeta() {
    const m = mode();
    for (const tag of document.querySelectorAll('meta[name="theme-color"][data-scheme]')) {
      const s = tag.dataset.scheme;
      tag.media = m === "system" ? `(prefers-color-scheme: ${s})` : m === s ? "all" : "not all";
    }
    // Form controls, scrollbars and the page's canvas follow the chosen mode too (<meta name="color-scheme">, when the page has one).
    const cs = document.querySelector('meta[name="color-scheme"]');
    if (cs) cs.content = m === "system" ? "light dark" : m;
  }
  function emit() {
    window.dispatchEvent(new CustomEvent("ts-themechange", { detail: { mode: mode(), dark: isDark() } }));
  }
  function setMode(m) {
    if (m === "light" || m === "dark") root.dataset.theme = m;
    else delete root.dataset.theme;
    write(m === "system" ? null : m);
    syncMeta();
    emit();
  }

  // Apply before paint.
  const saved = read();
  if (saved === "light" || saved === "dark") root.dataset.theme = saved;
  syncMeta();
  media.addEventListener("change", () => { if (mode() === "system") emit(); });

  window.TSKit = Object.assign(window.TSKit || {}, { mode, setMode, isDark, token });
})();
