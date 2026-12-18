// Types for web/voiceonlylib.js (voice-only mode's state machine), which test/voiceonly.test.ts imports.

export type Phase = 'ready' | 'listening' | 'sending' | 'thinking' | 'speaking' | 'error';
export const PHASES: Phase[];
export function phaseOf(o?: { voiceState?: string; speaking?: boolean; thinking?: boolean; failed?: boolean }): Phase;
export function tapAction(phase: Phase): 'start' | 'send' | 'none';
export function cancellable(phase: Phase): boolean;
export function clock(secs: number): string;
export function phaseLine(phase: Phase, secs?: number, opts?: { calibrating?: boolean }): string;
export function phaseHint(phase: Phase, opts?: { mode?: 'tap' | 'hands-free'; calibrating?: boolean }): string;
export function buttonLabel(phase: Phase): string;
export function swipeCancels(d?: { dx?: number; dy?: number }, phase?: Phase): boolean;
export function lastExchange(chat?: { role: string; text?: string; meta?: any }[]): { said: string; heard: string };
