// Types for lib/browserfind.mjs (the agent server imports it: server/browserinstall.ts).
export interface FoundBrowser { path: string; kind: 'env' | 'system' | 'kriya'; name: string }
type Exists = (p: string) => boolean;
type Readdir = (p: string) => string[];
export declare function kriyaBrowserDir(env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform): string;
export declare function browserName(p: string): string;
export declare function browserCandidates(env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform, exists?: Exists, readdir?: Readdir): { path: string; kind: FoundBrowser['kind'] }[];
export declare function findBrowsers(env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform, exists?: Exists, readdir?: Readdir): FoundBrowser[];
export declare function findBrowser(env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform, exists?: Exists, readdir?: Readdir): FoundBrowser | null;
export declare function chromePath(env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform, exists?: Exists, readdir?: Readdir): string | null;
export declare function browserLabel(b: FoundBrowser | null | undefined): string;
export declare function major(v: string | null | undefined): number;
export declare function pickForProfile(found: FoundBrowser[], profileVersion: string, versionOf: (p: string) => string, used?: { path: string; kind?: FoundBrowser['kind'] } | null): FoundBrowser | null;
export declare function profileBrowser(stateDir: string, o?: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; exists?: Exists; readdir?: Readdir; versionOf?: (p: string) => string }): FoundBrowser | null;
export declare function recordBrowserUsed(stateDir: string, b: FoundBrowser | null | undefined): void;
