import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config, paths, readSecretsFile } from './config.ts';
import { DESIGN_TOKENS_FILE } from './designmd.ts';
import { jailRw, userToolGrant } from './jail.ts';
import { nativeGuardStatus, requireNativeGuard, resolveNativeGuardPlan, ensurePlanDirs, type NativeGuardPlan, type NativeGuardPolicy } from './nativeguard.ts';
import { isNative } from './runtime.ts';
import { commandSecrets, savedSecretNames } from './secretpass.ts';
import { atomicWrite } from './store.ts';
import { relayedServers } from './toolbroker.ts';
import { workerReads } from './workerreads.ts';

// S2 / S3 / S4 · One guard path for every engine (Claude Code, Codex, Antigravity, OpenCode, the OSS harnesses).
//
// Natively, before this, only Claude Code's Bash tool ran in the OS guard (CLAUDE_CODE_SHELL), only when the guard
// was available, and the other engines got nothing. Now every engine session start goes through engineGuard():
//
//   - fail closed (S4): guard wanted but bwrap / Seatbelt / kriya-win-guard unusable → NativeGuardUnavailableError
//     (the session does not start; the message carries the exact fix). Only KRIYA_NATIVE_GUARD=unguarded skips it.
//   - the engine process itself (S2/S3) runs inside the guard with an 'engine' plan: the same blocked secrets as a
//     shell, plus read-write on its session state and its own config/sign-in folders (the per-engine allowlist below).
//     Its file tools, MCP clients and web fetches can no longer read ~/.ssh, browser profiles or Kriya's vault.
//   - its shell (SHELL / CLAUDE_CODE_SHELL → bin/kriya-native-shell.mjs) runs each command in a stricter 'shell' plan:
//     no engine sign-in, env scrubbed (S13), caches in its tmp (S14), egress proxy (S6), process cap (S15), the master's
//     own folder read-only (S16). On Linux it is a nested bwrap; where a sandbox can't nest (macOS Seatbelt, Windows
//     AppContainer) the command runs in the engine's sandbox with the same env scrub.
//
// macOS + Claude Code: Claude Code keeps its sign-in in the login Keychain, and an engine Seatbelt profile that can
// reach securityd would let every command it runs read Keychain items too (S5). So on macOS Claude Code's process is
// not wrapped: its commands are (strict shell profile, no securityd), and its own file tools are fenced by the
// permission deny rules (claudeDenyRules) — reported honestly in Settings → Security. KRIYA_NATIVE_ENGINE_GUARD=off
// turns the engine-level wrap off everywhere (shell guard stays).

export type EngineId = 'claude' | 'codex' | 'agy' | 'opencode' | 'oss';

export interface EngineGuardContext {
  engine: EngineId;
  /** Session name (plan id). */
  name: string;
  cwd: string;
  addDirs: string[];
  /** The session's own state folder (conf, hooks' status, turn files): read-write for the engine. */
  stateDir: string;
  /** Extra folders the engine itself must write (its CODEX_HOME, HOME override, Claude config dir…). */
  engineDirs?: string[];
  /** Engine binary (its install root becomes read-only visible). */
  bin?: string;
  /** The master's session: its own folder is read-only to commands (S16). */
  master?: boolean;
  /** NAT-SHELL1: a "shell" toolset: its commands keep the session's UPA_TOKEN for kriya-tool / kriya. */
  shellToken?: boolean;
  /** LIVEREV1: only its own folder, not the shared one. */
  alone?: boolean;
  /** WORKERTOOL1: the tools the user added that this worker was given (slugs): jail.ts userToolGrant. */
  userTools?: string[];
  /** GUARD-RELAX1 (b): a normal worker: the how-tos and skills on workerreads.ts's list are visible, read only. */
  howTos?: boolean;
}

