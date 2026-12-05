// Types for lib/sockcdp.mjs (the agent server imports it: server/vault.ts, server/otp.ts).
export declare const BROWSER_USER: string;
export declare const ISOLATED_RUN: string;
export declare const SCHEME: string;
export declare function userUid(name?: string, passwd?: string): number | null;
export declare function placement(state: string, env?: NodeJS.ProcessEnv): { isolated: boolean; uid: number | null; run: string; socket: string; reason: string };
export declare function framer(onFrame: (f: string) => void): (chunk: Buffer) => void;
export declare function frame(v: unknown): Buffer;
export declare function jsonRequest(socket: string, p: string, timeout?: number): Promise<any>;
export declare function connectUrl(socket: string, url: string): any;
