// Kriya One · Auth + Setup + Theme + localStorage + Cookie (first run). NAT-FV1 Layer 2.
// Mirrors (ws/nat-fv1-formal-verify):
//   server/one.ts route(): pending gate (!s.password → 409 code 'pending' for every signed-in /api/one/* route, F3)
//     · GET /login → 303 /setup while pending · POST /api/one/setup/password claim (F7: claimed before the await)
//   web/kit/theme.js setMode() (F2: no longer writes <meta ts-theme-saved>) · unsaved()
//   web/themeprefs.js keepTheme() (F2: the meta follows only a save that answered 2xx)
//   web/one/shell.js:19 save() = S ? api(...) : Promise.resolve() · web/one/state.js load(): S = null while pending
//   web/one/core.js api(): 409 'pending' → throw, never navigate (F3); 401 → location.href = '/login'
// VERSION: 0 = before e09fbce (the dark-mode livelock) · 1 = ws/native-only-ga 285c5ff (e09fbce: save only when S)
//          2 = NAT-FV1 (F2 + F3 + F7). Every invariant must hold for VERSION = 2 (module `fixed`).
module authTheme {
  const VERSION: int
  var password: bool       // server: s.password set?
  var cookie: bool         // browser: signed-in cookie (ctx.authed)
  var serverTheme: str     // one.json appearance.theme ("" = never picked)
  var localTheme: str      // localStorage["ts-theme"] ("" = absent)
  var meta: str            // <meta name="ts-theme-saved"> in the loaded page
  var page: str            // "setup" | "login" | "nav:/login"
  var stateLoaded: bool    // S != null (signed-in /api/one/state read)
  var inflight: str        // POST /api/one/appearance in flight ("" = none)
  var gated: bool          // some other pending-page call to a signed-in /api/one/* route in flight (F3)
  var callsOnLoad: bool    // a module of the page calls a signed-in route on every load (any future call site)
  var autoNavs: int        // navigations since the last user action
  var saw401: bool         // the pending server ever answered 401 (I2)
  var claimers: int        // first-run password posts between their check and setPassword (F7)
  var claimLock: bool      // server/one.ts claimingPassword
  var passwordSets: int    // how many first-run posts set the password

