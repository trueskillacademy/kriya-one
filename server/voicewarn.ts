// The title bar's voice warning chip (Kriya One 0.4.5 N4b; web/voicechip.js): only with voice on "Voice servers" and
// the DEFAULT speech-to-text and/or text-to-speech service down (its last health check failed: oneservices.ts checks
// every enabled service every few minutes). A service that isn't the default, or a kind not in use, says nothing;
// "In this browser" and "Off" say nothing. The chip is for the user only: it tells the assistant nothing, and nothing
// else does either (0.4.5 N4: no path puts service health in the inbox; test/servicehealth-noinbox.test.ts).
// With the browser fallback on (0.4.7 U11, Settings → Voice) it says what happens instead: "Using this browser's voice:
// <server> is down" (the panel hears and speaks with its in-browser models until the server answers again).

export type WarnService = { id: string; label: string; url?: string; enabled: boolean; lastCheck?: { ok: boolean; at: string; error?: string } };
export type VoiceWarn = { text: string; asr: WarnPart | null; tts: WarnPart | null; fallback?: boolean };
type WarnPart = { id: string; label: string; error: string; at: string };

/** A speech server as people know it: its label and address (this machine's own as localhost, not the container's name). */
export function serverName(s: { label: string; url?: string }): string {
  let where = '';
  try {
    const u = new URL(s.url ?? '');
    where = `${u.hostname === 'host.docker.internal' ? 'localhost' : u.hostname}${u.port ? `:${u.port}` : ''}`;
  } catch {}
  return where ? `${s.label} (${where})` : s.label;
}

/** "Using this browser's voice: A is down" / "A and B are down" (the chip, the voice overlay: the same words). */
export const fallbackText = (names: string[]) => `Using this browser’s voice: ${names.join(' and ')} ${names.length > 1 ? 'are' : 'is'} down`;

const down = (e: WarnService | null): WarnPart | null => (e && e.enabled && e.lastCheck && !e.lastCheck.ok ? { id: e.id, label: e.label, error: e.lastCheck.error ?? 'not answering', at: e.lastCheck.at } : null);

/**
 * mode: the voice in effect ('servers' | 'browser' | 'off'); asr / tts: the default service of each kind (or null);
 * fallback: the browser fallback is on.
 */
export function voiceWarn(mode: string, asr: WarnService | null, tts: WarnService | null, fallback = false): VoiceWarn | null {
  if (mode !== 'servers') return null;
  const a = down(asr);
  const t = down(tts);
  if (!a && !t) return null;
  if (fallback) return { text: fallbackText([a && serverName(asr!), t && serverName(tts!)].filter((x): x is string => !!x)), asr: a, tts: t, fallback: true };
  return { text: a && t ? 'Voice servers down' : a ? 'Speech recognition down' : 'Voice down', asr: a, tts: t };
}
