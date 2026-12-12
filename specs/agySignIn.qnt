// Kriya Native · Antigravity's sign-in as Kriya reports it, and "Use the Antigravity sign-in on this PC" (NAT-WIN5).
// NAT-FV1 Layer 2. Mirrors server/enginelogin.ts:
//   agySignedIn: the answer is the guarded probe's (agy.ts agyProbe: agy run as a session runs it, the file store
//     forced); a guard that can't start is no answer ("can't check"), never agy outside it (NAT-AGY6, C7)
//   agyOutsideSignedIn: the user's own agy (`agy models`, its default store: Windows Credential Manager) only makes the
//     note and the offer (importable); it never decides
//   agyImport: agy's own Credential Manager entry copied into its file store, kept only when the guarded probe then says
//     signed in; otherwise the file is put back as it was. agyTestReply: one guarded test reply, never outside the guard
// Variables: what agy's file store holds (what every guarded agy reads), what Credential Manager holds, the answer.
// TRUST_OUTSIDE = the founder's first idea taken literally (a sample chat with the user's own agy decides "signed in"),
// CHECK_IMPORT / ROLLBACK = today's import. `current` is the code; each other module drops one guard and must break
// the invariant that guard keeps (a vacuity alarm otherwise).
module agySignIn {
  const TRUST_OUTSIDE: bool
  const CHECK_IMPORT: bool
  const ROLLBACK: bool
  pure val TOKENS = Set("good", "bad")       // bad: a sign-in the file store can't use (revoked, another format)

  var guardAvail: bool        // kriya-win-guard / the engine guard can start
  var inFile: str             // agy's file store: "none" | "meta" (agy's metadata only) | "good" | "bad"
  var inStore: str            // Credential Manager (the user's own agy): "none" | "good" | "bad"
  var shown: str              // Settings: "unknown" (can't check) | "yes" | "no"
  var decidedBy: str          // who made the last "yes": "none" | "guarded" | "outside"
  var offered: bool           // "Use the Antigravity sign-in on this PC"
  var unguardedChat: bool     // a model turn ran outside the guard
  var keptUnverified: bool    // an import kept a file the guarded agy did not accept
  var lostFile: bool          // a failed import left the file other than it was

  // The guarded probe (`agy models` as a session runs agy).
  def guardedAnswer(f: str): str = if (not(guardAvail)) "unknown" else if (f == "good") "yes" else "no"

