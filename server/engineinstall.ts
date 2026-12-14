import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AGY_HOST_DOWNLOADS, AGY_VERSION, installLines } from './agyproto.ts';
import { CLAUDE_CODE_VERSION, compareVersions, parseVersion } from './claudecode.ts';
import { CODEX_PACKAGE, CODEX_VERSION } from './codexproto.ts';
import { config, paths } from './config.ts';
import { classifyDownloadError, downloads, type DownloadItem } from './downloads.ts';
import { OPENCODE_NPM, OPENCODE_PACKAGE, OPENCODE_SIZE, OPENCODE_VERSION } from './opencodeproto.ts';
import { PI_NPM, PI_PACKAGE, PI_SIZE, PI_VERSION } from './piproto.ts';
import { QWEN_NPM, QWEN_PACKAGE, QWEN_PRUNE, QWEN_SIZE, QWEN_VERSION } from './qwenproto.ts';
import { isNative as isNativeRuntimeMode, kriyaBinDir, kriyaCliPrefix } from './runtime.ts';
import { scrubbedEnv, sessionPath } from './safeenv.ts';

// The engines' CLIs that Kriya One does not ship (0.4.8-rc.3, docs/kriya-one/ENGINE-CLIS.md). Claude Code
// (@anthropic-ai/claude-code) and Google's Antigravity CLI (agy) are proprietary: they are not redistributed in the
// image. Kriya One installs them, at the versions it is tested with, into the data volume the first time they are
// needed: when the engine is picked in setup or opened in Settings → Engines (its sign-in box shows the install and
// its progress, with Retry), and at start for the engine the assistant runs on and any engine signed in before (an
// install upgraded from 0.4.7/0.4.8-rc.2, whose image had them). The sign-ins are in the home volume already
// (~/.claude, ~/.gemini) and are not touched.
//   claude  npm install -g @anthropic-ai/claude-code@<CLAUDE_CODE_VERSION>   → $NPM_CONFIG_PREFIX (~/.npm-global)
//   agy     Google's official download (the installer's tar.gz, pinned, sha512-checked: agyproto.ts) → ~/.local/bin
//   codex   Apache-2.0, in the image (/usr/local/bin/codex); installed like claude only when it is missing.
//   opencode  MIT, not in the image (EN1): npm install -g @opencode/cli@<OPENCODE_VERSION> (V2) (its native package for this
//           machine comes with it) only when the user presses Download (Settings → Engines → Open source); Uninstall
//           removes it. Never installed at start by itself (ensureAtStart leaves it out).
//   pi      MIT, likewise (EN1): npm install -g @earendil-works/pi-coding-agent@<PI_VERSION> (piproto.ts).
//   qwen    Apache-2.0, likewise (EN1): npm install -g --omit=optional @qwen-code/qwen-code@<QWEN_VERSION> (qwenproto.ts):
//           one bundled package; its optional Bun / sharp / node-pty / clipboard packages serve only its TUI.
// Everything runs as the session user (`agent`, whose home is the volume /home/agent). Offline: a clear message, and
// the install is tried again at the next start or on Retry. A newer Kriya One with a newer pin updates the CLI at its
// first start (an older one installed here is replaced; a newer one is kept). Nothing is downloaded outside Kriya One.

const isNative = (env: NodeJS.ProcessEnv = process.env) => (env.KRIYA_RUNTIME !== undefined ? isNativeRuntimeMode(env) : config.runtime === 'native');

/**
 * Installs happen in an installed Kriya One (KRIYA_RUNTIME=native), or with UPA_ENGINE_INSTALL=1; UPA_ENGINE_INSTALL=0 turns them off. Off (tests, a dev server):
 * the engines behave as before this module (their CLI is whatever is on the PATH), and nothing here is shown.
 */
export const enabled = () => (process.env.UPA_ENGINE_INSTALL ?? (isNative() ? '1' : '0')) === '1';

export type CliId = 'claude' | 'codex' | 'agy' | 'opencode' | 'pi' | 'qwen';
export const CLIS: CliId[] = ['claude', 'codex', 'agy', 'opencode', 'pi', 'qwen'];
/** The CLIs a user downloads and removes themself (Settings → Engines → Open source): never installed at start. */
export const ON_DEMAND: CliId[] = ['opencode', 'pi', 'qwen'];
export type CliState = 'installed' | 'missing' | 'installing' | 'failed' | 'offline' | 'outdated';
export type CliStatus = {
  id: CliId;
  label: string;
  state: CliState;
  /** The version found here (null: none, or it didn't answer). */
  version: string | null;
  /** The version Kriya One installs (its pin). */
  want: string;
  licence: string;
  /** Where it is (or will be) installed. */
  bin: string;
  /** While installing: what it does now ("Downloading …", npm's last fetch), and since when. */
  progress: string | null;
  startedAt: string | null;
  error: string | null;
  attempts: number;
  /** NAT-PROG1: live structured download progress (bytes, %, speed, ETA, classified failure). */
  download?: DownloadItem | null;
};