  action init = all {
    nondet onLoad = Set(true, false).oneOf()
    all { password' = false, cookie' = false, serverTheme' = "", localTheme' = "", meta' = "", page' = "setup",
      stateLoaded' = false, inflight' = "", gated' = onLoad, callsOnLoad' = onLoad, autoNavs' = 0, saw401' = false,
      claimers' = 0, claimLock' = false, passwordSets' = 0 }
  }

  def save(t: str): str = if (VERSION >= 1 and not(stateLoaded)) "" else t          // shell.js:19
  // A page load of /setup: the server renders meta (brand.ts), theme.js + keepTheme run, the page's modules load.
  action loadSetup = all {
    page' = "setup", meta' = serverTheme, stateLoaded' = (password and cookie),
    inflight' = if (serverTheme == "" and localTheme != "")                          // theme.js unsaved()
                  (if (VERSION >= 1 and not(password and cookie)) "" else localTheme) else "",
    gated' = callsOnLoad,                                                             // the load-time call is made
  }
  action keepServer = all { password' = password, cookie' = cookie, serverTheme' = serverTheme,
    claimers' = claimers, claimLock' = claimLock, passwordSets' = passwordSets }

  // ---- user actions (they reset the automatic-navigation counter)
  action clickThemeDark = all { page == "setup", inflight == "", localTheme' = "dark",
    meta' = if (VERSION >= 2) meta else "dark",                                      // F2: theme.js setMode
    inflight' = save("dark"), autoNavs' = 0, page' = page, stateLoaded' = stateLoaded, gated' = gated,
    callsOnLoad' = callsOnLoad, saw401' = saw401, keepServer }
  action claimBegin = all { page == "setup", not(password), claimers < 2,
    VERSION < 2 or not(claimLock),                                                    // F7: the claim before the await
    claimers' = claimers + 1, claimLock' = true, autoNavs' = 0,
    password' = password, cookie' = cookie, serverTheme' = serverTheme, passwordSets' = passwordSets,
    localTheme' = localTheme, meta' = meta, page' = page, stateLoaded' = stateLoaded, inflight' = inflight,
    gated' = gated, callsOnLoad' = callsOnLoad, saw401' = saw401 }
  action claimEnd = all { claimers > 0, claimers' = claimers - 1, claimLock' = false,
    if (VERSION >= 2 and password) all {                                              // F7: checked again after the await
      password' = password, cookie' = cookie, passwordSets' = passwordSets, stateLoaded' = stateLoaded }
    else all { password' = true, cookie' = true, passwordSets' = passwordSets + 1, stateLoaded' = true },
    serverTheme' = serverTheme, localTheme' = localTheme, meta' = meta, page' = page, inflight' = inflight,
    gated' = gated, callsOnLoad' = callsOnLoad, saw401' = saw401, autoNavs' = autoNavs }
  action restartApp = all { autoNavs' = 0, localTheme' = localTheme, callsOnLoad' = callsOnLoad, saw401' = saw401,
    keepServer, loadSetup }

  // ---- system steps
  action serverAnswers = all { inflight != "",
    if (cookie and password) all {
      serverTheme' = inflight, page' = page, autoNavs' = autoNavs, saw401' = saw401,
      meta' = if (VERSION >= 2) inflight else meta }                                  // F2: meta only after a 2xx
    else if (VERSION >= 2) all { serverTheme' = serverTheme, page' = page, autoNavs' = autoNavs, saw401' = saw401,
      meta' = meta }                                                                  // F3: 409 pending, no navigation
    else all { page' = "nav:/login", autoNavs' = autoNavs + 1, serverTheme' = serverTheme, saw401' = true,
      meta' = meta },                                                                 // core.js 401 → /login
    inflight' = "", password' = password, cookie' = cookie, localTheme' = localTheme, stateLoaded' = stateLoaded,
    gated' = gated, callsOnLoad' = callsOnLoad, claimers' = claimers, claimLock' = claimLock,
    passwordSets' = passwordSets }
  action gatedAnswers = all { gated, gated' = false,
    if (cookie and password) all { page' = page, autoNavs' = autoNavs, saw401' = saw401 }
    else if (VERSION >= 2) all { page' = page, autoNavs' = autoNavs, saw401' = saw401 } // 409 pending: stays
    else all { page' = "nav:/login", autoNavs' = autoNavs + 1, saw401' = true },
    inflight' = inflight, meta' = meta, stateLoaded' = stateLoaded, localTheme' = localTheme,
    callsOnLoad' = callsOnLoad, keepServer }
  action followRedirect = all { page == "nav:/login",
    if (not(password)) all { autoNavs' = autoNavs + 1, loadSetup }                    // GET /login → 303 /setup
    else all { page' = "login", meta' = meta, stateLoaded' = false, inflight' = "", gated' = false,
      autoNavs' = autoNavs },
    localTheme' = localTheme, callsOnLoad' = callsOnLoad, saw401' = saw401, keepServer }

  action step = any { clickThemeDark, claimBegin, claimEnd, restartApp, serverAnswers, gatedAnswers, followRedirect }

  // ---- properties (the same names are asserted by test/formal-mbt.test.ts and the Playwright explorer)
  val NoUnauthedWriteWhilePending = not(inflight != "" and not(password))
  val NoRedirectLoop = autoNavs <= 2       // livelock as a safety bound: ≤2 hops without a user action
  val No401WhilePending = not(saw401)      // I2: the pending server never answers 401
  val SavedMirrorTruthful =                // the page's "saved" meta never claims what the server lacks
    (page == "setup" and inflight == "") implies meta == serverTheme
  val OnlyOnePasswordSet = passwordSets <= 1
  val Safety = NoUnauthedWriteWhilePending and NoRedirectLoop and No401WhilePending and SavedMirrorTruthful
    and OnlyOnePasswordSet
}
module buggy { import authTheme(VERSION = 0).* }
module shipped { import authTheme(VERSION = 1).* }
module fixed { import authTheme(VERSION = 2).* }
