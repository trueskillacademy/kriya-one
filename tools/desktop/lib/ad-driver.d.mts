// Types for lib/ad-driver.mjs (server/desktopdriver.ts imports it).
export class AdError extends Error {
  code: string;
  constructor(code: string, message: string, extra?: Record<string, unknown>);
}
export type AdExec = (argv: string[], o: { stdin?: string; timeoutMs?: number; signal?: AbortSignal }) => Promise<any>;
export type AdContext = { approve?: (kind: string, what: string, app: string) => Promise<void> };
export class AdDriver {
  constructor(o: {
    exec: AdExec;
    locked: () => Promise<boolean | null>;
    enabled?: () => string;
    carryOn?: (at: number) => boolean;
    platform?: NodeJS.Platform;
    names?: string[];
    now?: () => number;
    settleMs?: number;
    launchMs?: number;
    onDrive?: (op: string) => void;
  });
  run(op: string, args?: Record<string, unknown>, ctx?: AdContext): Promise<Record<string, any>>;
  /** True when a call was running. */
  stop(): boolean;
}