const MB = 1024 * 1024;
const EST_DOWNLOAD_BYTES: Record<CliId, number> = {
  agy: 290 * MB,
  claude: 35 * MB,
  codex: 45 * MB,
  opencode: OPENCODE_SIZE.downloadMb * MB,
  pi: PI_SIZE.downloadMb * MB,
  qwen: QWEN_SIZE.downloadMb * MB,
};
const dlId = (id: CliId) => `engine:${id}`;
const retryPath = (id: CliId) => (ON_DEMAND.includes(id) ? `/api/one/oss/harness/${id}/install` : `/api/one/engine/${id}/install`);

function agyDownloadUrl(): string | null {
  const osKey = process.platform === 'darwin' ? 'darwin' : process.platform === 'linux' ? 'linux' : null;
  const archKey = process.arch === 'arm64' ? 'arm64' : process.arch === 'x64' ? 'amd64' : null;
  if (!osKey || !archKey) return null;
  return AGY_HOST_DOWNLOADS[`${osKey}/${archKey}` as keyof typeof AGY_HOST_DOWNLOADS]?.url ?? null;
}

async function probeContentLength(url: string, fetcher: typeof fetch): Promise<number | null> {
  try {
    const r = await fetcher(url, { method: 'HEAD', signal: AbortSignal.timeout(8_000), redirect: 'follow' });
    const n = Number(r.headers.get('content-length') || 0);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

type Spec = {
  label: string;
  want: string;
  licence: string;
  /** The host a download needs (the offline check). */
  host: string;
  /** Where an install puts the binary. */
  target: () => string;
  /** The shell lines that install it (as the session user). */
  script: () => string;
};

const home = (platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env) =>
  (platform === 'win32' ? env.USERPROFILE || env.HOME : env.HOME) || os.homedir();
/**
 * L18: In native mode, install Kriya-managed CLIs into a Kriya-owned prefix (~/Kriya/cli) so Kriya never clobbers the
 * user's own global ~/.npm-global or %APPDATA%\npm installations. Container mode keeps ~/.npm-global.
 */
export const npmPrefix = (platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env) => {
  if (env.NPM_CONFIG_PREFIX) return env.NPM_CONFIG_PREFIX;
  if (isNative(env)) return kriyaCliPrefix(env, platform);
  const win = platform === 'win32';
  const pm = win ? path.win32 : path;
  return win ? (env.APPDATA ? pm.join(env.APPDATA, 'npm') : pm.join(home(platform, env), '.npm-global')) : pm.join(home(platform, env), '.npm-global');
};
/** L18: Where Kriya installs agy in native mode (~/Kriya/bin) vs container mode (~/.local/bin). */
export const agyBinDir = (platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env) => {
  const pm = platform === 'win32' ? path.win32 : path;
  return isNative(env) ? kriyaBinDir(env, platform) : pm.join(home(platform, env), '.local', 'bin');
};
const npmBinTarget = (name: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env) => {
  const win = platform === 'win32';
  const pm = win ? path.win32 : path;
  return win ? pm.join(npmPrefix(platform, env), `${name}.cmd`) : pm.join(npmPrefix(platform, env), 'bin', name);
};
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const npm = (pkg: string) => `npm install -g --no-audit --no-fund --loglevel http --prefix ${q(npmPrefix())} ${q(pkg)}`;
const hasPathSep = (b: string, platform: NodeJS.Platform = process.platform) => b.includes('/') || (platform === 'win32' && b.includes('\\'));
const quoteWinCmd = (file: string, args: string[]) =>
  `"${file}"${args.map((a) => (/[\s"&|<>^()]/.test(a) ? ` "${a.replace(/"/g, '""')}"` : ` ${a}`)).join('')}`;

