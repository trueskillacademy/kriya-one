// Kriya One as an installed app (server/brand.ts webManifest): registers the service worker (web/sw.js, served at
// /sw.js), which Chrome, Edge and Safari use for the app window. It caches nothing: every request still goes to the
// server, and only a page load that can't reach it shows a short "not reachable" page; the Help is kept for offline
// reading (web/help/help.js keepOffline).
if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
}