export interface EngineGuard {
  /** 'off': not native (the container's kriya-jail applies). 'unguarded': explicit opt-in. 'guard': both plans active. */
  mode: 'off' | 'unguarded' | 'guard';
  /** Env to add to the session's environment (SHELL / CLAUDE_CODE_SHELL / KRIYA_NATIVE_PLAN / CLAUDE_CODE_TMPDIR). */
  env: Record<string, string>;
  /** Wrap an engine argv so the engine process runs in its guard (identity when not wrapped). */
  wrapArgv(argv: string[]): string[];
  /** Wrap a POSIX shell command line (tmux turn scripts) the same way. */
  wrapCmd(cmd: string): string;
  /** Is the engine process itself wrapped (S2), or only its commands? */
  engineWrapped: boolean;
  shellPlan?: NativeGuardPlan;
  enginePlan?: NativeGuardPlan;
  shellPlanFile?: string;
  enginePlanFile?: string;
}

const shQ = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

function homeDir(): string {
  return process.platform === 'win32' ? process.env.USERPROFILE || os.homedir() : process.env.HOME || os.homedir();
}

/**
 * Per-engine allowlist: the folders/files the engine process writes in the user's home (config, cache, sign-in)
 * and the sign-in paths taken off the blocked list for that engine only. Never the user's other secrets.
 */
export function engineAllowlist(engine: EngineId, home = homeDir(), env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): { rw: string[]; secrets: string[]; keychain: boolean } {
  const h = (...p: string[]) => path.join(home, ...p);
  switch (engine) {
    case 'claude': {
      // Probe-vs-session parity: the sign-in Settings looks for (engineinstall.ts hasClaudeCredentials) is the one the
      // session can open. With CLAUDE_CONFIG_DIR that is its .credentials.json, not ~/.claude's.
      const cfg = env.CLAUDE_CONFIG_DIR?.trim() ? path.resolve(env.CLAUDE_CONFIG_DIR.trim()) : null;
      const own = cfg && cfg !== h('.claude') ? cfg : null;
      return {
        rw: [h('.claude'), h('.claude.json'), h('.claude.json.backup'), h('.cache', 'claude'), h('.cache', 'claude-cli-nodejs'), h('.local', 'share', 'claude'), h('.local', 'state', 'claude'), h('.config', 'claude'), ...(own ? [own] : [])],
        secrets: [h('.claude', '.credentials.json'), h('.config', 'claude-token.env'), ...(own ? [path.join(own, '.credentials.json')] : [])],
        keychain: platform === 'darwin',
      };
    }
    case 'codex':
      return { rw: [config.codexAuthDir, h('.cache', 'codex')], secrets: [path.join(config.codexAuthDir, 'auth.json')], keychain: false };
    case 'agy':
      return { rw: [h('.gemini'), h('.antigravity'), h('.cache', 'antigravity'), h('.config', 'antigravity')], secrets: [], keychain: false };
    case 'opencode':
      return { rw: [h('.local', 'share', 'opencode'), h('.cache', 'opencode'), h('.config', 'opencode'), h('.local', 'state', 'opencode')], secrets: [], keychain: false };
    case 'oss':
      return { rw: [h('.cache', 'qwen'), h('.qwen'), h('.pi')], secrets: [], keychain: false };
  }
}

/** S2: is the engine process itself wrapped on this platform (see the macOS + Claude Code note above)? */
export function engineWrapWanted(engine: EngineId, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.KRIYA_NATIVE_ENGINE_GUARD === 'off') return false;
  if (platform === 'darwin' && engine === 'claude') return false;
  return true;
}

/**
 * NAT-TD1 · Is this engine's process started inside the guard here (engineGuard gives it an engine plan)? Natively,
 * not the explicit KRIYA_NATIVE_GUARD=unguarded opt-in, and engineWrapWanted.
 */
export function engineProcessGuarded(engine: EngineId, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): boolean {
  return isNative(env) && env.KRIYA_NATIVE_GUARD !== 'unguarded' && engineWrapWanted(engine, platform, env);
}

/**
 * NAT-TD1 · The MCP servers an engine is configured with. Where its process runs in the guard, its stdio children
 * do too, and the guard hides <agent>/tool-data: each tool Kriya ships is given to it as the relay to the server, which
 * starts the tool outside the guard (toolbroker.ts), as Claude Code on macOS (not wrapped) always started them. Where
 * the engine is not wrapped, the servers as they are.
 */
