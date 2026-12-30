import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { trustedOwner } from './ownfile.ts';
import { isNative, resolveRuntime, type KriyaRuntime } from './runtime.ts';

// Paths and settings. Everything the assistant keeps lives under UPA_HOME (or KRIYA_AGENT_ROOT in native mode); the
// repo / KRIYA_APP_ROOT holds code and first-party tools.

export type { KriyaRuntime };
export { isNative, resolveRuntime };

export type NativeVoiceBackendPref = 'auto' | 'onnx' | 'audiocpp';

export type NativeVoiceConfig = {
  backend: NativeVoiceBackendPref;
  ep: 'auto' | 'cpu';
  idleExitMin: number;
  asr: string;
  tts: string;
  ttsVoice: string;
  language: string;
  autoStop: boolean;
  handsFree: boolean;
  /**
   * 0.5.0: the user chose the speaking model in Settings → Voice (the panel posted a model other than the saved one).
   * Missing: never chosen there, so a 'supertonic-3' saved without it is the old default (one.ts settleLowRamTts).
   */
  ttsPicked?: boolean;
};

/** Shared host voice engine cache dir: KRIYA_VOICE_ENGINE_DIR, else ~/Kriya/engine (%USERPROFILE%\Kriya\engine). */
export function resolveVoiceEngineDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const win = platform === 'win32';
  const pm = win ? path.win32 : path;
  const norm = (p: string) => (win ? pm.normalize(p.replace(/\//g, '\\')) : path.resolve(p));
  if (env.KRIYA_VOICE_ENGINE_DIR?.trim()) return norm(env.KRIYA_VOICE_ENGINE_DIR.trim());
  const homeDir = win ? env.USERPROFILE || env.HOME || os.homedir() : env.HOME || os.homedir();
  const kriyaBase = env.KRIYA_DIR?.trim() ? norm(env.KRIYA_DIR.trim()) : pm.join(homeDir, 'Kriya');
  return pm.join(kriyaBase, 'engine');
}

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const isNativeRuntime = (env: NodeJS.ProcessEnv = process.env): boolean => isNative(env);

/**
 * Parameterized runtime roots (D13): zero hardcoded /agent, /opt/upa or /shared in native mode while keeping container
 * mode 100% backward-compatible. Handles POSIX (~/Kriya/<name>) and Windows (%USERPROFILE%\Kriya\<name>).
 */
export function resolveRuntimePaths(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): { runtime: KriyaRuntime; appRoot: string; agentRoot: string; sharedRoot: string } {
  const runtime = resolveRuntime(env);
  const win = platform === 'win32';
  const pm = win ? path.win32 : path;
  const norm = (p: string) => (win ? pm.normalize(p.replace(/\//g, '\\')) : path.resolve(p));
  const instance = (env.KRIYA_ONE_NAME || 'assistant').replace(/[^a-zA-Z0-9._-]/g, '') || 'assistant';
  const homeDir = win ? env.USERPROFILE || env.HOME || os.homedir() : env.HOME || os.homedir();
  const kriyaBase = env.KRIYA_DIR ? norm(env.KRIYA_DIR) : pm.join(homeDir, 'Kriya');
  const appRoot = env.KRIYA_APP_ROOT
    ? norm(env.KRIYA_APP_ROOT)
    : REPO;
  const agentRoot = env.UPA_HOME
    ? norm(env.UPA_HOME)
    : env.KRIYA_AGENT_ROOT
      ? norm(env.KRIYA_AGENT_ROOT)
      : runtime === 'native'
        ? norm(pm.join(kriyaBase, instance, 'agent'))
        : norm(pm.join(homeDir, 'UnifiedAssistant'));
  const sharedRoot = env.UPA_SHARED_DIR
    ? norm(env.UPA_SHARED_DIR)
    : env.KRIYA_SHARED_ROOT
      ? norm(env.KRIYA_SHARED_ROOT)
      : runtime === 'native'
        ? norm(pm.join(kriyaBase, instance, 'shared'))
        : '';
  return { runtime, appRoot, agentRoot, sharedRoot };
}

/** Split a path list env var (':' on POSIX, ';' on Windows so drive letters like C:\... stay intact). */
export function splitPathList(v: string | undefined, platform: NodeJS.Platform = process.platform): string[] {
  const raw = (v ?? '').trim();
  if (!raw) return [];
  const delim = platform === 'win32' || raw.includes(';') ? ';' : ':';
  return raw.split(delim).map((s) => s.trim()).filter(Boolean);
}

const RUNTIME_PATHS = resolveRuntimePaths();
export const APP_ROOT = RUNTIME_PATHS.appRoot;
export const HOME = RUNTIME_PATHS.agentRoot;

const list = (v: string | undefined, sep: string) => (v ?? '').split(sep).map((s) => s.trim()).filter(Boolean);

/**
 * Launchpad-managed secrets (UPA_SECRETS_FILE, a JSON object of NAME → value; in an agent container
 * /run/upa/secrets.json). Read fresh on every call; a missing or broken file is empty. The container entrypoint does
 * not export them: the server reads the platform secrets from here and passes none of them on (safeenv.ts).
 */
export function readSecretsFile(): Record<string, string> {
  const file = process.env.UPA_SECRETS_FILE;
  if (!file) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Object.fromEntries(Object.entries(raw ?? {}).filter(([, v]) => typeof v === 'string')) as Record<string, string>;
  } catch {
    return {};
  }
}

// Platform secrets come from the environment (tests, a dev server), else from the secrets file.
const fileSecrets = readSecretsFile();
const secret = (name: string) => process.env[name] ?? fileSecrets[name];
/** A platform secret read at call time (env, else the secrets file as it is now). */
export const platformSecret = (name: string) => process.env[name] ?? readSecretsFile()[name] ?? '';

const pkgVersion = () => {
  try {
    return String(JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')).version ?? '');
  } catch {
    return '';
  }
};

// NAT-UPG2: who this backend is, on /healthz, so the desktop shell can tell a backend left running from an app that
// was replaced (an upgrade while it ran) from the app the shell would start itself (desktop/lib.mjs upgradeReasons).
/** The packager's build id (`<version>+<commit>.<UTC time>`, in the app folder's BUILD_ID), or null. */
export function readBuildId(root: string): string | null {
  try {
    const s = fs.readFileSync(path.join(root, 'BUILD_ID'), 'utf8').trim();
    return /^[0-9A-Za-z][0-9A-Za-z.+_:-]{0,119}$/.test(s) ? s : null;
  } catch {
    return null;
  }
}
/** A short hash of the app folder's real path (the open /healthz never shows the path, a user name in it). */
export function appRootId(root: string, platform: NodeJS.Platform = process.platform): string {
  let p = path.resolve(root);
  try {
    p = fs.realpathSync.native(root);
  } catch {}
  if (platform === 'win32') p = p.toLowerCase();
  return crypto.createHash('sha256').update(p).digest('hex').slice(0, 16);
}
/** The app folder's identity (device and inode): a drag-in replace puts a new folder at the same path. */
export function appRootStamp(root: string): string | null {
  try {
    const s = fs.statSync(root, { bigint: true });
    return `${s.dev}:${s.ino}`;
  } catch {
    return null;
  }
}
const BOOT_APP_STAMP = appRootStamp(REPO);
/** Was the app folder this server runs from replaced or removed since it started? */
export function appRootStale(root: string = REPO, boot: string | null = BOOT_APP_STAMP): boolean {
  return !!boot && appRootStamp(root) !== boot;
}

/**
 * Kriya One's engine (server/one.ts, Settings → Engine): the harness the user chose, kept in $UPA_HOME/.one/one.json
 * (the server's own file: a planted one is ignored). Read here, before anything reads the config, because the master
 * is built on it at start; a switch restarts the server. Elsewhere (KRIYA_MODE unset) it is null and the env decides.
 */
export function oneEngine(home = HOME): { id: 'claude' | 'codex' | 'agy' | 'local'; model: string; effort: string; service?: string } | null {
  if (process.env.KRIYA_MODE !== 'one') return null;
  try {
    const p = path.join(home, '.one', 'one.json');
    const s = fs.lstatSync(p);
    if (!s.isFile() || !trustedOwner(s)) return null;
    const e = JSON.parse(fs.readFileSync(p, 'utf8'))?.engine;
    if (!e || !['claude', 'codex', 'agy', 'local'].includes(e.id)) return null;
    // local: Claude Code on a local model, the llm service of Kriya One's registry it runs on (oneservices.ts).
    if (e.id === 'local' && (typeof e.service !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(e.service))) return null;
    return { id: e.id, model: typeof e.model === 'string' ? e.model : '', effort: typeof e.effort === 'string' ? e.effort : '', ...(e.id === 'local' ? { service: e.service } : {}) };
  } catch {
    return null;
  }
}
const engine = oneEngine();

export const LEGACY_ONE_COOKIE = 'kriya_one_auth';
/**
 * The sign-in cookie's name. Browsers don't tell ports apart for cookies, so a Kriya One names its cookie after its host
 * port (KRIYA_ONE_PORT, from the installer): kriya_one_auth_8810. The image's default UPA_COOKIE_NAME (kriya_one_auth)
 * counts as unset; any other name given is kept as it is.
 */
export function cookieName(env: NodeJS.ProcessEnv): string {
  const given = env.UPA_COOKIE_NAME ?? '';
  if (env.KRIYA_MODE !== 'one') return given || 'kriya_auth';
  if (given && given !== LEGACY_ONE_COOKIE) return given;
  const port = env.KRIYA_ONE_PORT ?? '';
  return /^\d{1,5}$/.test(port) ? `${LEGACY_ONE_COOKIE}_${port}` : LEGACY_ONE_COOKIE;
}

/** The assistant's Claude model when none is chosen: the setting, else the newest Opus (an alias: Claude Code resolves it). */
export function defaultClaudeModel(): string {
  return process.env.UPA_MASTER_MODEL ?? 'opus';
}

export const config = {
  // Which agent this is when the launchpad runs several (empty for a standalone upa).
  agentId: process.env.UPA_AGENT_ID ?? '',
  agentName: process.env.UPA_AGENT_NAME ?? '',
  // Kriya One (docs/kriya-one/): one agent in one container (or natively with KRIYA_RUNTIME=native), no launchpad.
  mode: (process.env.KRIYA_MODE === 'one' ? 'one' : 'multi') as 'one' | 'multi',
  runtime: RUNTIME_PATHS.runtime,
  appRoot: APP_ROOT,
  version: process.env.UPA_VERSION || pkgVersion(),
  build: process.env.UPA_BUILD_ID || readBuildId(REPO),
  appId: appRootId(REPO),
  host: process.env.UPA_HOST ?? '127.0.0.1',
  port: Number(process.env.UPA_PORT ?? 7800),
  // The canvas origin (canvasorigin.ts): canvas pages and tool apps on a port of their own, UPA_CANVAS_PORT (default the
  // panel's port + 100; the launchpad publishes agent port + 100 the same way). The panel finds it at its own port +
  // (canvas port − port), or at UPA_CANVAS_URL (an origin, for a proxy that serves it under another name). 0: off.
  canvasPort: process.env.UPA_CANVAS_PORT === '0' ? 0 : Number(process.env.UPA_CANVAS_PORT || Number(process.env.UPA_PORT ?? 7800) + 100),
  canvasUrl: (process.env.UPA_CANVAS_URL ?? '').replace(/\/+$/, ''),
  // No default: unset or empty turns the login off, which main.ts allows only on a loopback address.
  password: secret('UPA_PASSWORD') ?? '',
  // Agents on one host share cookies across ports, so each gets its own cookie name: two Kriya Ones on localhost (8810
  // and 8811) would otherwise sign each other out (cookieName).
  cookieName: cookieName(process.env),
  // The name before 0.4.8 (kriya_one_auth): still read, so an upgrade doesn't sign anyone out (http.ts viewer).
  legacyCookieName: cookieName(process.env) === LEGACY_ONE_COOKIE ? '' : process.env.KRIYA_MODE === 'one' ? LEGACY_ONE_COOKIE : '',
  brand: process.env.UPA_BRAND ?? 'kriya',
  brandDir: process.env.UPA_BRAND_DIR ?? '',
  // Which builtin tools (repo tools/) load: 'all' or a list of slugs. Tools in UPA_HOME/tools always load.
  tools: !process.env.UPA_TOOLS || process.env.UPA_TOOLS.trim() === 'all' ? ('all' as const) : list(process.env.UPA_TOOLS, ','),
  // Folders the master may work in besides UPA_HOME (colon-separated on POSIX, semicolon-separated on Windows).
  // L14: in native mode, scope to the instance's own folders (agent root + shared folder), never the entire $HOME.
  addDirs: process.env.UPA_ADD_DIRS !== undefined
    ? splitPathList(process.env.UPA_ADD_DIRS).map((p) => path.resolve(p))
    : RUNTIME_PATHS.runtime === 'native'
      ? [RUNTIME_PATHS.agentRoot, ...(RUNTIME_PATHS.sharedRoot ? [RUNTIME_PATHS.sharedRoot] : [])]
      : [os.homedir()],
  // Names of server environment variables passed on to every tool's MCP server.
  toolEnv: list(process.env.UPA_TOOL_ENV, ','),
  masterModel: (engine?.id === 'claude' && engine.model) || defaultClaudeModel(),
  masterEffort: engine?.effort || (process.env.UPA_MASTER_EFFORT ?? 'medium'),
  // The harness the whole agent runs on (item 46, docs/HARNESSES.md): its master, and its workers by default. For
  // local, codex and agy, the model is UPA_MASTER_HARNESS_MODEL (local: on the llm service UPA_MASTER_LLM_SERVICE).
  masterHarness: (engine?.id ?? (['claude', 'codex', 'agy', 'local'].includes(process.env.UPA_MASTER_HARNESS ?? '') ? process.env.UPA_MASTER_HARNESS : 'claude')) as 'claude' | 'codex' | 'agy' | 'local',
  masterHarnessModel: engine ? (engine.id === 'claude' ? '' : engine.model) : (process.env.UPA_MASTER_HARNESS_MODEL ?? ''),
  masterLlmService: engine?.id === 'local' ? engine.service ?? '' : (process.env.UPA_MASTER_LLM_SERVICE ?? ''),
  workerModel: process.env.UPA_WORKER_MODEL ?? 'sonnet',
  workerEffort: process.env.UPA_WORKER_EFFORT ?? 'medium',
  claudeBin: process.env.UPA_CLAUDE_BIN ?? 'claude',
  // Codex workers (docs/HARNESSES.md): the CLI (installed on first use when it's the bare name) and its sign-in folder.
  codexBin: process.env.UPA_CODEX_BIN ?? 'codex',
  codexAuthDir: process.env.UPA_CODEX_AUTH_DIR ?? path.join(os.homedir(), '.codex'),
  // Antigravity sessions (agyproto.ts): the CLI (installed on first use when it's the bare name) and the home whose
  // ~/.gemini holds its sign-in and conversations (each session runs agy with a HOME of its own linked to it).
  agyBin: process.env.UPA_AGY_BIN ?? 'agy',
  // EN1: OpenCode (open-source engines, ossengines.ts): not in the image, downloaded on demand (engineinstall.ts).
  opencodeBin: process.env.UPA_OPENCODE_BIN ?? 'opencode',
  // EN1: Pi and Qwen Code (piproto.ts, qwenproto.ts), downloaded on demand like OpenCode.
  piBin: process.env.UPA_PI_BIN ?? 'pi',
  qwenBin: process.env.UPA_QWEN_BIN ?? 'qwen',
  agyHome: process.env.UPA_AGY_HOME ?? os.homedir(),
  tmuxSocket: process.env.UPA_TMUX_SOCKET ?? 'upa',
  // Extra folders the UI may read files from (colon-separated on POSIX, semicolon-separated on Windows), besides UPA_HOME, tools and worker folders.
  fileRoots: process.env.UPA_FILE_ROOTS !== undefined
    ? splitPathList(process.env.UPA_FILE_ROOTS).map((p) => path.resolve(p))
    : RUNTIME_PATHS.runtime === 'native' && RUNTIME_PATHS.sharedRoot
      ? [RUNTIME_PATHS.sharedRoot]
      : [],
  // The shared folder (/shared in a container, ~/Kriya/<name>/shared in native mode).
  sharedDir: RUNTIME_PATHS.sharedRoot,
  // Public base URL of this server (e.g. a Tailscale Funnel) for tools that must hand out public links.
  publicBaseUrl: process.env.UPA_PUBLIC_BASE_URL ?? '',
  workerNudges: 2,
  // Speech services when there is no services file (services.ts): a speech-to-text (ASR) and a text-to-speech (TTS)
  // server. No default: unset means voice is off.
  asrUrl: (process.env.UPA_ASR_URL ?? '').replace(/\/$/, ''),
  ttsUrl: (process.env.UPA_TTS_URL ?? '').replace(/\/$/, ''),
  ttsVoice: process.env.UPA_TTS_VOICE ?? '',
  // Kriya One's voice in the browser (server/one.ts sets it): the models the panel runs itself, or null (the servers / native).
  browserVoice: null as null | { asr: string; tts: string; ttsVoice: string; device: string; language: string; autoStop: boolean; handsFree: boolean },
  // V2 Native background voice service (server/one.ts sets it in native mode; always null in container mode).
  nativeVoice: null as null | NativeVoiceConfig,
  // Shared host voice engine directory (~/Kriya/engine, never bundled in core installers).
  voiceEngineDir: resolveVoiceEngineDir(),
  // Kriya One on "Voice servers" with the browser fallback on (0.4.7, U11; server/one.ts): the browser settings a panel
  // uses for the half whose server is down (/api/voice/status → fallback), else null (the plain agents: no fallback).
  voiceFallback: null as null | { asr: string; tts: string; ttsVoice: string; device: string; language: string; autoStop: boolean; handsFree: boolean },
  // The longest single voice take, in seconds (every client stops and sends it there): 20 minutes by default.
  voiceMaxTakeS: Math.min(14_400, Math.max(10, Number(process.env.UPA_VOICE_MAX_TAKE_S) || 1200)),
  // Safety net for a misread screen (screen.ts unstick): "working" on a screen unchanged this long after the Stop hook is idle.
  staleBusyMs: Math.max(1000, Number(process.env.UPA_STALE_BUSY_MS) || 120_000),
  // Where the UI can be opened over HTTPS (needed for the microphone off localhost), e.g. the tailnet URL.
  httpsUrl: process.env.UPA_HTTPS_URL ?? '',
};

export const apiUrl = () => `http://127.0.0.1:${config.port}`;

export const paths = {
  appRoot: APP_ROOT,
  home: HOME,
  shared: RUNTIME_PATHS.sharedRoot,
  master: path.join(HOME, 'master'),
  memory: path.join(HOME, 'master', 'memory'),
  workflows: path.join(HOME, 'master', 'workflows'),
  // Skills (skills.ts): one folder per skill with SKILL.md, and the plugin folder every Claude Code session loads them from.
  skills: path.join(HOME, 'skills'),
  skillsPlugin: path.join(HOME, 'skills-plugin'),
  canvas: path.join(HOME, 'canvas'),
  userTools: path.join(HOME, 'tools'),
  repoTools: path.join(APP_ROOT, 'tools'),
  workspaces: path.join(HOME, 'workspaces'),
  uploads: path.join(HOME, 'uploads'),
  public: path.join(HOME, 'public'),
  state: path.join(HOME, 'state'),
  stateFile: path.join(HOME, 'state', 'state.json'),
  chatFile: path.join(HOME, 'state', 'chat.jsonl'),
  secrets: path.join(HOME, 'state', 'secrets.env'),
  sessions: path.join(HOME, 'state', 'sessions'),
  logs: path.join(HOME, 'state', 'logs'),
  session: (name: string) => path.join(HOME, 'state', 'sessions', name),
  // An engine sign-in probe's working folder (agy / Codex): a session's state and HOME sit under state/ (the engine plan
  // binds them), but its cwd is a work folder, and the guard refuses any cwd inside state/ (a blocked secret path).
  probeCwd: (engine: string) => path.join(HOME, 'workspaces', '.probe', engine),
  hook: path.join(APP_ROOT, 'bin', 'upa-hook'),
  hookMjs: path.join(APP_ROOT, 'bin', 'upa-hook.mjs'),
  guardHook: path.join(APP_ROOT, 'bin', 'upa-guard-hook.mjs'),
  nativeShell: path.join(APP_ROOT, 'bin', 'kriya-native-shell.mjs'),
  // NAT-SEC4: the same guarded shell under the name engines accept for SHELL / CLAUDE_CODE_SHELL (a bash).
  nativeShellBash: path.join(APP_ROOT, 'bin', 'guard-shell', 'bash'),
  // JAIL2: the upa MCP server over stdio for Antigravity (its token from the environment, not a file).
  mcpStdio: path.join(APP_ROOT, 'bin', 'upa-mcp-stdio.mjs'),
  // NAT-TD1: a Kriya tool's MCP server for an engine in the guard, relayed to the server that runs it (toolbroker.ts).
  toolRelay: path.join(APP_ROOT, 'bin', 'kriya-tool-relay.mjs'),
  // TL1: a tool the user added, restarted when reload_tools took in a change (tools.ts mcpServersFor).
  toolRun: path.join(APP_ROOT, 'bin', 'kriya-tool-run.mjs'),
  web: path.join(APP_ROOT, 'web'),
};