export const SPECS: Record<CliId, Spec> = {
  claude: {
    label: 'Claude Code',
    want: CLAUDE_CODE_VERSION,
    licence: "proprietary (Anthropic's terms): not in the image, installed from npm on first use",
    host: 'registry.npmjs.org',
    target: () => npmBinTarget('claude'),
    script: () => `echo "Downloading Claude Code ${CLAUDE_CODE_VERSION} from npm…"\n${npm(`@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}`)}`,
  },
  codex: {
    label: 'Codex',
    want: CODEX_VERSION,
    licence: 'Apache-2.0: in the image',
    host: 'registry.npmjs.org',
    target: () => npmBinTarget('codex'),
    script: () => `echo "Downloading Codex ${CODEX_VERSION} from npm…"\n${npm(CODEX_PACKAGE)}`,
  },
  opencode: {
    label: 'OpenCode',
    want: OPENCODE_VERSION,
    licence: `MIT: not in the image, downloaded when you ask (about ${OPENCODE_SIZE.downloadMb} MB, ${OPENCODE_SIZE.installedMb} MB installed)`,
    host: 'registry.npmjs.org',
    target: () => npmBinTarget('opencode'),
    // Its postinstall links the native binary for this machine into bin/ (allowed by name: npm 11 asks); npm also
    // fetches the other libc's native package, which nothing uses: removed (≈ 245 MB).
    script: () => {
      const dir = `${npmPrefix()}/lib/node_modules/${OPENCODE_NPM}`;
      return `echo "Downloading OpenCode ${OPENCODE_VERSION} from npm…"\n${npm(OPENCODE_PACKAGE).replace('npm install -g ', `npm install -g --allow-scripts=${OPENCODE_NPM} `)}\nfor d in ${q(dir)}/node_modules/@opencode/cli-*; do [ -d "$d" ] && ! [ "$d/bin/opencode" -ef ${q(dir)}/bin/opencode.exe ] && rm -rf "$d"; done; true`;
    },
  },
  pi: {
    label: 'Pi',
    want: PI_VERSION,
    licence: `MIT: not in the image, downloaded when you ask (about ${PI_SIZE.downloadMb} MB, ${PI_SIZE.installedMb} MB installed)`,
    host: 'registry.npmjs.org',
    target: () => npmBinTarget('pi'),
    script: () => `echo "Downloading Pi ${PI_VERSION} from npm…"\n${npm(PI_PACKAGE)}`,
  },
  qwen: {
    label: 'Qwen Code',
    want: QWEN_VERSION,
    licence: `Apache-2.0: not in the image, downloaded when you ask (about ${QWEN_SIZE.downloadMb} MB, ${QWEN_SIZE.installedMb} MB installed)`,
    host: 'registry.npmjs.org',
    target: () => npmBinTarget('qwen'),
    // Its optional native packages (Bun ≈ 103 MB, sharp and its libvips, clipboard, node-pty, audio capture) are for the
    // interactive TUI; headless runs don't use them (shell commands fall back to child_process). npm 11 ignores
    // --omit=optional on a global install, so they are removed after it (295 MB → 164 MB installed).
    script: () => {
      const nm = `${npmPrefix()}/lib/node_modules/${QWEN_NPM}/node_modules`;
      return `echo "Downloading Qwen Code ${QWEN_VERSION} from npm…"\n${npm(QWEN_PACKAGE).replace('npm install -g ', 'npm install -g --omit=optional ')}\ncd ${q(nm)} 2>/dev/null && rm -rf ${QWEN_PRUNE.join(' ')}; true`;
    },
  },
  agy: {
    label: 'Antigravity CLI',
    want: AGY_VERSION,
    licence: "proprietary (Google's terms): not in the image, installed from Google's download on first use",
    host: 'storage.googleapis.com',
    target: () => path.join(agyBinDir(), 'agy'),
    script: () => `echo "Downloading the Antigravity CLI ${AGY_VERSION} from Google…"\n${installLines(agyBinDir())}\necho "Checked against its sha512 and installed."`,
  },
};

const configured = (id: CliId) => (id === 'claude' ? config.claudeBin : id === 'codex' ? config.codexBin : id === 'opencode' ? config.opencodeBin : id === 'pi' ? config.piBin : id === 'qwen' ? config.qwenBin : config.agyBin);