  action init = all {
    nondet g = Set(true, false).oneOf()
    nondet f = Set("none", "meta", "good").oneOf()
    nondet s = Set("none", "good", "bad").oneOf()
    all { guardAvail' = g, inFile' = f, inStore' = s, shown' = "unknown", decidedBy' = "none", offered' = false,
      unguardedChat' = false, keptUnverified' = false, lostFile' = false }
  }

  // Settings asks (a poll): the guarded probe; when it says no, the user's own agy may make the offer.
  // The user's own agy (`agy models`, its default store) is signed in.
  def outsideYes: bool = inStore != "none"
  action ask = all {
    if (TRUST_OUTSIDE and guardedAnswer(inFile) != "yes" and outsideYes)
      // the founder's idea, literally: a sample chat with the user's agy, outside the guard, says "signed in"
      all { shown' = "yes", decidedBy' = "outside", offered' = false, unguardedChat' = true }
    else
      all { shown' = guardedAnswer(inFile), decidedBy' = if (guardedAnswer(inFile) == "yes") "guarded" else decidedBy,
        offered' = (guardedAnswer(inFile) == "no" and outsideYes), unguardedChat' = unguardedChat },
    guardAvail' = guardAvail, inFile' = inFile, inStore' = inStore, keptUnverified' = keptUnverified, lostFile' = lostFile,
  }

  // The user clicks "Use the Antigravity sign-in on this PC": copy, then the guarded probe decides; keep or put back.
  // The import: Credential Manager's entry copied in; the guarded probe's answer on it; what agy's file store keeps.
  def importAnswer: str = guardedAnswer(inStore)
  def importKeep: bool = if (CHECK_IMPORT) importAnswer == "yes" else true
  def importAfter: str = if (importKeep) inStore else if (ROLLBACK) inFile else inStore
  action importStore = all {
    offered, shown == "no",
    inFile' = importAfter,
    shown' = if (importKeep) "yes" else guardedAnswer(importAfter),
    decidedBy' = if (importKeep and CHECK_IMPORT) "guarded" else if (importKeep) "outside" else decidedBy,
    keptUnverified' = (keptUnverified or (importKeep and importAnswer != "yes")),
    lostFile' = (lostFile or (not(importKeep) and importAfter != inFile)),
    offered' = false,
    guardAvail' = guardAvail, inStore' = inStore, unguardedChat' = unguardedChat,
  }

  // Check with a test reply (and after an import): through the guarded probe only; a refused guard is no check.
  action testReply = all {
    shown == "yes",
    shown' = guardedAnswer(inFile), decidedBy' = if (guardedAnswer(inFile) == "yes") "guarded" else decidedBy,
    unguardedChat' = unguardedChat,
    guardAvail' = guardAvail, inFile' = inFile, inStore' = inStore, offered' = offered, keptUnverified' = keptUnverified, lostFile' = lostFile,
  }

  // The world: the user signs in or out in a terminal, signs in with Google from Kriya (`agy login --no-browser`),
  // signs out in Kriya, a token goes bad, Kriya restarts with or without a usable guard.
  action world = all {
    nondet what = Set("terminalIn", "terminalOut", "kriyaIn", "kriyaOut", "revoked", "restart").oneOf()
    nondet t = TOKENS.oneOf()
    nondet g = Set(true, false).oneOf()
    all {
      inStore' = if (what == "terminalIn") t else if (what == "terminalOut") "none" else inStore,
      inFile' = if (what == "kriyaIn") "good" else if (what == "kriyaOut") "none" else if (what == "revoked" and inFile == "good") "bad" else inFile,
      guardAvail' = if (what == "restart") g else guardAvail,
      // A sign-in or sign-out from Kriya is asked again at once (the guarded probe); the rest at the next poll.
      shown' = if (what == "kriyaIn" or what == "kriyaOut") (if (not(guardAvail)) "unknown" else if (what == "kriyaIn") "yes" else "no") else shown,
      decidedBy' = if (what == "kriyaIn" and guardAvail) "guarded" else decidedBy,
      offered' = if (what == "kriyaIn" or what == "terminalOut" or what == "restart") false else offered,
      unguardedChat' = unguardedChat, keptUnverified' = keptUnverified, lostFile' = lostFile,
    }
  }

  action step = any { ask, importStore, testReply, world }

  // NAT-AGY6: "signed in" only ever comes from agy run inside the guard.
  val SignInFromGuard = shown == "yes" implies decidedBy == "guarded"
  // No model turn of Kriya's runs outside the guard (the test reply included).
  val NoUnguardedChat = not(unguardedChat)
  // An import is kept only when the guarded agy accepted it.
  val NoUnverifiedImport = not(keptUnverified)
  // A failed import leaves agy's file store exactly as it was.
  val ImportRollsBack = not(lostFile)
  val Safety = SignInFromGuard and NoUnguardedChat and NoUnverifiedImport and ImportRollsBack
}
module current { import agySignIn(TRUST_OUTSIDE = false, CHECK_IMPORT = true, ROLLBACK = true).* }
module trustOutside { import agySignIn(TRUST_OUTSIDE = true, CHECK_IMPORT = true, ROLLBACK = true).* }
module keepUnchecked { import agySignIn(TRUST_OUTSIDE = false, CHECK_IMPORT = false, ROLLBACK = true).* }
module noRollback { import agySignIn(TRUST_OUTSIDE = false, CHECK_IMPORT = true, ROLLBACK = false).* }
