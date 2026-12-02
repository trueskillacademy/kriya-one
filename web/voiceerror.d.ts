// Types for web/voiceerror.js (the tests import it).

export const VOICE_SETTINGS_HREF: string;
export const VOICE_SETTINGS_LABEL: string;
export function engineWords(s: unknown): boolean;
export type VoiceServer = { label: string; machine: string } | null;
export function serverWho(s: VoiceServer | undefined): string;
export type VoiceProblem = { kind: 'browser' | 'server' | 'network' | 'other'; text: string; short: string; detail: string; settings: boolean; resend: boolean };
export function voiceProblem(e: unknown, o?: { half?: 'asr' | 'tts'; servers?: { asr?: VoiceServer; tts?: VoiceServer } | null; kept?: boolean }): VoiceProblem;
export function tagVoice(e: unknown, tags: Record<string, unknown>): Error;
