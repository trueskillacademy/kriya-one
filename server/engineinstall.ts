import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AGY_AUTH_ENV, AGY_HOST_DOWNLOADS, AGY_VERSION, agyLatestLines, installLines } from './agyproto.ts';
import { CLAUDE_CODE_VERSION, compareVersions, parseVersion } from './claudecode.ts';
import { CODEX_PACKAGE, CODEX_VERSION } from './codexproto.ts';
import { fetchLatest, FLOORS, FOLLOW_LATEST, NPM_PACKAGES, type Latest, type LatestId } from './enginelatest.ts';
import { config, paths } from './config.ts';
import { downloads, type DownloadItem } from './downloads.ts';
import { OPENCODE_NPM, OPENCODE_PACKAGE, OPENCODE_SIZE, OPENCODE_VERSION } from './opencodeproto.ts';
import { PI_NPM, PI_PACKAGE, PI_SIZE, PI_VERSION } from './piproto.ts';
import { QWEN_NPM, QWEN_PACKAGE, QWEN_PRUNE, QWEN_SIZE, QWEN_VERSION } from './qwenproto.ts';
import { isNative as isNativeRuntimeMode, kriyaBinDir, kriyaCliPrefix, kriyaNpmPrefixDir } from './runtime.ts';
import { scrubbedEnv, sessionPath } from './safeenv.ts';
import { isTlsTrustError, tlsTrustText } from './systemca.ts';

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
  /** The version Kriya One installs: the vendor's latest when known (NAT-AGY-VER1), else its floor / pin. */
  want: string;
  /** NAT-AGY-VER1: the oldest version Kriya runs (below it: outdated). */
  floor: string;
  /** NAT-AGY-VER1: the vendor's latest, when Kriya has asked its channel. */
  latest: string | null;
  /** NAT-AGY-VER1: what the last update did when it was not plain (a new version rolled back, a copy restored). */
  note: string | null;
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

// NAT-PROG1: what a download is expected to weigh, for the progress bar (agy's archive size is asked of its host).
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

/** The agy archive this install downloads: the vendor's latest (NAT-AGY-VER1), else the pin for this computer. */
function agyDownloadUrl(latest?: Latest): string | null {
  if (latest?.url) return latest.url;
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
  /** The pin (on-demand engines), or the floor of an engine that follows the latest (NAT-AGY-VER1). */
  want: string;
  licence: string;
  /** The host a download needs (the offline check). */
  host: string;
  /** Where an install puts the binary. */
  target: () => string;
  /** The shell lines that install it (as the session user): the vendor's latest when `latest` is given. */
  script: (latest?: Latest) => string;
};

const home = (platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env) =>
  (platform === 'win32' ? env.USERPROFILE || env.HOME : env.HOME) || os.homedir();
/**
 * L18: In native mode, install Kriya-managed CLIs into a Kriya-owned prefix (~/Kriya/cli) so Kriya never clobbers the
 * user's own global ~/.npm-global or %APPDATA%\npm installations. Container mode keeps ~/.npm-global.
 */
