// Kriya's plain address opens in the OS view (server/http.ts puts this into the page's head then, and leaves it out once
// Classic was chosen, server/osdesk.ts). It runs before anything of the page is drawn, so Classic never shows first.
//   - An address that names a place in Classic (#…, ?…) stays there.
//   - So does a page that got no key to Kriya (server/panelauth.ts: plain http under another name than localhost, or framed):
//     the OS view can do nothing without it, Classic can be read.
//   - In the desktop app the OS view is laid over this page (desktop/universewin.mjs), which goes on to load under it: a
//     switch to Classic is then at once. In a browser the OS view is the page.
(function () {
  "use strict";
  if (location.pathname !== "/" || location.hash || location.search || window.top !== window || !document.querySelector('meta[name="upa-panel"]')) return;
  var desk = window.kriyaDesktop && window.kriyaDesktop.universe;
  if (desk) return void desk.open();
  // The browser loaded this tab again by itself (or it was F5): the OS view then takes nothing from another window
  // (web/universe/universe.js, `takes`).
  var nav = performance.getEntriesByType("navigation")[0];
  if (document.wasDiscarded || (nav && (nav.type === "reload" || nav.type === "back_forward"))) {
    try {
      var was = JSON.parse(sessionStorage.getItem("kriya-universe")) || {};
      was.byItself = true;
      sessionStorage.setItem("kriya-universe", JSON.stringify(was));
    } catch (e) {}
  }
  location.replace("/universe");
  // Until that has come, nothing of Classic runs or shows (it would open its connections, and listen): what is left of this
  // page is read as text.
  document.write('<plaintext style="display:none">');
})();
