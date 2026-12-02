/* Kriya theme web kit: theme handling + <ts-appbar> + <ts-footer>.
 *
 * Load it synchronously in <head> (no defer/async) so the saved theme is
 * applied before first paint:
 *
 *   <link rel="stylesheet" href="/brand/tokens.css">
 *   <link rel="stylesheet" href="/brand/kit.css">
 *   <script src="/brand/kit.js"></script>
 *
 * The app bar shows the business logo (/brand/logo/dark: the install's brand, else Kriya); the footer holds your
 * own extras, and the product's "Powered by" line when the server has one (/api/brand poweredBy: a launchpad's
 * panels; Kriya One leaves it out unless KRIYA_ONE_POWERED_BY=1).
 *
 *   <ts-appbar product="Speech Studio" sub="Hands-on workshop" home="/">
 *     <!-- optional: your own status pills / links, shown before the theme toggle -->
 *     <span class="ts-appbar-pill is-ok"><span class="ts-dot"></span>Ready</span>
 *   </ts-appbar>
 *   ...
 *   <ts-footer><span>Anything extra, right-aligned</span></ts-footer>
 *
 * Theme: follows the OS until the viewer picks one; the toggle cycles
 * System -> Light -> Dark and is remembered per site in localStorage["ts-theme"].
 * Pages that draw with canvas can listen for the "ts-themechange" event on
 * window and call TSKit.isDark() / TSKit.token("--ts-text") to repaint.
 */
(function () {
  "use strict";

  const STORE_KEY = "ts-theme";
  const MODES = ["system", "light", "dark"];
  const LABEL = { system: "System", light: "Light", dark: "Dark" };
  const script = document.currentScript;
  const BASE = script && script.src ? script.src.replace(/[^/]*$/, "") : "brand/";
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
  function emit() {
    window.dispatchEvent(new CustomEvent("ts-themechange", { detail: { mode: mode(), dark: isDark() } }));
  }
  function setMode(m) {
    if (m === "light" || m === "dark") root.dataset.theme = m;
    else delete root.dataset.theme;
    write(m === "system" ? null : m);
    for (const b of document.querySelectorAll(".ts-theme-toggle")) syncToggle(b);
    emit();
  }

  // Apply before paint.
  const saved = read();
  if (saved === "light" || saved === "dark") root.dataset.theme = saved;
  media.addEventListener("change", () => { if (mode() === "system") emit(); });

  // ---- Lucide icons (lucide.dev, ISC licence), inlined so pages work offline ----
  const ICONS = {
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>',
    moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
    monitor: '<rect width="20" height="14" x="2" y="3" rx="2"/><path d="M8 21h8"/><path d="M12 17v4"/>',
    "book-open": '<path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/>',
    "layout-grid": '<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>',
    "external-link": '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
    server: '<rect width="20" height="8" x="2" y="2" rx="2"/><rect width="20" height="8" x="2" y="14" rx="2"/><path d="M6 6h.01"/><path d="M6 18h.01"/>',
  };
  function icon(name, cls) {
    return `<svg class="ts-icon${cls ? " " + cls : ""}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${ICONS[name] || ""}</svg>`;
  }
  function esc(v) {
    return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  }

  function syncToggle(btn) {
    const m = mode();
    btn.dataset.mode = m;
    btn.innerHTML = icon(m === "system" ? "monitor" : m === "light" ? "sun" : "moon") +
      `<span class="ts-theme-label">${LABEL[m]}</span>`;
    btn.setAttribute("aria-label", `Theme: ${LABEL[m]}. Switch theme`);
    btn.title = `Theme: ${LABEL[m]} (click to switch)`;
  }
  function makeToggle() {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ts-theme-toggle";
    btn.addEventListener("click", () => {
      setMode(MODES[(MODES.indexOf(mode()) + 1) % MODES.length]);
    });
    syncToggle(btn);
    return btn;
  }

  class TSAppBar extends HTMLElement {
    connectedCallback() {
      if (this.dataset.ready) return;
      const product = this.getAttribute("product") || "";
      const sub = this.getAttribute("sub") || "";
      const home = this.getAttribute("home") || "/";
      const extras = [...this.childNodes];

      const inner = document.createElement("div");
      inner.className = "ts-appbar-inner";
      inner.innerHTML = `
        <a class="ts-appbar-brand" href="${esc(home)}" aria-label="${product ? esc(product) + ", " : ""}home">
          <img class="ts-appbar-mark" src="${BASE}logo/dark" alt="" height="36">
          ${product ? `<span class="ts-appbar-product">
            <span class="ts-appbar-name">${esc(product)}</span>
            ${sub ? `<span class="ts-appbar-sub">${esc(sub)}</span>` : ""}
          </span>` : ""}
        </a>
        <div class="ts-appbar-tools"><div class="ts-appbar-slot"></div></div>`;
      const slot = inner.querySelector(".ts-appbar-slot");
      for (const n of extras) slot.appendChild(n);
      if (!this.hasAttribute("no-theme")) inner.querySelector(".ts-appbar-tools").appendChild(makeToggle());
      this.replaceChildren(inner);
      this.setAttribute("role", "banner");
      this.dataset.ready = "1";
    }
  }

  class TSFooter extends HTMLElement {
    connectedCallback() {
      if (this.dataset.ready) return;
      const extras = [...this.childNodes];
      const root = BASE.replace(/brand\/$/, "");
      this.innerHTML = `<div class="ts-footer-brand" hidden></div><div class="ts-footer-extra"></div>`;
      const extra = this.querySelector(".ts-footer-extra");
      for (const n of extras) extra.appendChild(n);
      // The "Powered by" line only when the server names one (no text of its own here).
      const brandEl = this.querySelector(".ts-footer-brand");
      fetch(`${root}api/brand`, { credentials: "same-origin" })
        .then((r) => (r.ok ? r.json() : null))
        .then((b) => {
          const p = b && b.poweredBy;
          if (!p || !p.org) return;
          const img = (cls, src) => Object.assign(document.createElement("img"), { className: `ts-footer-mark ${cls}`, src, alt: "", width: 19, height: 16 });
          const span = document.createElement("span");
          const strong = document.createElement("b");
          strong.textContent = p.org;
          span.append("Powered by ", strong);
          if (p.light) brandEl.append(img("ts-on-light", p.light));
          if (p.dark) brandEl.append(img("ts-on-dark", p.dark));
          brandEl.append(span);
          brandEl.hidden = false;
        })
        .catch(() => {});
      this.setAttribute("role", "contentinfo");
      this.dataset.ready = "1";
    }
  }

  // Define once the document is parsed, so each element's own children
  // (the extra tools/links) are present when it upgrades.
  function define() {
    if (!customElements.get("ts-appbar")) customElements.define("ts-appbar", TSAppBar);
    if (!customElements.get("ts-footer")) customElements.define("ts-footer", TSFooter);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", define);
  else define();

  window.TSKit = { mode, setMode, isDark, token, icon, base: BASE };
})();
