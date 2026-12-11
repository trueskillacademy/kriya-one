/* Theme handling for any upa page, whatever the brand: System / Light / Dark / High-contrast light / High-contrast dark.
 *
 * Load it synchronously in <head> (no defer/async) so the saved theme is applied before first paint:
 *
 *   <script src="/ui/kit/theme.js"></script>
 *
 * The default is System: the page follows the OS (prefers-color-scheme), live, until the viewer picks a theme. A pick
 * is remembered per site in localStorage["ts-theme"] and, in Kriya One, for the user on the server (one.json
 * appearance.theme): the server puts it in the page as <meta name="ts-theme-saved" content="…"> (empty: never picked),
 * which wins over this browser's copy, so the choice follows the user to every device and survives an upgrade.
 *
 * On <html>: data-theme="light|dark" (unset = System) and data-contrast="more" for the high-contrast themes. Every
 * brand pack's tokens.css understands both. <meta name="color-scheme"> follows ("light dark" = System), so form
 * controls and scrollbars match. Pages that draw with canvas can listen for "ts-themechange" on window (detail: mode,
 * dark, user: true when the viewer picked it here) and call TSKit.isDark() / TSKit.token("--ts-text") to repaint.
 *
 * <meta name="theme-color" data-scheme="light|dark" media="(prefers-color-scheme: …)"> tags follow the chosen mode.
 */
(function () {
  "use strict";

  const STORE_KEY = "ts-theme";
  const MODES = ["system", "light", "dark", "hc-light", "hc-dark"];
  const root = document.documentElement;
  const media = window.matchMedia("(prefers-color-scheme: dark)");

  const valid = (m) => MODES.includes(m);
  function read() {
    try { return localStorage.getItem(STORE_KEY); } catch { return null; }
  }
  function write(v) {
    try { v && v !== "system" ? localStorage.setItem(STORE_KEY, v) : localStorage.removeItem(STORE_KEY); } catch {}
  }
  /** The user's choice the server keeps (Kriya One): a mode, "" = never picked, null = this page has no such store. */
  function serverSaved() {
    const m = document.querySelector('meta[name="ts-theme-saved"]');
    if (!m) return null;
    return valid(m.content) ? m.content : "";
  }

  /** The mode in effect: system | light | dark | hc-light | hc-dark. */
  function mode() {
    const t = root.dataset.theme;
    if (t !== "light" && t !== "dark") return "system";
    return root.dataset.contrast === "more" ? `hc-${t}` : t;
  }
  /** Just light or dark, or system: for what knows no high contrast (VS Code's theme, a canvas). */
  function scheme() {
    const m = mode();
    return m === "system" ? "system" : m.endsWith("dark") ? "dark" : "light";
  }
  function isDark() {
    const s = scheme();
    return s === "dark" || (s === "system" && media.matches);
  }
  function token(name) {
    return getComputedStyle(root).getPropertyValue(name).trim();
  }
  function syncMeta() {
    const s = scheme();
    for (const tag of document.querySelectorAll('meta[name="theme-color"][data-scheme]')) {
      const d = tag.dataset.scheme;
      tag.media = s === "system" ? `(prefers-color-scheme: ${d})` : s === d ? "all" : "not all";
    }
    // Form controls, scrollbars and the page's canvas follow the chosen mode too (<meta name="color-scheme">).
    const cs = document.querySelector('meta[name="color-scheme"]');
    if (cs) cs.content = s === "system" ? "light dark" : s;
  }
  function apply(m) {
    if (!valid(m)) m = "system";
    const base = m === "system" ? null : m.replace(/^hc-/, "");
    if (base) root.dataset.theme = base;
    else delete root.dataset.theme;
    if (m.startsWith("hc-")) root.dataset.contrast = "more";
    else delete root.dataset.contrast;
    syncMeta();
  }
  function emit(user) {
    window.dispatchEvent(new CustomEvent("ts-themechange", { detail: { mode: mode(), dark: isDark(), user: !!user } }));
  }
  /**
   * The viewer picks a mode (system clears the choice). The page's own code saves it for the user (user: true).
   * <meta name="ts-theme-saved"> is the server's copy: it is not touched here, only once the server kept the pick
   * (web/themeprefs.js keepTheme, after its save answered). NAT-FV1 F2, specs/authTheme.qnt SavedMirrorTruthful.
   */
  function setMode(m) {
    if (!valid(m)) m = "system";
    apply(m);
    write(m);
    emit(true);
  }
  /** What this browser had picked before the server kept the choice (0.4.13 and earlier), when the server has none. */
  function unsaved() {
    const local = read();
    return serverSaved() === "" && valid(local) && local !== "system" ? local : null;
  }

  // Apply before paint: the user's saved choice, else this browser's, else System.
  const fromServer = serverSaved();
  const local = read();
  apply(fromServer ? fromServer : valid(local) ? local : "system");
  if (fromServer) write(fromServer); // this browser's copy follows the user's (the sign-in page reads it)
  // System: the OS switching light / dark repaints at once (the CSS follows prefers-color-scheme); canvas pages hear it.
  media.addEventListener("change", () => { if (mode() === "system") { syncMeta(); emit(false); } });
  // Another tab of this site picked a theme.
  window.addEventListener("storage", (e) => {
    if (e.key !== STORE_KEY) return;
    apply(valid(e.newValue) ? e.newValue : "system");
    emit(false);
  });

  window.TSKit = Object.assign(window.TSKit || {}, { MODES, mode, scheme, setMode, isDark, token, unsaved });
})();