const executable = (f: string, platform: NodeJS.Platform = process.platform) => {
  try {
    fs.accessSync(f, platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
    return fs.statSync(f).isFile();
  } catch {
    return false;
  }
};

/** The session's PATH plus standard native & user CLI install folders (macOS, Linux, Windows). */
export function searchPath(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, execPath = process.execPath): string[] {
  const win = platform === 'win32';
  const pm = win ? path.win32 : path;
  const delim = win ? ';' : path.delimiter;
  const h = home(platform, env);
  const prefix = npmPrefix(platform, env);
  const kBin = kriyaBinDir(env, platform);
  const kCli = kriyaCliPrefix(env, platform);
  const base = (env === process.env && platform === process.platform ? sessionPath() : sessionPath(env, platform)).split(delim);
  const nodeDir = execPath ? pm.dirname(execPath) : '';
  // L18: Search Kriya-owned bin dirs (~/Kriya/bin, ~/Kriya/cli) first in native mode, then fall back to user/system dirs.
  const kriyaDirs = isNative(env) ? (win ? [kBin, kCli] : [kBin, pm.join(kCli, 'bin')]) : [];
  const extra = win
    ? [
        ...kriyaDirs,
        prefix,
        pm.join(h, '.local', 'bin'),
        pm.join(h, '.npm-global'),
        pm.join(h, '.npm-global', 'bin'),
        pm.join(h, '.claude', 'local'),
        ...(env.APPDATA ? [pm.join(env.APPDATA, 'npm')] : []),
        nodeDir,
      ]
    : [
        ...kriyaDirs,
        pm.join(prefix, 'bin'),
        pm.join(h, '.local', 'bin'),
        pm.join(h, '.npm-global', 'bin'),
        pm.join(h, '.claude', 'local'),
        nodeDir,
        '/opt/homebrew/bin',
        '/usr/local/bin',
      ];
  return [...new Set([...kriyaDirs, ...base, ...extra])].filter(Boolean);
}

/** Find `npm` / `npm.cmd` next to `process.execPath` first (bundled Node 24), falling back to searchPath. */
export function resolveNpmBin(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  execPath = process.execPath,
  checkExec: (f: string) => boolean = (f) => executable(f, platform),
): string {
  const win = platform === 'win32';
  const pm = win ? path.win32 : path;
  const names = win ? ['npm.cmd', 'npm.exe', 'npm'] : ['npm'];
  const nodeDir = execPath ? pm.dirname(execPath) : '';
  if (nodeDir) {
    for (const n of names) {
      const cand = pm.join(nodeDir, n);
      if (checkExec(cand)) return cand;
    }
  }
  for (const d of searchPath(platform, env, execPath)) {
    for (const n of names) {
      const cand = pm.join(d, n);
      if (checkExec(cand)) return cand;
    }
  }
  return win ? 'npm.cmd' : 'npm';
}

/** The CLI's binary here: the configured path, or the bare name on the PATH; null when there is none. */
export function resolveBin(
  id: CliId,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  execPath = process.execPath,
  checkExec: (f: string) => boolean = (f) => executable(f, platform),
): string | null {
  const b = configured(id);
  const win = platform === 'win32';
  const pm = win ? path.win32 : path;
  const names = win && !/\.(exe|cmd|bat|com)$/i.test(b) ? [`${b}.cmd`, `${b}.exe`, `${b}.bat`, b] : [b];
  if (hasPathSep(b, platform)) {
    for (const n of names) if (checkExec(n)) return n;
    return null;
  }
  for (const d of searchPath(platform, env, execPath)) {
    for (const n of names) {
      const cand = pm.join(d, n);
      if (checkExec(cand)) return cand;
    }
  }
  return null;
}

const runAs = (cmd: string, args: string[], env: Record<string, string>) =>
  isNative() ? { file: cmd, args, env } : { file: cmd, args: args, env: env };

function enrichedPath(): string {
  const npmBin = resolveNpmBin();
  const npmDir = hasPathSep(npmBin) ? path.dirname(npmBin) : '';
  const nodeDir = path.dirname(process.execPath);
  const dirs = isNative() ? [npmDir, nodeDir, ...searchPath()] : [...searchPath(), npmDir, nodeDir];
  return [...new Set(dirs.filter(Boolean))].join(path.delimiter);
}

function spawnSpec(file: string, args: string[], opts: { env: Record<string, string>; cwd?: string; stdio: ['ignore', 'pipe', 'pipe'] | 'ignore' }) {
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(file)) {
    return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', quoteWinCmd(file, args)], {
      ...opts,
      windowsHide: true,
      windowsVerbatimArguments: true,
    });
  }
  return spawn(file, args, { ...opts, windowsHide: true });
}

// ---------------------------------------------------------------- state

const st = new Map<CliId, { state: CliState; version: string | null; progress: string | null; startedAt: string | null; error: string | null; attempts: number; checkedAt: number }>();
const running = new Map<CliId, Promise<CliStatus>>();
const listeners = new Set<(id: CliId, s: CliStatus) => void>();
export const onChange = (fn: (id: CliId, s: CliStatus) => void) => (listeners.add(fn), () => listeners.delete(fn));
const emit = (id: CliId) => {
  for (const fn of listeners) {
    try {
      fn(id, status(id));
    } catch {}
  }
};
const logFile = (id: CliId) => path.join(paths.home, '.one', 'engine-install', `${id}.log`);