export const npmPrefix = (platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env) => {
  // NAT-TOOLS1: activateProgTools() sets NPM_CONFIG_PREFIX to ~/Kriya/tools/npm-global for assistant/worker global
  // installs; Kriya-managed engine CLIs still belong in ~/Kriya/cli (L18, separate from tools/npm-global).
  if (isNative(env) && env.NPM_CONFIG_PREFIX === kriyaNpmPrefixDir(env, platform)) return kriyaCliPrefix(env, platform);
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
    script: (l) => `echo "Downloading Claude Code ${l?.version ?? CLAUDE_CODE_VERSION} from npm…"\n${npm(`${NPM_PACKAGES.claude}@${l?.version ?? CLAUDE_CODE_VERSION}`)}`,
  },
  codex: {
    label: 'Codex',
    want: CODEX_VERSION,
    licence: 'Apache-2.0: in the image',
    host: 'registry.npmjs.org',
    target: () => npmBinTarget('codex'),
    script: (l) => `echo "Downloading Codex ${l?.version ?? CODEX_VERSION} from npm…"\n${npm(l ? `${NPM_PACKAGES.codex}@${l.version}` : CODEX_PACKAGE)}`,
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
    want: FLOORS.agy,
    licence: "proprietary (Google's terms): not in the image, installed from Google's download on first use",
    host: 'storage.googleapis.com',
    target: () => path.join(agyBinDir(), process.platform === 'win32' ? 'agy.exe' : 'agy'),
    script: (l) =>
      l?.url && l.sha512
        ? `${agyLatestLines(agyBinDir(), { url: l.url, sha512: l.sha512, version: l.version })} && echo "Checked against the sha512 of Google's manifest and installed."`
        : `echo "Downloading the Antigravity CLI ${AGY_VERSION} from Google…"\n${installLines(agyBinDir())} && echo "Checked against its sha512 and installed."`,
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

/** NAT-AGY-VER1: the copy probe() chose (the newest at or above the floor) per CLI. */
const chosen = new Map<CliId, string>();
/** Every copy of a CLI on the search path (bare names only), in search order. */
export function candidates(id: CliId): string[] {
  const b = configured(id);
  if (hasPathSep(b)) return [];
  const win = process.platform === 'win32';
  const names = win && !/\.(exe|cmd|bat|com)$/i.test(b) ? [`${b}.cmd`, `${b}.exe`, `${b}.bat`, b] : [b];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const d of [...searchPath(), path.dirname(SPECS[id].target())]) {
    for (const n of names) {
      const cand = path.join(d, n);
      let real = cand;
      try {
        real = fs.realpathSync(cand);
      } catch {}
      if (seen.has(real) || !executable(cand)) continue;
      seen.add(real);
      out.push(cand);
      break;
    }
  }
  return out;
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
  // NAT-AGY-VER1: the newest copy on this computer (probe() picked it among every one on the search path).
  const pick = chosen.get(id);
  if (pick && platform === process.platform && env === process.env && checkExec(pick)) return pick;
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
    return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${quoteWinCmd(file, args)}"`], {
      ...opts,
      windowsHide: true,
      windowsVerbatimArguments: true,
    });
  }
  return spawn(file, args, { ...opts, windowsHide: true });
}

// ---------------------------------------------------------------- state

