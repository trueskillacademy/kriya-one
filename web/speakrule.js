// Which new chat messages a panel tab reads aloud by itself (docs/voice-session.md, "Background updates").
// Pure, so test/speakrule.test.ts can check it.

/**
 * m: a chat message. ctx: { origin (this tab's x-upa-origin), speakOn, voiceTurn (this tab is in a voice conversation),
 * hidden (the tab is in the background), lastSent (ms: when this tab last sent something), now (ms), windowMs }.
 */
export function autoRead(m, ctx) {
  const meta = m.meta ?? {};
  // A background update (the server's window had passed): never read by itself; the updates pill plays it.
  if (meta.background) return false;
  // Held (item 78): none of the devices it was for had this agent in focus. Spoken when a device switches here
  // (web/voicefocus.js takes it from the server), never by itself.
  if (meta.held) return false;
  if (!ctx.speakOn || ctx.hidden) return false;
  // A result the user asked for by voice and waited for: read where the server sends it (the tab they asked in, or the
  // one that took over when that tab was reloaded or closed), in a voice conversation or not.
  if (meta.awaited === 'spoken' && meta.origin) return meta.origin.includes(`panel:${ctx.origin}`);
  if (!ctx.voiceTurn) return false;
  // Said in a turn someone asked for (this tab, another tab, the phone): only the one that asked reads it.
  if (meta.origin) return meta.origin.includes(`panel:${ctx.origin}`);
  // Unclassified (a canvas page, an older server): only within the window of what this tab last sent.
  return ctx.now - ctx.lastSent <= ctx.windowMs;
}

/** What Play says for a list of updates, oldest first. */
export const updatesText = (updates) => updates.map((u) => u.text.trim()).filter(Boolean).map((t) => (/[.!?…]$/.test(t) ? t : `${t}.`)).join(' ');