function versionOf(bin: string): Promise<string | null> {
  return new Promise((resolve) => {
    const c = runAs(bin, ['--version'], { ...scrubbedEnv(), PATH: enrichedPath(), HOME: home(), DISABLE_AUTOUPDATER: '1', AGY_CLI_DISABLE_AUTO_UPDATE: 'true' });
    const p = spawnSpec(c.file, c.args, { env: c.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout!.on('data', (d) => (out += d));
    p.stderr!.on('data', (d) => (out += d));
    const t = setTimeout(() => p.kill('SIGKILL'), 20_000);
    p.on('error', () => (clearTimeout(t), resolve(null)));
    p.on('close', (code) => (clearTimeout(t), resolve(code === 0 ? parseVersion(out) : null)));
  });
}

/** What is installed now (asks the CLI its version at most once a minute, unless `fresh`). */
export async function check(id: CliId, fresh = false): Promise<CliStatus> {
  const cur = st.get(id);
  if (running.has(id) || (!fresh && cur && Date.now() - cur.checkedAt < 60_000)) return status(id);
  return probe(id);
}
/** Look now (install's own checks, while its run is in `running`). */
async function probe(id: CliId): Promise<CliStatus> {
  const cur = st.get(id);
  const bin = resolveBin(id);
  const version = bin ? await versionOf(bin) : null;
  const want = SPECS[id].want;
  const state: CliState = !bin ? (cur && ['failed', 'offline', 'installing'].includes(cur.state) ? cur.state : 'missing') : version && compareVersions(version, want) < 0 ? 'outdated' : 'installed';
  st.set(id, { ...(cur ?? { progress: null, startedAt: null, error: null, attempts: 0 }), state, version, checkedAt: Date.now(), ...(state === 'installed' ? { error: null, progress: null } : {}) });
  return status(id);
}

/** The last known state (no check). */
export function status(id: CliId): CliStatus {
  const s = st.get(id);
  const spec = SPECS[id];
  return {
    id,
    label: spec.label,
    state: s?.state ?? (resolveBin(id) ? 'installed' : 'missing'),
    version: s?.version ?? null,
    want: spec.want,
    licence: spec.licence,
    bin: resolveBin(id) ?? (hasPathSep(configured(id)) ? configured(id) : spec.target()),
    progress: s?.progress ?? null,
    startedAt: s?.startedAt ?? null,
    error: s?.error ?? null,
    attempts: s?.attempts ?? 0,
    download: downloads.get(dlId(id)),
  };
}

/** Is the internet (the download's host) reachable? Any HTTP answer is yes. */
export async function online(host: string, fetcher: typeof fetch = fetch): Promise<boolean> {
  return (await reachHost(host, fetcher)).ok;
}

async function reachHost(host: string, fetcher: typeof fetch = fetch): Promise<{ ok: boolean; error?: unknown }> {
  try {
    await fetcher(`https://${host}/`, { method: 'HEAD', signal: AbortSignal.timeout(10_000), redirect: 'manual' });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e };
  }
}

const set = (id: CliId, patch: Partial<NonNullable<ReturnType<typeof st.get>>>) => {
  st.set(id, { ...(st.get(id) ?? { state: 'missing', version: null, progress: null, startedAt: null, error: null, attempts: 0, checkedAt: 0 }), ...patch });
  emit(id);
};

/** Tests: the download check, pause between tries, and optional macOS Keychain check overrides. */
export const _test: {
  fetcher: typeof fetch;
  retryMs: number;
  tries: number;
  platform?: NodeJS.Platform;
  checkMacKeychain?: () => boolean;
} = { fetcher: fetch as typeof fetch, retryMs: 5_000, tries: 2 };

const WIN_NPM_SPECS: Partial<Record<CliId, { pkg: string; extra?: string[] }>> = {
  claude: { pkg: `@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}` },
  codex: { pkg: CODEX_PACKAGE },
  opencode: { pkg: OPENCODE_PACKAGE, extra: [`--allow-scripts=${OPENCODE_NPM}`] },
  pi: { pkg: PI_PACKAGE },
  qwen: { pkg: QWEN_PACKAGE, extra: ['--omit=optional'] },
};

function runScript(id: CliId, totalBytes: number): Promise<{ code: number; tail: string }> {
  fs.mkdirSync(path.dirname(logFile(id)), { recursive: true, mode: 0o700 });
  const log = fs.createWriteStream(logFile(id), { flags: 'a', mode: 0o600 });
  log.write(`\n[${new Date().toISOString()}] installing ${SPECS[id].label} ${SPECS[id].want}\n`);
  const agyTmp = id === 'agy' && process.platform !== 'win32' ? fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-agy-dl-')) : null;
  const env: Record<string, string> = {
    ...scrubbedEnv(),
    PATH: enrichedPath(),
    HOME: home(),
    NPM_CONFIG_PREFIX: npmPrefix(),
    DISABLE_AUTOUPDATER: '1',
    AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
    ...(agyTmp ? { AGY_DL_TMP: agyTmp } : {}),
  };
  const cwd = fs.existsSync(home()) ? home() : process.platform === 'win32' ? os.tmpdir() : '/';
  let fetchCount = 0;
  let agyPoll: NodeJS.Timeout | null = null;
  const stopPoll = () => {
    if (agyPoll) {
      clearInterval(agyPoll);
      agyPoll = null;
    }
    if (agyTmp) {
      try {
        fs.rmSync(agyTmp, { recursive: true, force: true });
      } catch {}
    }
  };
  if (agyTmp) {
    const tgz = path.join(agyTmp, 'agy.tgz');
    agyPoll = setInterval(() => {
      try {
        const size = fs.statSync(tgz).size;
        if (size > 0) downloads.progress(dlId(id), Math.min(size, totalBytes), totalBytes, `Downloading ${SPECS[id].label}…`);
      } catch {}
    }, 250);
    agyPoll.unref?.();
  }
  const onLine = (l: string) => {
    const f = /npm http fetch GET (\d+) (\S+)/.exec(l);
    const shown = f ? `Downloading ${decodeURIComponent(f[2]!.replace(/^https:\/\/[^/]+\//, '').replace(/\/-\/.*$/, ''))}` : /^npm (warn|notice)/i.test(l) ? null : l.slice(0, 200);
    if (f) {
      fetchCount++;
      const frac = Math.min(0.92, 1 - Math.exp(-fetchCount / 14));
      downloads.progress(dlId(id), Math.round(totalBytes * frac), totalBytes, shown ?? undefined);
    } else if (/sha512|unpack|extract|checked against/i.test(l)) {
      downloads.step(dlId(id), 'installing', l.slice(0, 120));
    }
    if (shown) set(id, { progress: shown });
  };
  if (process.platform === 'win32') {
    const winNpm = WIN_NPM_SPECS[id];
    if (!winNpm) {
      stopPoll();
      log.end('[unsupported on win32]\n');
      return Promise.resolve({ code: 1, tail: `${SPECS[id].label} has no automated Windows installer yet (Linux and macOS arm64/x64 builds are supported)` });
    }
    const npmBin = resolveNpmBin();
    const args = ['install', '-g', '--no-audit', '--no-fund', '--loglevel', 'http', '--prefix', npmPrefix(), ...(winNpm.extra ?? []), winNpm.pkg];
    return new Promise((resolve) => {
      const p = spawnSpec(npmBin, args, { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] });
      const lines: string[] = [];
      const take = (d: Buffer) => {
        log.write(d);
        for (const l of String(d).split(/\r?\n/).map((x) => x.trim()).filter(Boolean)) {
          lines.push(l);
          if (lines.length > 40) lines.shift();
          onLine(l);
        }
      };
      p.stdout!.on('data', take);
      p.stderr!.on('data', take);
      const t = setTimeout(() => p.kill('SIGKILL'), 15 * 60_000);
      p.on('error', (e) => (clearTimeout(t), stopPoll(), log.end(), resolve({ code: 127, tail: e.message })));
      p.on('close', (code) => {
        clearTimeout(t);
        stopPoll();
        if (code === 0 && id === 'qwen') {
          const nm = path.join(npmPrefix(), 'node_modules', QWEN_NPM, 'node_modules');
          for (const drop of QWEN_PRUNE) {
            try {
              fs.rmSync(path.join(nm, drop), { recursive: true, force: true });
            } catch {}
          }
        }
        log.end(`[exit ${code}]\n`);
        resolve({ code: code ?? 1, tail: lines.slice(-5).join('\n') });
      });
    });
  }
  const c = runAs('bash', ['-c', `set -o pipefail\n${SPECS[id].script()}`], env);
  return new Promise((resolve) => {
    const p = spawn(c.file, c.args, { env: c.env, cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    const lines: string[] = [];
    const take = (d: Buffer) => {
      log.write(d);
      for (const l of String(d).split('\n').map((x) => x.trim()).filter(Boolean)) {
        lines.push(l);
        if (lines.length > 40) lines.shift();
        onLine(l);
      }
    };
    p.stdout.on('data', take);
    p.stderr.on('data', take);
    const t = setTimeout(() => p.kill('SIGKILL'), 15 * 60_000);
    p.on('error', (e) => (clearTimeout(t), stopPoll(), log.end(), resolve({ code: 127, tail: e.message })));
    p.on('close', (code) => (clearTimeout(t), stopPoll(), log.end(`[exit ${code}]\n`), resolve({ code: code ?? 1, tail: lines.slice(-5).join('\n') })));
  });
}

/**
 * Install (or update) the CLI at its pinned version, unless that version (or newer) is here. One install per CLI at a
 * time: a second caller gets the same promise. Offline: state 'offline'. A failed try is tried once more.
 */
export function install(id: CliId, why = 'asked'): Promise<CliStatus> {
  if (!enabled()) return Promise.resolve(status(id));
  const cur = running.get(id);
  if (cur) return cur;
  const p = (async () => {
    const spec = SPECS[id];
    const before = await probe(id);
    if (before.state === 'installed') return before;
    if (hasPathSep(configured(id)) && !configured(id).startsWith(home())) {
      set(id, { state: 'failed', error: `${spec.label} is set to ${configured(id)}, which is not there (UPA_${id.toUpperCase()}_BIN): Kriya One installs it only in its own folder` });
      return status(id);
    }
    console.log(`kriya-one: installing ${spec.label} ${spec.want} (${why}) into ${spec.target()}`);
    let totalBytes = EST_DOWNLOAD_BYTES[id];
    downloads.start(dlId(id), {
      kind: 'engine',
      name: spec.label,
      bytesTotal: totalBytes,
      step: `Checking that ${spec.host} can be reached…`,
      retryTarget: retryPath(id),
    });
    set(id, { state: 'installing', progress: `Checking that ${spec.host} can be reached…`, startedAt: new Date().toISOString(), error: null, attempts: 0 });
    const reach = await reachHost(spec.host, _test.fetcher);
    if (!reach.ok) {
      const classified = classifyDownloadError(reach.error ?? `can't reach ${spec.host}`);
      const isTls = classified.reason === 'tls-proxy';
      const error = isTls
        ? `${spec.label} couldn't be downloaded from ${spec.host}: ${classified.title}. ${classified.hint}`
        : `This Kriya One can't reach ${spec.host}, so ${spec.label} can't be downloaded. Kriya One doesn't include ${spec.label} (it is ${spec.licence.split(' (')[0].split(':')[0]}): it installs it the first time it's needed. Connect this machine to the internet and press Retry (it is also tried again at the next start).`;
      console.error(`kriya-one: ${spec.label}: ${isTls ? 'TLS proxy error' : 'offline'} (${spec.host} unreachable)`);
      downloads.fail(dlId(id), isTls ? reach.error : `can't reach ${spec.host}`);
      set(id, { state: isTls ? 'failed' : 'offline', progress: null, error });
      return status(id);
    }
    if (id === 'agy') {
      const agyUrl = agyDownloadUrl();
      if (agyUrl) {
        const probed = await probeContentLength(agyUrl, _test.fetcher);
        if (probed) totalBytes = probed;
      }
    }
    let last = '';
    for (let attempt = 1; attempt <= _test.tries; attempt++) {
      const stepText = attempt > 1 ? `Trying again (${attempt}/${_test.tries})…` : `Downloading ${spec.label} ${spec.want}…`;
      downloads.step(dlId(id), 'downloading', stepText, { bytesDone: 0, bytesTotal: totalBytes });
      set(id, { state: 'installing', attempts: attempt, progress: stepText });
      const r = await runScript(id, totalBytes);
      const after = await probe(id);
      if (r.code === 0 && after.state === 'installed') {
        console.log(`kriya-one: ${spec.label} ${after.version} installed (${after.bin})`);
        downloads.done(dlId(id));
        set(id, { state: 'installed', progress: null, error: null });
        return status(id);
      }
      last = r.code === 0 ? `the install finished but ${spec.label} doesn't answer (${after.state})` : r.tail || `exit ${r.code}`;
      if (attempt < _test.tries) await new Promise((res) => setTimeout(res, _test.retryMs));
    }
    console.error(`kriya-one: ${spec.label}: install failed: ${last.split('\n').pop()}`);
    downloads.fail(dlId(id), last);
    set(id, { state: 'failed', progress: null, error: `${spec.label} ${spec.want} didn't install: ${last.slice(-400)}. Press Retry; the full log is in ${logFile(id).replace(paths.home, '~/Kriya/<name>/data')}.` });
    return status(id);
  })().finally(() => running.delete(id));
  running.set(id, p);
  return p;
}

/** Ensure the CLI is installed when auto-install is enabled (checks fresh if missing, then installs if needed). */
export async function ensure(id: CliId, why = 'needed'): Promise<CliStatus> {
  const cur = await check(id, !resolveBin(id));
  if (cur.state === 'installed' || cur.state === 'outdated' || !enabled()) return cur;
  return install(id, why);
}

/** The CLI an engine runs on: Claude Code for claude and local (Claude Code on a local model). */
export const cliFor = (engine: string): CliId | null => (engine === 'claude' || engine === 'local' ? 'claude' : engine === 'codex' ? 'codex' : engine === 'agy' ? 'agy' : null);

export const CLAUDE_KEYCHAIN_SERVICE = 'Claude Code-credentials';
const KEYCHAIN_CACHE_TTL_MS = 1_500;
let claudeKeychainCache: { at: number; ok: boolean } | null = null;

/**
 * Metadata-only macOS Keychain check for Claude Code's OAuth item ("Claude Code-credentials").
 * NEVER passes `-w`, so the secret is never read and macOS never pops a Keychain password prompt.
 */
function defaultCheckMacKeychain(): boolean {
  try {
    execFileSync('security', ['find-generic-password', '-s', CLAUDE_KEYCHAIN_SERVICE], {
      stdio: 'ignore',
      timeout: 2_000,
    });
    return true;
  } catch {
    return false;
  }
}

function isCustomClaudeConfigDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): boolean {
  const cfg = env.CLAUDE_CONFIG_DIR?.trim();
  if (!cfg) return false;
  let realHome = '';
  try {
    realHome = os.userInfo().homedir || '';
  } catch {
    realHome = home(platform, env);
  }
  if (!realHome) return true;
  return path.resolve(cfg) !== path.resolve(path.join(realHome, '.claude'));
}

/** Clear the short-lived macOS Keychain existence cache (called on sign-in start/code/cancel/logout). */
export function invalidateClaudeSignInCache(): void {
  claudeKeychainCache = null;
}

/**
 * Has Claude Code stored a login? Fast path: `~/.claude/.credentials.json` (Linux, Windows, Docker, or custom
 * `CLAUDE_CONFIG_DIR`). On macOS with the default config dir, also checks Keychain metadata existence for service
 * "Claude Code-credentials" (no `-w` secret read), cached briefly (1.5s) unless `fresh` is true.
 */
export function hasClaudeCredentials(opts: { fresh?: boolean; platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv } = {}): boolean {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? _test.platform ?? process.platform;
  const dir = env.CLAUDE_CONFIG_DIR || path.join(home(platform, env), '.claude');
  try {
    if (fs.statSync(path.join(dir, '.credentials.json')).size > 0) return true;
  } catch {
    // file absent: fall through to macOS Keychain check when applicable
  }
  if (platform !== 'darwin' || isCustomClaudeConfigDir(env, platform)) return false;
  const now = Date.now();
  const useCache = !opts.fresh && !opts.platform && !opts.env;
  if (useCache && claudeKeychainCache && now - claudeKeychainCache.at < KEYCHAIN_CACHE_TTL_MS) return claudeKeychainCache.ok;
  const ok = (_test.checkMacKeychain ?? defaultCheckMacKeychain)();
  if (useCache) claudeKeychainCache = { at: now, ok };
  return ok;
}

/** Was this CLI signed in here before (its own store in the home volume: never read, only looked for)? */
export function signedInBefore(id: CliId): boolean {
  const has = (p: string) => {
    try {
      return fs.statSync(p).size > 0;
    } catch {
      return false;
    }
  };
  if (id === 'claude') return hasClaudeCredentials();
  if (id === 'codex') return has(path.join(config.codexAuthDir, 'auth.json'));
  if (id === 'opencode' || id === 'pi' || id === 'qwen') return false;
  // agy keeps its sign-in and conversations in ~/.gemini/antigravity-cli (its file storage in a container): anything
  // in it says agy ran here (a turn creates the folder empty).
  try {
    return fs.readdirSync(path.join(config.agyHome, '.gemini', 'antigravity-cli')).length > 0;
  } catch {
    return false;
  }
}

/**
 * At start (Kriya One, before the master): the CLIs to have here are the running engine's, the engines workers use by
 * default, and every engine signed in before. Missing or older than the pin → installed now (the master waits for
 * its own engine's, at most `waitMs`). The rest is left until it is picked.
 */
export async function ensureAtStart(o: { engine: string; workerEngines: string[]; waitMs?: number }): Promise<void> {
  if (!enabled()) return;
  const want = new Set<CliId>();
  const own = cliFor(o.engine);
  if (own) want.add(own);
  for (const e of o.workerEngines) if (cliFor(e)) want.add(cliFor(e)!);
  for (const id of CLIS) if (signedInBefore(id)) want.add(id);
  for (const id of ON_DEMAND) want.delete(id);
  const jobs = [...want].map(async (id) => {
    const s = await check(id, true);
    if (s.state === 'installed') return s;
    return install(id, s.state === 'outdated' ? `update from ${s.version}` : 'at start');
  });
  const mine = own ? jobs[[...want].indexOf(own)] : null;
  if (!mine) return;
  let t: NodeJS.Timeout | undefined;
  await Promise.race([mine, new Promise((r) => (t = setTimeout(r, o.waitMs ?? 10 * 60_000)))]);
  clearTimeout(t);
}

/**
 * Uninstall an on-demand CLI (OpenCode): `npm uninstall -g` from the home volume, as the session user. The engines
 * that use it stay (they show "harness not installed" with Download until it is back).
 */
export async function uninstall(id: CliId): Promise<CliStatus> {
  if (!ON_DEMAND.includes(id)) throw new Error(`${SPECS[id].label} comes with Kriya One: it is not uninstalled here`);
  if (running.has(id)) throw new Error(`${SPECS[id].label} is being installed: wait for it to finish`);
  const pkg = id === 'opencode' ? OPENCODE_NPM : id === 'pi' ? PI_NPM : id === 'qwen' ? QWEN_NPM : id;
  const env = { ...scrubbedEnv(), PATH: enrichedPath(), HOME: home(), NPM_CONFIG_PREFIX: npmPrefix() };
  const cwd = fs.existsSync(home()) ? home() : process.platform === 'win32' ? os.tmpdir() : '/';
  await new Promise<void>((resolve) => {
    const p =
      process.platform === 'win32'
        ? spawnSpec(resolveNpmBin(), ['uninstall', '-g', '--no-audit', '--no-fund', '--prefix', npmPrefix(), pkg], { env, cwd, stdio: 'ignore' })
        : (() => {
            const c = runAs('bash', ['-c', `npm uninstall -g --no-audit --no-fund --prefix ${q(npmPrefix())} ${q(pkg)}`], env);
            return spawn(c.file, c.args, { env: c.env, cwd, stdio: 'ignore' });
          })();
    const t = setTimeout(() => p.kill('SIGKILL'), 5 * 60_000);
    p.on('error', () => (clearTimeout(t), resolve()));
    p.on('close', () => (clearTimeout(t), resolve()));
  });
  st.delete(id);
  const s = await probe(id);
  emit(id);
  console.log(`kriya-one: ${SPECS[id].label} uninstalled (${s.state})`);
  return s;
}

let retryTimer: NodeJS.Timeout | null = null;
/** Offline or failed at start: try again every 10 minutes while the state stays so (the first that works stops it). */
export function retryLater(ids: CliId[], every = 10 * 60_000): void {
  if (retryTimer || !enabled()) return;
  retryTimer = setInterval(() => {
    const left = ids.filter((id) => ['offline', 'failed', 'missing'].includes(status(id).state));
    if (!left.length) return void (clearInterval(retryTimer!), (retryTimer = null));
    for (const id of left) void install(id, 'retry');
  }, every);
  retryTimer.unref?.();
}