const st = new Map<CliId, { state: CliState; version: string | null; progress: string | null; startedAt: string | null; error: string | null; attempts: number; checkedAt: number; latest?: string | null; note?: string | null }>();
const isLatestId = (id: CliId): id is LatestId => (FOLLOW_LATEST as readonly string[]).includes(id);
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
  const want = SPECS[id].want;
  let bin: string | null = null;
  let version: string | null = null;
  const all = hasPathSep(configured(id)) ? [] : candidates(id).slice(0, 6);
  if (all.length > 1) {
    // NAT-AGY-VER1: prefer the newest copy already on this computer (Kriya's own folder first on the PATH held a stale
    // 1.5.16 while 1.5.30 sat in ~/.local/bin): highest version wins, the search order breaks ties.
    const vs = await Promise.all(all.map((b) => versionOf(b)));
    let best = -1;
    for (let i = 0; i < all.length; i++) if (vs[i] && (best < 0 || compareVersions(vs[i]!, vs[best]!) > 0)) best = i;
    if (best >= 0) [bin, version] = [all[best]!, vs[best]!];
    else bin = all[0]!;
    chosen.set(id, bin);
  } else {
    chosen.delete(id);
    bin = resolveBin(id);
    version = bin ? await versionOf(bin) : null;
  }
  // NAT-AGY-VER1: Kriya's own copy stopped answering (a broken update, a bad write): the last known-good goes back.
  if (bin && !version && bin === SPECS[id].target() && !running.has(id) && lastGoodVersion(id)) {
    const back = lastGoodVersion(id)!;
    if (restoreLastGood(id)) {
      version = await versionOf(bin);
      const note = `${SPECS[id].label} here stopped answering, so Kriya put back the last copy that worked (${back}).`;
      console.log(`kriya-one: ${note}`);
      st.set(id, { ...(cur ?? { progress: null, startedAt: null, error: null, attempts: 0 }), state: 'installed', version, checkedAt: Date.now(), note, error: null, progress: null });
    }
  }
  const state: CliState = !bin ? (cur && ['failed', 'offline', 'installing'].includes(cur.state) ? cur.state : 'missing') : version && compareVersions(version, want) < 0 ? 'outdated' : 'installed';
  const now = st.get(id);
  st.set(id, { ...(now ?? { progress: null, startedAt: null, error: null, attempts: 0 }), state, version, checkedAt: Date.now(), ...(state === 'installed' ? { error: null, progress: null } : {}) });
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
    want: (isLatestId(id) && s?.latest) || spec.want,
    floor: spec.want,
    latest: s?.latest ?? null,
    note: s?.note ?? null,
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
  return (await reach(host, fetcher)).ok;
}
/** NAT-TLS1: reachable, or why not: `tls` when the host answered with a certificate this computer doesn't trust (a company proxy). */
export async function reach(host: string, fetcher: typeof fetch = fetch): Promise<{ ok: boolean; tls: boolean }> {
  try {
    await fetcher(`https://${host}/`, { method: 'HEAD', signal: AbortSignal.timeout(10_000), redirect: 'manual' });
    return { ok: true, tls: false };
  } catch (e) {
    return { ok: false, tls: isTlsTrustError(e) };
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

/**
 * Antigravity on Windows: Google's own download (the file its install.ps1 takes), a plain .exe named by the release
 * manifest with its sha512. It is written beside `target`, checked, and only then put in its place.
 */
export async function downloadAgyExe(latest: Latest | undefined, target: string, fetcher: typeof fetch = fetch, onBytes: (n: number) => void = () => {}): Promise<void> {
  if (!latest?.url || !latest.sha512) throw new Error("Google's list of releases could not be read, and Kriya has no fixed version for Windows");
  const part = `${target}.part`;
  const old = `${target}.old`;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  try {
    const r = await fetcher(latest.url, { signal: AbortSignal.timeout(30 * 60_000) });
    if (!r.ok || !r.body) throw new Error(`${latest.url} answered HTTP ${r.status}`);
    const hash = crypto.createHash('sha512');
    const out = await fs.promises.open(part, 'w');
    let n = 0;
    let head = Buffer.alloc(0);
    try {
      for await (const c of r.body as unknown as AsyncIterable<Uint8Array>) {
        if (head.length < 2) head = Buffer.concat([head, c]).subarray(0, 2);
        hash.update(c);
        await out.writeFile(c);
        onBytes((n += c.length));
      }
    } finally {
      await out.close();
    }
    if (hash.digest('hex') !== latest.sha512) throw new Error(`Antigravity CLI ${latest.version}: the download does not match the sha512 of Google's manifest: not installed`);
    if (head.toString('latin1') !== 'MZ') throw new Error(`Antigravity CLI ${latest.version}: the download is not a Windows program: not installed`);
    // A running agy.exe can't be overwritten, but it can be moved aside.
    fs.rmSync(old, { force: true, maxRetries: 3 });
    if (fs.existsSync(target)) fs.renameSync(target, old);
    try {
      fs.renameSync(part, target);
    } catch (e) {
      if (fs.existsSync(old)) fs.renameSync(old, target); // (a virus scanner may hold the new one)
      throw e;
    }
  } finally {
    fs.rmSync(part, { force: true });
    try {
      fs.rmSync(old, { force: true });
    } catch {
      /* still running: gone with the next update */
    }
  }
}

function runScript(id: CliId, latest?: Latest, totalBytes: number = EST_DOWNLOAD_BYTES[id]): Promise<{ code: number; tail: string }> {
  fs.mkdirSync(path.dirname(logFile(id)), { recursive: true, mode: 0o700 });
  const log = fs.createWriteStream(logFile(id), { flags: 'a', mode: 0o600 });
  log.write(`\n[${new Date().toISOString()}] installing ${SPECS[id].label} ${latest?.version ?? SPECS[id].want}${latest ? ` (the vendor's latest, ${latest.source})` : ''}\n`);
  // NAT-PROG1: agy's archive goes into a folder of ours (AGY_DL_TMP), so its size can be read while it downloads.
  const agyTmp = id === 'agy' && process.platform !== 'win32' ? fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-agy-dl-')) : null;
  const env: Record<string, string> = {
    ...scrubbedEnv(),
    PATH: enrichedPath(),
    HOME: home(),
    NPM_CONFIG_PREFIX: npmPrefix(),
    npm_config_prefix: npmPrefix(),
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
  // npm's fetches ("npm http fetch GET 200 https://registry.npmjs.org/… 812ms"): the package it is on, and an estimate.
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
  if (process.platform === 'win32' && id === 'agy') {
    stopPoll();
    let shownAt = 0;
    const done = (code: number, line: string) => (log.end(`${line}\n[exit ${code}]\n`), { code, tail: line });
    return downloadAgyExe(latest, SPECS.agy.target(), _test.fetcher, (n) => {
      if (Date.now() - shownAt < 250) return;
      shownAt = Date.now();
      downloads.progress(dlId(id), Math.min(n, totalBytes), totalBytes, `Downloading ${SPECS[id].label}…`);
    }).then(() => done(0, "Checked against the sha512 of Google's manifest and installed."), (e: Error) => done(1, e.cause instanceof Error ? `${e.message}: ${e.cause.message}` : e.message));
  }
  if (process.platform === 'win32') {
    const winNpm = WIN_NPM_SPECS[id];
    if (!winNpm) {
      stopPoll();
      log.end('[unsupported on win32]\n');
      return Promise.resolve({ code: 1, tail: `${SPECS[id].label} has no automated Windows installer yet (Linux and macOS arm64/x64 builds are supported)` });
    }
    const npmBin = resolveNpmBin();
    const pkg = latest && (id === 'claude' || id === 'codex') ? `${NPM_PACKAGES[id]}@${latest.version}` : winNpm.pkg;
    const args = ['install', '-g', '--no-audit', '--no-fund', '--loglevel', 'http', '--prefix', npmPrefix(), ...(winNpm.extra ?? []), pkg];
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
  const c = runAs('bash', ['-c', `set -o pipefail\n${SPECS[id].script(latest)}`], env);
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

// ---------------------------------------------------------------- NAT-AGY-VER1: latest, smoke test, last known-good

/** What Kriya knows of each engine's versions: the last that passed its smoke test, the one before, the last that failed. */
type VersionsRec = Partial<Record<CliId, { good?: string; previous?: string; failed?: string; why?: string; at?: string; updateCheckedAt?: number }>>;
const versionsFile = () => path.join(paths.home, '.one', 'engine-versions.json');
export function versionsRecord(): VersionsRec {
  try {
    return JSON.parse(fs.readFileSync(versionsFile(), 'utf8')) as VersionsRec;
  } catch {
    return {};
  }
}
function recordVersion(id: CliId, patch: NonNullable<VersionsRec[CliId]>) {
  const all = versionsRecord();
  all[id] = { ...(all[id] ?? {}), ...patch, at: new Date().toISOString() };
  try {
    fs.mkdirSync(path.dirname(versionsFile()), { recursive: true, mode: 0o700 });
    fs.writeFileSync(versionsFile(), JSON.stringify(all, null, 2), { mode: 0o600 });
  } catch (e) {
    console.error(`kriya-one: engine versions not saved: ${(e as Error).message}`);
  }
}

/** Where the last known-good copy of an engine Kriya installed is kept (its own folder; never the user's own copies). */
const lastGoodDir = (id: CliId) => path.join(paths.home, '.one', 'engine-last-good', id);
/** What a copy of the CLI is: its binary (or the npm link) and, for an npm CLI, its package folder. */
function ownedPaths(id: CliId): string[] {
  const pkg = id === 'claude' || id === 'codex' ? NPM_PACKAGES[id] : id === 'opencode' ? OPENCODE_NPM : id === 'pi' ? PI_NPM : id === 'qwen' ? QWEN_NPM : null;
  const lib = pkg ? (process.platform === 'win32' ? path.join(npmPrefix(), 'node_modules', pkg) : path.join(npmPrefix(), 'lib', 'node_modules', pkg)) : null;
  return [SPECS[id].target(), ...(lib ? [lib] : [])];
}
export function lastGoodVersion(id: CliId): string | null {
  try {
    return (JSON.parse(fs.readFileSync(path.join(lastGoodDir(id), 'copy.json'), 'utf8')) as { version?: string }).version ?? null;
  } catch {
    return null;
  }
}
/** Keep Kriya's current copy (it answered `version`) as the last known-good: copied, links kept as links. */
function saveLastGood(id: CliId, version: string): boolean {
  const dir = lastGoodDir(id);
  const tmp = `${dir}.new`;
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true, mode: 0o700 });
    const saved: { from: string; as: string }[] = [];
    ownedPaths(id).forEach((p, i) => {
      if (!fs.existsSync(p) && !isLink(p)) return;
      fs.cpSync(p, path.join(tmp, String(i)), { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
      saved.push({ from: p, as: String(i) });
    });
    if (!saved.length) return (fs.rmSync(tmp, { recursive: true, force: true }), false);
    fs.writeFileSync(path.join(tmp, 'copy.json'), JSON.stringify({ version, saved, at: new Date().toISOString() }));
    fs.rmSync(dir, { recursive: true, force: true });
    fs.renameSync(tmp, dir);
    return true;
  } catch (e) {
    console.error(`kriya-one: ${SPECS[id].label}: could not keep the last known-good copy: ${(e as Error).message}`);
    fs.rmSync(tmp, { recursive: true, force: true });
    return false;
  }
}
const isLink = (p: string) => {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};
/** Put the last known-good copy back where it was. */
function restoreLastGood(id: CliId): boolean {
  const dir = lastGoodDir(id);
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'copy.json'), 'utf8')) as { saved: { from: string; as: string }[] };
    for (const { from, as } of meta.saved) {
      fs.rmSync(from, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(from), { recursive: true });
      fs.cpSync(path.join(dir, as), from, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
    }
    return true;
  } catch (e) {
    console.error(`kriya-one: ${SPECS[id].label}: could not put the last known-good copy back: ${(e as Error).message}`);
    return false;
  }
}

/** The sign-in status call of each engine (read-only; exit 0 = signed in). */
const STATUS_ARGS: Partial<Record<CliId, string[]>> = { claude: ['auth', 'status'], codex: ['login', 'status'], agy: ['models'] };
/** Run the CLI's sign-in status call: exit code, null when it crashed, hung or could not start. */
function signInStatus(id: CliId, bin: string): Promise<number | null> {
  const args = STATUS_ARGS[id];
  if (!args) return Promise.resolve(0);
  return new Promise((resolve) => {
    const env = { ...scrubbedEnv(), PATH: enrichedPath(), HOME: home(), DISABLE_AUTOUPDATER: '1', ...(id === 'agy' ? { ...AGY_AUTH_ENV, HOME: config.agyHome } : {}), ...(id === 'codex' && config.codexAuthDir ? { CODEX_HOME: config.codexAuthDir } : {}) };
    const p = spawnSpec(bin, args, { env, stdio: 'ignore' });
    const t = setTimeout(() => p.kill('SIGKILL'), 45_000);
    p.on('error', () => (clearTimeout(t), resolve(null)));
    p.on('close', (code, signal) => (clearTimeout(t), resolve(signal || code === null || code >= 124 ? null : code)));
  });
}
/** Does this copy work: its version (at least the floor, and the one asked for), and a sign-in status call that answers and keeps a sign-in the old copy had. */
async function smoke(id: CliId, bin: string, o: { expect?: string; signedInBefore: boolean }): Promise<{ ok: boolean; version: string | null; why?: string }> {
  const version = await versionOf(bin);
  if (!version) return { ok: false, version, why: '`--version` did not answer' };
  if (compareVersions(version, SPECS[id].want) < 0) return { ok: false, version, why: `it is ${version}, below the ${SPECS[id].want} Kriya needs` };
  if (o.expect && version !== o.expect) return { ok: false, version, why: `it says ${version}, not ${o.expect}` };
  const code = await signInStatus(id, bin);
  if (code === null) return { ok: false, version, why: 'its sign-in status call crashed or hung' };
  if (o.signedInBefore && code !== 0) return { ok: false, version, why: 'it can’t read the sign-in the version before it had' };
  return { ok: true, version };
}

let lastUpdateCheck = new Map<CliId, number>();
/** Tests: forget when the start-time update ran. */
export const resetUpdateClock = () => void (lastUpdateCheck = new Map());

/**
 * Install (or update) the CLI. Engines that follow the latest (FOLLOW_LATEST: Claude Code, Codex, Antigravity) take
 * the vendor's latest from its official channel (enginelatest.ts; its pin when the channel can't be read), the others
 * their pin. Kriya's current copy, when it works, is kept as the last known-good first; the new one is smoke-tested
 * and rolled back when it fails (the note says so). Without `update`, a copy at or above the floor is left as it is.
 * One install per CLI at a time: a second caller gets the same promise. Offline: state 'offline'.
 */
export function install(id: CliId, why = 'asked', o: { update?: boolean } = {}): Promise<CliStatus> {
  if (!enabled()) return Promise.resolve(status(id));
  const cur = running.get(id);
  if (cur) return cur;
  const p = (async () => {
    const spec = SPECS[id];
    const before = await probe(id);
    if (before.state === 'installed' && !o.update) return before;
    if (hasPathSep(configured(id)) && !configured(id).startsWith(home())) {
      set(id, { state: 'failed', error: `${spec.label} is set to ${configured(id)}, which is not there (UPA_${id.toUpperCase()}_BIN): Kriya One installs it only in its own folder` });
      return status(id);
    }
    set(id, { state: 'installing', progress: `Checking that ${spec.host} can be reached…`, startedAt: new Date().toISOString(), error: null, note: null, attempts: 0 });
    const net = await reach(spec.host, _test.fetcher);
    const back = (patch: Partial<NonNullable<ReturnType<typeof st.get>>>) => (set(id, { ...patch, ...(before.state === 'installed' || before.state === 'outdated' ? { state: before.state } : {}) }), status(id));
    const dlOpts = { kind: 'engine' as const, name: spec.label, bytesTotal: EST_DOWNLOAD_BYTES[id], retryTarget: retryPath(id) };
    if (!net.ok && net.tls) {
      console.error(`kriya-one: ${spec.label}: ${spec.host} answered with a certificate this computer doesn't trust (TLS proxy?)`);
      downloads.fail(dlId(id), 'self-signed certificate in certificate chain', dlOpts);
      return back({ state: 'failed', progress: null, error: tlsTrustText(spec.host) });
    }
    if (!net.ok) {
      const error = `This Kriya One can't reach ${spec.host}, so ${spec.label} can't be downloaded. Kriya One doesn't include ${spec.label} (it is ${spec.licence.split(' (')[0].split(':')[0]}): it installs it the first time it's needed. Connect this machine to the internet and press Retry (it is also tried again at the next start).`;
      console.error(`kriya-one: ${spec.label}: offline (${spec.host} unreachable)`);
      downloads.fail(dlId(id), `can't reach ${spec.host}`, dlOpts);
      return back({ state: 'offline', progress: null, error });
    }
    // The vendor's latest (NAT-AGY-VER1); the pin when its channel can't be read.
    let latest: Latest | undefined;
    if (isLatestId(id)) {
      try {
        latest = await fetchLatest(id, _test.fetcher, true);
        set(id, { latest: latest.version });
      } catch (e) {
        console.error(`kriya-one: ${spec.label}: the vendor's latest could not be read (${(e as Error).message}): installing ${spec.want}`);
      }
      if (latest && compareVersions(latest.version, spec.want) < 0) {
        console.error(`kriya-one: ${spec.label}: the vendor's latest (${latest.version}) is below Kriya's minimum ${spec.want}: installing ${spec.want}`);
        latest = undefined;
      }
    }
    const target = latest?.version ?? spec.want;
    if (before.state === 'installed' && before.version && compareVersions(before.version, target) >= 0) return back({ progress: null, note: null });
    // Kriya's own copy, when it answers, is the last known-good (a user's own copy elsewhere is never touched).
    const ownBefore = executable(spec.target()) ? await versionOf(spec.target()) : null;
    const signedBefore = ownBefore ? (await signInStatus(id, spec.target())) === 0 : false;
    const kept = ownBefore && compareVersions(ownBefore, spec.want) >= 0 ? saveLastGood(id, ownBefore) : false;
    console.log(`kriya-one: installing ${spec.label} ${target} (${why}${latest ? `, the vendor's latest from ${latest.source === 'manifest' ? "Google's release manifest" : 'npm'}` : ''}) into ${spec.target()}${kept ? `; ${ownBefore} kept as the last known-good` : ''}`);
    // NAT-PROG1: the download's progress (Settings → AI engines, Setup, the top bar).
    let totalBytes = EST_DOWNLOAD_BYTES[id];
    if (id === 'agy') {
      const url = agyDownloadUrl(latest);
      const probed = url ? await probeContentLength(url, _test.fetcher) : null;
      if (probed) totalBytes = probed;
    }
    downloads.start(dlId(id), { ...dlOpts, name: `${spec.label} ${target}`, bytesTotal: totalBytes, step: `Downloading ${spec.label} ${target}…` });
    let last = '';
    for (let attempt = 1; attempt <= _test.tries; attempt++) {
      const stepText = attempt > 1 ? `Trying again (${attempt}/${_test.tries})…` : `Downloading ${spec.label} ${target}…`;
      downloads.step(dlId(id), 'downloading', stepText, { bytesDone: 0, bytesTotal: totalBytes });
      set(id, { state: 'installing', attempts: attempt, progress: stepText });
      const r = await runScript(id, latest, totalBytes);
      if (r.code === 0) downloads.step(dlId(id), 'installing', `Checking ${spec.label} ${target} works…`);
      const sm = r.code === 0 ? await smoke(id, spec.target(), { expect: latest?.version, signedInBefore: signedBefore }) : null;
      if (sm?.ok) {
        recordVersion(id, { good: sm.version!, ...(ownBefore ? { previous: ownBefore } : {}) });
        chosen.delete(id);
        await probe(id);
        console.log(`kriya-one: ${spec.label} ${sm.version} installed and checked (${spec.target()})`);
        downloads.done(dlId(id));
        set(id, { state: 'installed', progress: null, error: null, note: null });
        return status(id);
      }
      last = r.code !== 0 ? r.tail || `exit ${r.code}` : `${spec.label} ${target} failed its check: ${sm!.why}`;
      if (r.code !== 0 && isTlsTrustError(r.tail)) {
        last = tlsTrustText(spec.host);
        break;
      }
      if (sm) break; // it installed and does not work: trying the same download again won't help
      if (attempt < _test.tries) await new Promise((res) => setTimeout(res, _test.retryMs));
    }
    recordVersion(id, { failed: target, why: last.split('\n').pop()!.slice(0, 300) });
    downloads.fail(dlId(id), /proxy/.test(last) ? 'self-signed certificate in certificate chain' : last);
    // Roll back to the last known-good copy (or leave the old one, which an install that failed early never replaced).
    if (kept && restoreLastGood(id)) {
      const now = await probe(id);
      const note = `Kriya tried ${spec.label} ${target} and it didn’t work (${last.split('\n').pop()!.slice(0, 200)}), so it went back to ${now.version ?? ownBefore}: kept ${ownBefore}.`;
      console.error(`kriya-one: ${spec.label}: ${target} rolled back to ${ownBefore}: ${last.split('\n').pop()}`);
      set(id, { state: now.state === 'missing' ? 'failed' : now.state, progress: null, error: null, note });
      return status(id);
    }
    console.error(`kriya-one: ${spec.label}: install failed: ${last.split('\n').pop()}`);
    const now = await probe(id);
    if (now.state === 'installed' && before.state === 'installed') return back({ progress: null, note: `Kriya tried ${spec.label} ${target} and it didn’t install (${last.split('\n').pop()!.slice(0, 200)}): ${now.version} stays.` });
    set(id, { state: 'failed', progress: null, error: /proxy/.test(last) ? last : `${spec.label} ${target} didn't install: ${last.slice(-400)}. Press Retry; the full log is in ${logFile(id).replace(paths.home, '~/Kriya/<name>/data')}.` });
    return status(id);
  })().finally(() => running.delete(id));
  running.set(id, p);
  return p;
}

/** NAT-AGY-VER1: update an installed engine to the vendor's latest when Kriya's own copy is older (at most once a day). */
export async function updateIfOlder(id: CliId, why = 'at start'): Promise<CliStatus> {
  const s = status(id);
  if (!enabled() || !isLatestId(id) || running.has(id) || s.state !== 'installed' || !s.version) return s;
  if (Date.now() - (lastUpdateCheck.get(id) ?? 0) < 24 * 60 * 60_000) return s;
  lastUpdateCheck.set(id, Date.now());
  if (resolveBin(id) !== SPECS[id].target()) return s; // the user's own copy (newer, or theirs to update)
  let l: Latest;
  try {
    l = await fetchLatest(id, _test.fetcher);
  } catch {
    return s;
  }
  set(id, { latest: l.version });
  return compareVersions(s.version, l.version) < 0 ? install(id, `${why}: ${s.version} → ${l.version}`, { update: true }) : status(id);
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
    if (s.state === 'installed') {
      void updateIfOlder(id).catch(() => {}); // NAT-AGY-VER1: in the background, never blocking the start
      return s;
    }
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
  const env = { ...scrubbedEnv(), PATH: enrichedPath(), HOME: home(), NPM_CONFIG_PREFIX: npmPrefix(), npm_config_prefix: npmPrefix() };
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
