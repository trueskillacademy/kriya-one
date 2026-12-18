export const DICTATE_CALIBRATE_MS: number;
export function silenceStopper(opts: { pauseSec?: number; onEnd?: () => void }): { feed(samples: Float32Array, rate?: number): void; close(): void };
