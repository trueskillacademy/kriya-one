import { egressStatus } from './egressproxy.ts';
import { engineWrapWanted, type EngineId } from './engineguard.ts';
import type { LinuxSandboxDiagnosis } from './linuxsandbox.ts';
import { nativeGuardStatus } from './nativeguard.ts';
import { isNative } from './runtime.ts';

// S8 · The real native protection, for GET /api/one/state (nativeSecurity) and Settings → Security & logins.
// Natively the Docker-era command jail is a no-op (jail.ts jailWanted() is false); this says what actually protects
// the user's machine: the OS guard (bwrap + seccomp / Seatbelt / kriya-win-guard), which engines run inside it, where
// the vault key is kept, the egress proxy, and the tool apps' loopback token. Honest: what is NOT covered is said too.

export type Tone = 'ok' | 'warn' | 'down';

export interface NativeSecurityView {
  native: true;
  platform: NodeJS.Platform;
  guard: {
    state: 'on' | 'unguarded' | 'unavailable';
    tone: Tone;
    label: string;
    backend: string;
    reason: string;
    hint: string;
    seccomp: boolean;
    systemdScope: boolean;
    fileIsolation: boolean;
    blockedPaths: number;
    /** NAT-LNX1 (Linux, guard not working): why, the exact command, what works meanwhile (setup + Settings show it). */
    linux?: LinuxSandboxDiagnosis;
  };
  engines: { id: EngineId; label: string; process: 'guarded' | 'commands-only' | 'unguarded' | 'refused'; note: string }[];
  vaultKey: { kind: string; osProtected: boolean; tone: Tone; note: string };
  egress: { on: boolean; tone: Tone; note: string };
  toolApps: { tokenAuth: true; note: string };
  limits: string[];
}

const ENGINES: { id: EngineId; label: string }[] = [
  { id: 'claude', label: 'Claude Code' },
  { id: 'codex', label: 'Codex' },
  { id: 'agy', label: 'Antigravity' },
  { id: 'opencode', label: 'OpenCode' },
  { id: 'oss', label: 'Open-source (Qwen, Pi)' },
];

function backendLabel(platform: NodeJS.Platform, caps: ReturnType<typeof nativeGuardStatus>): string {
  if (platform === 'linux') return `Linux Bubblewrap${caps.seccomp ? ' + seccomp' : ''}${caps.systemdScope ? ' + systemd scope' : ''}`;
  if (platform === 'darwin') return 'macOS Seatbelt (sandbox-exec)';
  if (platform === 'win32') return caps.fileIsolation ? 'Windows AppContainer + Job Object (kriya-win-guard)' : 'Windows Job Object + restricted token (kriya-win-guard: process limits only)';
  return 'none';
}

export function nativeSecurityView(vaultKey: { kind: string; osProtected: boolean; note: string }, env: NodeJS.ProcessEnv = process.env): NativeSecurityView | null {
  if (!isNative(env)) return null;
  const caps = nativeGuardStatus();
  const platform = process.platform;
  const unguarded = env.KRIYA_NATIVE_GUARD === 'unguarded';
  const state: NativeSecurityView['guard']['state'] = unguarded ? 'unguarded' : caps.available ? 'on' : 'unavailable';
  const backend = backendLabel(platform, caps);
  const fileIsolation = platform === 'win32' ? !!caps.fileIsolation : caps.available;
  const guard: NativeSecurityView['guard'] = {
    state,
    tone: state === 'on' ? (fileIsolation ? 'ok' : 'warn') : state === 'unguarded' ? 'warn' : 'down',
    label: state === 'on' ? `Protection: ${backend} · on` : state === 'unguarded' ? 'Protection: off (KRIYA_NATIVE_GUARD=unguarded)' : 'Protection: unavailable — workers are not started',
    backend,
    reason: caps.reason,
    hint: caps.hint,
    seccomp: caps.seccomp,
    systemdScope: caps.systemdScope,
    fileIsolation,
    blockedPaths: caps.blockedPaths.length,
    ...(caps.linux && caps.linux.state !== 'ok' && !unguarded ? { linux: caps.linux } : {}),
  };
  const engines = ENGINES.map(({ id, label }) => {
    if (state === 'unavailable') return { id, label, process: 'refused' as const, note: 'Not started until the guard works (or you opt out).' };
    if (state === 'unguarded') return { id, label, process: 'unguarded' as const, note: 'Runs as you, unguarded (your explicit choice).' };
    if (engineWrapWanted(id, platform, env)) return { id, label, process: 'guarded' as const, note: 'The engine and every command it runs are inside the guard; only its own sign-in and config are reachable.' };
    return {
      id,
      label,
      process: 'commands-only' as const,
      note:
        platform === 'darwin' && id === 'claude'
          ? 'Its commands run in the guard (no Keychain access); Claude Code itself needs its Keychain sign-in, so its own file tools are fenced by permission deny rules instead.'
          : 'Its commands run in the guard; the engine process itself is not wrapped (KRIYA_NATIVE_ENGINE_GUARD=off).',
    };
  });
  const eg = egressStatus(env);
  const limits: string[] = [];
  if (platform === 'win32' && !fileIsolation) limits.push('Windows without AppContainer: same-user file reads are not blocked (process limits only).');
  if (platform === 'win32') limits.push('Windows: engines and tool apps run under a restricted token (they must reach Kriya on localhost, which an AppContainer cannot).');
  limits.push('The egress proxy covers programs that honour HTTP(S)_PROXY; a program opening raw sockets is not stopped by it.');
  if (!vaultKey.osProtected) limits.push('The vault key is in a file (no OS keyring here): guarded workers can’t read it, but other programs you run can.');
  return {
    native: true,
    platform,
    guard,
    engines,
    vaultKey: { ...vaultKey, tone: vaultKey.osProtected ? 'ok' : 'warn' },
    egress: { on: eg.on, tone: eg.on ? 'ok' : 'warn', note: eg.reason },
    toolApps: { tokenAuth: true, note: 'The browser, phone and VS Code backends on localhost answer only requests carrying their per-start token (sent by Kriya’s proxy).' },
    limits,
  };
}
