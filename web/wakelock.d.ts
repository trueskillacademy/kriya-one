// Types for web/wakelock.js (keep the screen awake), whose manager test/wakelock.test.ts drives with fakes.

export type KeepAwake = 'off' | 'voice' | 'always';
export const KEEP_AWAKE: KeepAwake[];
export const LINGER_MS: number;
export type WakeState = { supported: boolean; mode: KeepAwake; wanted: boolean; active: boolean; reasons: string[]; lingerUntil: number; lastError: string; requests: number };
export type WakeEnv = {
  nav?: any;
  doc?: any;
  setTimer?: (f: () => void, ms: number) => any;
  clearTimer?: (t: any) => void;
  now?: () => number;
  mode?: () => KeepAwake;
  lingerMs?: number;
  onChange?: (s: WakeState) => void;
};
export type WakeLock = { hold(reason: string): void; drop(reason: string): void; poke(ms?: number): void; sync(): void; state(): WakeState; dispose(): void; supported: boolean };
export function createWakeLock(env?: WakeEnv): WakeLock;
