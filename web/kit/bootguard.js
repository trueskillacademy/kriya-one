/* A page whose own scripts fail to load is reloaded, a few times at most.
 *
 * It runs from the page itself, in <head> before the page's module script: the server puts it there (server/brand.ts
 * the bootguard placeholder, allowed by its hash in the panel CSP; the launchpad's server/brandstore.ts). A guard loaded as a
 * file of its own fails with the requests it is there for. (So no closing script tag anywhere in this file.)
 *
 * Why: when the browser sees the machine's network change while a page loads (Wi-Fi switches, a VPN such as
 * Tailscale comes up, a Docker network is created or removed), Chromium aborts the requests in flight with
 * net::ERR_NETWORK_CHANGED. A module whose import fails takes the whole module graph with it: the page has loaded,
 * but nothing of the app ever runs, and it stays blank or on "booting" until the user reloads. The same happens when
 * the server restarts mid-load. Here a failed same-origin <script> (the error event of a module script also covers a
 * failed import inside it) reloads the page after a short wait: 3 tries, 0.4 s, 1.2 s and 3.6 s apart, counted per
 * address in sessionStorage and forgotten once a load got all its scripts.
 */
(function () {
  "use strict";
  var KEY = "kriya-bootguard:" + location.pathname;
  var TRIES = 3;
  var failed = false;
  function count() {
    try { return Number(sessionStorage.getItem(KEY)) || 0; } catch (e) { return TRIES; }
  }
  function showStuck() {
    var app = document.getElementById("app");
    if (!app || app.querySelector("[data-bootguard-failed]")) return;
    var txt = (app.textContent || "").trim();
    if (txt && txt !== "Loading…" && txt !== "Loading...") return;
    var card = document.createElement("section");
    card.className = "card";
    card.setAttribute("data-bootguard-failed", "");
    card.setAttribute("role", "alert");
    var h2 = document.createElement("h2");
    h2.textContent = "Kriya didn\u2019t finish loading";
    var p = document.createElement("p");
    p.className = "muted small";
    p.textContent = "Kriya may still be restarting. Wait a moment, then reload this page.";
    var row = document.createElement("div");
    row.className = "row";
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "primary";
    btn.textContent = "Reload page";
    btn.onclick = function () {
      try { sessionStorage.removeItem(KEY); } catch (e) {}
      location.reload();
    };
    row.appendChild(btn);
    card.appendChild(h2);
    card.appendChild(p);
    card.appendChild(row);
    app.textContent = "";
    app.appendChild(card);
  }
  addEventListener("error", function (e) {
    var el = e.target;
    if (failed || !el || el.tagName !== "SCRIPT" || !el.src) return;
    try { if (new URL(el.src, location.href).origin !== location.origin) return; } catch (err) { return; }
    failed = true;
    var n = count();
    if (n >= TRIES) {
      if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", showStuck, { once: true });
      else showStuck();
      return;
    }
    try { sessionStorage.setItem(KEY, String(n + 1)); } catch (err) { return; }
    setTimeout(function () { location.reload(); }, 400 * Math.pow(3, n));
  }, true);
  addEventListener("load", function () {
    if (!failed) try { sessionStorage.removeItem(KEY); } catch (e) { /* private mode */ }
  });
})();