export function engineToolServers(engine: EngineId, servers: Record<string, Record<string, unknown>> | undefined, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Record<string, Record<string, unknown>> {
  if (!servers) return {};
  return engineProcessGuarded(engine, env, platform) ? relayedServers(servers) : servers;
}

/** NAT-CDX1: macOS's own CA bundle (the system roots as a PEM file, part of the OS). */
export const DARWIN_CA_FILE = '/etc/ssl/cert.pem';

/**
 * NAT-CDX1 · CA certificates for an engine whose process runs in the macOS Seatbelt guard. The guard never lets an
 * engine reach com.apple.SecurityServer (S5: that is the Keychain's door), and Codex (Rust, native-tls) reads the
 * system trust settings through it: with no answer it trusts nothing, so every HTTPS call fails ("workspace routing
 * discovery failed", "Failed to refresh token: error sending request"), and the turn was called a sign-out. With
 * SSL_CERT_FILE it reads the roots from the file instead (checked with `codex doctor` under the guard on a Mac).
 *
 * Only Codex: Claude Code's process is not wrapped on macOS (engineWrapWanted), Antigravity is a Go program
 * (Security.framework's verifier, which asks trustd, allowed), and the Node harnesses carry their own roots. A bundle the
 * user set (SSL_CERT_FILE / CODEX_CA_CERTIFICATE, e.g. a company's proxy CA) wins. Elsewhere nothing: on Linux the
 * guard (bwrap) shows /etc read-only and Codex finds the system bundle there; Windows has no Seatbelt.
 */
export function engineTlsEnv(engine: EngineId, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, exists: (p: string) => boolean = fs.existsSync): Record<string, string> {
  if (platform !== 'darwin' || engine !== 'codex') return {};
  if (env.SSL_CERT_FILE || env.CODEX_CA_CERTIFICATE) return {};
  return exists(DARWIN_CA_FILE) ? { SSL_CERT_FILE: DARWIN_CA_FILE } : {};
}

/**
 * MACGUARD1 · Claude Code's own temp files (each command's claude-XXXX-cwd, the session's scratchpad) go to /tmp on macOS
 * whatever TMPDIR says; its commands may not write there, so each one ended with exit code 1. CLAUDE_CODE_TMPDIR moves
 * them into the worker's private tmp folder. macOS only: on Linux /tmp is the sandbox's own, Windows uses %TEMP%.
 */
export function engineTmpEnv(engine: EngineId, tmpDir: string, platform: NodeJS.Platform = process.platform): Record<string, string> {
  return platform === 'darwin' && engine === 'claude' ? { CLAUDE_CODE_TMPDIR: tmpDir } : {};
}

/** S13: which env names commands keep (the admin's + the user's "Commands may use this") and which are scrubbed. */
export function commandEnvPolicy(): Pick<NativeGuardPolicy, 'passEnv' | 'scrubEnv'> {
  let pass: string[] = [];
  let saved: string[] = [];
  try {
    pass = commandSecrets();
    saved = savedSecretNames();
  } catch {}
  const admin = (process.env.KRIYA_JAIL_PASS_ENV ?? '').split(',').map((n) => n.trim()).filter(Boolean);
  return {
    passEnv: [...new Set([...admin, ...pass])],
    scrubEnv: [...new Set([...saved, ...Object.keys(readSecretsFile())])],
  };
}

function nodeAndShell(): { node: string; shell: string } {
  return { node: process.execPath, shell: paths.nativeShell };
}

/**
 * The guard for one engine session start. Throws NativeGuardUnavailableError (S4) when the guard is wanted but
 * unusable; callers let it surface (the worker does not start, the master shows the fix).
 */
export function engineGuard(ctx: EngineGuardContext, env: NodeJS.ProcessEnv = process.env): EngineGuard {
  const identity: EngineGuard = { mode: 'off', env: {}, wrapArgv: (a) => a, wrapCmd: (c) => c, engineWrapped: false };
  if (!isNative(env)) return identity;
  const mode = requireNativeGuard(env, nativeGuardStatus(false, env));
  if (mode === 'unguarded') return { ...identity, mode: 'unguarded', env: { KRIYA_NATIVE_GUARD: 'unguarded' } };

  const confDir = path.join(ctx.stateDir, 'conf');
  fs.mkdirSync(confDir, { recursive: true, mode: 0o750 });
  const { shellPlan, enginePlan } = sessionGuardPlans(ctx, env);
  ensurePlanDirs(shellPlan);
  // WORKERTOOL1: only a folder that is there can be opened. userToolGrant (in the plans above) refused a link.
  if (toolsInGuard(ctx, env)) for (const g of toolGrants(ctx, env)) fs.mkdirSync(g.state, { recursive: true });
  const shellPlanFile = path.join(confDir, 'native-guard.json');
  atomicWrite(shellPlanFile, JSON.stringify(shellPlan, null, 2) + '\n', 0o640);
  const { node, shell } = nodeAndShell();
  // NAT-SEC4: engines run SHELL / CLAUDE_CODE_SHELL only when it names a bash (Claude Code ignored the .mjs and ran the
  // login shell: on macOS, where its process is not wrapped, outside the guard). bin/guard-shell/bash runs the same
  // guarded shell with this Node. Windows keeps the .mjs path (Git Bash is found separately there: session.ts X12).
  const shellEnv = process.platform === 'win32' ? shell : paths.nativeShellBash;
  const guardEnv: Record<string, string> = { SHELL: shellEnv, CLAUDE_CODE_SHELL: shellEnv, KRIYA_NATIVE_PLAN: shellPlanFile };
  if (process.platform !== 'win32') guardEnv.KRIYA_NATIVE_NODE = node;
  Object.assign(guardEnv, engineTmpEnv(ctx.engine, fs.realpathSync(shellPlan.tmpDir)));

  if (!enginePlan) {
    return { mode: 'guard', env: guardEnv, wrapArgv: (a) => a, wrapCmd: (c) => c, engineWrapped: false, shellPlan, shellPlanFile };
  }

  const enginePlanFile = path.join(confDir, 'native-guard-engine.json');
  atomicWrite(enginePlanFile, JSON.stringify(enginePlan, null, 2) + '\n', 0o640);
  const prefix = [node, shell, '--plan', enginePlanFile, '--exec', '--'];
  return {
    mode: 'guard',
    // NAT-CDX1: the CA bundle an engine in the macOS guard needs for HTTPS (Codex).
    env: { ...guardEnv, ...engineTlsEnv(ctx.engine, process.platform, env) },
    engineWrapped: true,
    wrapArgv: (a) => [...prefix, ...a],
    wrapCmd: (c) => `${[node, shell, '--plan', enginePlanFile].map(shQ).join(' ')} -c ${shQ(c)}`,
    shellPlan,
    enginePlan,
    shellPlanFile,
    enginePlanFile,
  };
}

/** WORKERTOOL1: do this session's own tools start inside the guard: its engine is wrapped, or its commands start them? */
const toolsInGuard = (ctx: EngineGuardContext, env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform) => engineWrapWanted(ctx.engine, platform, env) || !!ctx.shellToken;

/**
 * WORKERTOOL1: what the guard opens for them. A tool that can't be given stops the start, except where it runs outside the
 * guard (Claude Code on macOS): there it works as it always did, and the guard opens nothing for it.
 */
function toolGrants(ctx: EngineGuardContext, env: NodeJS.ProcessEnv, platform?: NodeJS.Platform): ReturnType<typeof userToolGrant>[] {
  const strict = toolsInGuard(ctx, env, platform);
  return (ctx.userTools ?? []).flatMap((slug) => {
    try {
      return [userToolGrant(slug)];
    } catch (e) {
      if (strict) throw e;
      return [];
    }
  });
}

/** Where sessionGuardPlans builds for (the invariant test builds every platform's plans on one machine). */
export interface GuardPlanTarget {
  platform?: NodeJS.Platform;
  agentHome?: string;
  /** The user's home on that platform. */
  home?: string;
  /** The master's folder there (its commands may not write it: S16). */
  masterDir?: string;
  /** The shell's read-write folders (jailRw on this machine). */
  shellRw?: string[];
  /** What a normal worker may read there (workerReads on this machine). */
  howTos?: string[];
  /** Which runtime folders exist (lstat on this machine). */
  existing?: (ps: string[]) => string[];
}

/**
 * The guard plans of one session start, built exactly as engineGuard starts it (no files written): the shell plan
 * (each command) and, where the engine process itself is wrapped, the engine plan. NAT-WIN3: guardinvariant.ts checks
 * every one of them against the blocked paths, in the tests for every platform and at start for this one.
 */
export function sessionGuardPlans(ctx: EngineGuardContext, env: NodeJS.ProcessEnv = process.env, t: GuardPlanTarget = {}): { shellPlan: NativeGuardPlan; enginePlan: NativeGuardPlan | null } {
  const platform = t.platform ?? process.platform;
  const gp = (platform === 'win32' || platform === 'darwin' || platform === 'linux' ? platform : 'other') as NativeGuardPlan['platform'];
  const pm = platform === 'win32' ? path.win32 : path;
  const envPolicy = commandEnvPolicy();
  const shared = config.sharedDir && !ctx.alone ? [config.sharedDir] : [];
  const masterDir = t.masterDir ?? paths.master;
  // The shell plan: what each command may touch (jailRw: the master's own folder is not among them — S16).
  const master = ctx.master ?? pm.resolve(ctx.cwd) === pm.resolve(masterDir);
  const shellRw = (t.shellRw ?? [...jailRw({ cwd: ctx.cwd, addDirs: ctx.addDirs }), ...shared]).filter((d) => pm.resolve(d) !== pm.resolve(ctx.cwd));
  // WORKERTOOL1: the engine starts the worker's tools; its commands do only with a "shell" toolset (kriya-tool). The
  // notes are for both: some engines read files with a command.
  const grants = toolGrants(ctx, env, platform);
  const notes = [...grants.flatMap((g) => (g.note ? [g.note] : [])), ...(ctx.howTos ? (t.howTos ?? workerReads()) : [])];
  // DS1: the generated design-tokens.json (data only, outside .one) is the one per-instance read-only file
  // both the assistant and normal workers may read without being able to modify it.
  const designTokens = pm.join(t.agentHome ?? paths.home, DESIGN_TOKENS_FILE);
  const designRo = (() => {
    try {
      return fs.lstatSync(designTokens).isFile() ? [designTokens] : [];
    } catch {
      return [];
    }
  })();
  const toolRo = [...grants.map((g) => g.dir), ...notes, ...designRo];
  const toolRw = grants.flatMap((g) => (g.data ? [g.state, g.data] : [g.state]));
  const shellPlan = resolveNativeGuardPlan({ id: ctx.name, cwd: ctx.cwd, progs: ctx.bin ? [ctx.bin] : [] }, { role: 'shell', rw: ctx.shellToken ? [...shellRw, ...toolRw] : shellRw, ro: ctx.shellToken ? toolRo : [...notes, ...designRo], cwdReadOnly: master, ...envPolicy, ...(ctx.shellToken ? { passSessionToken: true } : {}) }, env, gp, t.agentHome);
  if (!engineWrapWanted(ctx.engine, platform, env)) return { shellPlan, enginePlan: null };
  // The engine plan: the shell's rules + its session state, its own config/sign-in, the logs its hooks write.
  const allow = engineAllowlist(ctx.engine, t.home ?? homeDir(), env, platform);
  const existing =
    t.existing ??
    ((ps: string[]) =>
      ps.filter((p) => {
        try {
          fs.lstatSync(p);
          return true;
        } catch {
          return false;
        }
      }));
  const engineRw = [...new Set([...ctx.addDirs, ...shared, ...toolRw])];
  const enginePlan = resolveNativeGuardPlan(
    {
      id: `${ctx.name}-engine`,
      cwd: ctx.cwd,
      tmpDir: shellPlan.tmpDir,
      progs: ctx.bin ? [ctx.bin] : [],
      runtimeRw: existing([ctx.stateDir, t.agentHome ? pm.join(t.agentHome, 'logs') : paths.logs, ...(ctx.engineDirs ?? []), ...allow.rw]),
    },
    { role: 'engine', rw: engineRw, ro: toolRo, allowSecrets: allow.secrets, keychain: allow.keychain, ...envPolicy },
    env,
    gp,
    t.agentHome,
  );
  return { shellPlan, enginePlan };
}

/** S4: a session start refused because the guard is missing — the text the master / UI show. */
export function guardRefusalText(e: unknown): string | null {
  return e instanceof Error && e.name === 'NativeGuardUnavailableError' ? e.message : null;
}
