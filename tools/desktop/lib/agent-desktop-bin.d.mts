export const AGENT_DESKTOP_VERSION: string;
export const AGENT_DESKTOP_TAG: string;
export const AGENT_DESKTOP_REPO: string;
export const AGENT_DESKTOP_LICENSE: string;

export interface AgentDesktopPlatformEntry {
  readonly name: string;
  readonly sha256: string;
  readonly exe: string;
  readonly helpers: readonly string[];
}

export const AGENT_DESKTOP_PLATFORMS: Readonly<Record<string, AgentDesktopPlatformEntry>>;
export const AGENT_DESKTOP_SHA256: Readonly<Record<string, string>>;

export class AgentDesktopError extends Error {
  status: number;
  constructor(message: string, status?: number);
}

export interface AgentDesktopAsset {
  key: string;
  version: string;
  name: string;
  url: string;
  sha256: string;
  exe: string;
  helpers: string[];
}

export interface ResolveAgentDesktopResult {
  path: string | null;
  version: string | null;
  ok: boolean;
  why: string | null;
}

export interface AgentDesktopOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  arch?: string;
  dir?: string;
  pins?: Record<string, string>;
}

export interface InstallAgentDesktopOptions extends AgentDesktopOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  force?: boolean;
  onProgress?: (loaded: number, total: number | null) => void;
}

export interface InstallAgentDesktopResult {
  path: string;
  version: string;
  dir: string;
  alreadyInstalled: boolean;
}

export interface ProbeAgentDesktopResult {
  at: string;
  ok: boolean;
  binaryOk: boolean;
  version: string | null;
  accessibility: 'granted' | 'denied' | 'unknown' | 'not_checked';
  screenRecording: 'granted' | 'denied' | 'unknown' | 'not_checked';
  summary: string;
  suggestion: string | null;
}

export function agentDesktopAsset(platform?: NodeJS.Platform, arch?: string, env?: NodeJS.ProcessEnv): AgentDesktopAsset | null;
export function agentDesktopDir(env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform): string;
export function sha256Hex(buf: Buffer | Uint8Array): string;
export function resolveAgentDesktop(opts?: AgentDesktopOptions): ResolveAgentDesktopResult;
export function installAgentDesktop(opts?: InstallAgentDesktopOptions): Promise<InstallAgentDesktopResult>;
export function probeAgentDesktop(opts?: AgentDesktopOptions): Promise<ProbeAgentDesktopResult>;
export function desktopBetaFile(env?: NodeJS.ProcessEnv): string;
export function readDesktopBetaFlags(env?: NodeJS.ProcessEnv): Record<string, boolean>;
export function isDesktopBetaOn(machineId?: string, env?: NodeJS.ProcessEnv): boolean;
