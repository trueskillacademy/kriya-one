// Types for lib/browserinstall.mjs (the agent server imports it: server/browserinstall.ts).
import type { FoundBrowser } from './browserfind.mjs';
export interface BrowserInstallResult { state: 'ready' | 'installing' | 'failed'; browser?: FoundBrowser; label?: string; why?: string; at?: number; pid?: number; installed: boolean; cachedFailure?: boolean }
export declare const FAIL_RETRY_MS: number;
export declare const INSTALL_TIMEOUT_MS: number;
export declare function statusFile(stateDir: string): string;
export declare function readStatus(stateDir: string): Omit<BrowserInstallResult, 'installed'> & { installed?: boolean } | null;
export declare function recordBrowserReady(stateDir: string, browser: FoundBrowser, now?: () => number): Omit<BrowserInstallResult, 'installed'> & { installed?: boolean } | null;
export declare function installCommand(o: { nodeModules: string; execPath?: string }): { cmd: string; args: string[] };
export declare function runInstaller(o: { cmd: string; args: string[]; env?: NodeJS.ProcessEnv; log?: (l: string) => void; timeoutMs?: number }): Promise<void>;
export declare function verifyBrowser(exe: string, platform?: NodeJS.Platform): Promise<{ ok: boolean; why?: string }>;
export declare function ensureBrowserInstalled(o: {
  stateDir: string;
  find: () => FoundBrowser | null;
  install: (o: { log: (l: string) => void }) => Promise<void>;
  verify?: (exe: string) => Promise<{ ok: boolean; why?: string }>;
  force?: boolean;
  now?: () => number;
  log?: (l: string) => void;
  alive?: (pid: number) => boolean;
  pollMs?: number;
  waitMs?: number;
}): Promise<BrowserInstallResult>;
export declare function browserOrInstall(o: { find: () => FoundBrowser | null; install: () => Promise<BrowserInstallResult> }): Promise<{ exe: string; note: string }>;
