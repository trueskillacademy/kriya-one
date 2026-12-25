// Types for lib/ad-driver.mjs (server/desktopdriver.ts imports it).
export class AdError extends Error {
  code: string;
  constructor(code: string, message: string, extra?: Record<string, unknown>);
}
export type AdExec = (argv: string[], o: { stdin?: string; batch?: { command: string; args: Record<string, unknown> }[]; timeoutMs?: number; signal?: AbortSignal }) => Promise<any>;
export type AdContext = { approve?: (kind: string, what: string, app: string) => Promise<void>; roots?: string[] };
export class AdDriver {
  constructor(o: {
    exec: AdExec;
    locked: () => Promise<boolean | null>;
    start?: (o: { cmd: string; args: string[]; verbatim?: boolean }, signal?: AbortSignal) => Promise<boolean>;
    enabled?: () => string;
    carryOn?: (at: number) => boolean;
    platform?: NodeJS.Platform;
    names?: string[];
    now?: () => number;
    settleMs?: number;
    launchMs?: number;
    lookMs?: number;
    sameMs?: number;
    fileMs?: number;
    onDrive?: (op: string) => void;
  });
  run(op: string, args?: Record<string, unknown>, ctx?: AdContext): Promise<Record<string, any>>;
  /** True when a call was running. */
  stop(): boolean;
}
