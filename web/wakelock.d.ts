// Types for web/wakelock.js (keep the screen awake), whose manager test/wakelock.test.ts drives with fakes.

export type KeepAwake = 'off' | 'voice' | 'always';
export const KEEP_AWAKE: KeepAwake[];
export const LINGER_MS: number;
export type WakeState = { supported: boolean; secure: boolean; mode: KeepAwake; wanted: boolean; active: boolean; refused: boolean; reasons: string[]; lingerUntil: number; lastError: string; requests: number };
export type WakeEnv = {
  nav?: any;
  doc?: any;
  secure?: boolean;
  setTimer?: (f: () => void, ms: number) => any;
  clearTimer?: (t: any) => void;
  now?: () => number;
  mode?: () => KeepAwake;
  lingerMs?: number;
  onChange?: (s: WakeState) => void;
};
export type WakeLock = { hold(reason: string): void; drop(reason: string): void; poke(ms?: number): void; sync(): void; state(): WakeState; on(f: (s: WakeState) => void): () => void; dispose(): void; supported: boolean };
export function createWakeLock(env?: WakeEnv): WakeLock;
export const AWAKE: [KeepAwake, string][];
export const AWAKE_HINT: string;
export type WakeLine = { is: 'unsupported' | 'insecure' | 'off' | 'awake' | 'idle' | 'asking' | 'refused'; text: string };
export function wakeLine(s: Pick<WakeState, 'supported' | 'secure'> & Partial<WakeState>): WakeLine;
