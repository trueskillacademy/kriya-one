import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { bus } from './bus.ts';
import { apiUrl, config, paths, readSecretsFile } from './config.ts';
import { userToolGrant } from './jail.ts';
import { alwaysBlockedPaths, within } from './nativeguard.ts';
import { scrubbedEnv, serviceEnv, withoutSecrets } from './safeenv.ts';
import { allOfKinds, forKinds } from './services.ts';

// The toolbox. A tool is a folder with manifest.json: an optional MCP server (processing) and an optional app
// (the canvas view). First-party tools ship in the repo's tools/; the master writes its own into UPA_HOME/tools/.

export interface Manifest {
  slug: string;
  name: string;
  version?: string;
  description: string;
  /** A line or two for the master's instructions (N17); the description is the tool's notes, reference/tools/<slug>.md. */
  summary?: string;
  mcp?: { command: string; args?: string[] };
  app?: { static?: string; start?: string };
  /** The size its app's window opens at in the OS view (server/oswindow.ts checks it). */
  window?: { width?: number; height?: number; fill?: boolean; frame?: string };
  secrets?: string[];
  /** Service kinds the tool uses (asr, tts, video, vision, other): it gets those endpoints and tokens, no others. */
  services?: string[];
  workers?: boolean;
  /** false: never in the master's session (a worker-only tool, e.g. web-devtools). */
  master?: boolean;
  /** A built-in tool that loads only when a setting turns it on (setOptIn; e.g. Settings → Code & files → web-devtools). */
  optIn?: boolean;
  /** Read-only: an untrusted worker (guard.ts) may keep it. */
  untrustedSafe?: boolean;
  /** Its canvas app's Content-Security-Policy additions (http.ts canvasCsp): origins for img-src / connect-src / media-src. */
  csp?: { img?: string[]; connect?: string[]; media?: string[]; script?: string[]; style?: string[]; font?: string[]; frame?: string[] };
  /** Jobs the watchdog keeps an eye on (server/watchdog.ts toolJobs). */
  watch?: { jobsFile: string; running?: string[]; waiting?: string[]; maxMinutes?: number };
  /**
   * How its data is kept and backed up before a code change (server/toolguard.ts TIERS): files (default) or sqlite.
   */
  data?: 'files' | 'sqlite';
  /** Per-app wizard choice & publish metadata (PUB1: personal Kriya tools have publishable: false). */
  publish?: Record<string, unknown>;
  /** A built-in tool's earlier names (MAIL1: "gmail" for mail): whatever names one goes on working (canonicalSlug). */
  aliases?: string[];
}

export interface Tool extends Manifest {
  dir: string;
  source: 'builtin' | 'user';
  error?: string;
}

let tools: Tool[] = [];
/** The opt-in built-in tools that are turned on (their setting calls setOptIn). */
const optedIn = new Set<string>();

/** Turn an opt-in built-in tool on or off (and re-scan, so new sessions get it or not). */
export function setOptIn(slug: string, on: boolean) {
  if (on === optedIn.has(slug)) return;
  if (on) optedIn.add(slug);
  else optedIn.delete(slug);
  loadTools();
}

function readTool(dir: string, source: Tool['source']): Tool | null {
  const file = path.join(dir, 'manifest.json');
  if (!fs.existsSync(file)) return null;
  const slug = path.basename(dir);
  try {
    const m = JSON.parse(fs.readFileSync(file, 'utf8')) as Manifest;
    if (m.slug && m.slug !== slug) throw new Error(`manifest slug "${m.slug}" must match the folder name "${slug}"`);
    if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) throw new Error('the folder name must be lowercase letters, digits and dashes');
    return { ...m, slug, name: m.name ?? slug, description: m.description ?? '', dir, source };
  } catch (e) {
    return { slug, name: slug, description: '', dir, source, error: (e as Error).message };
  }
}

/**
 * MAIL1: a user's tool named like a built-in one that was renamed. By its new name (their own "mail"): theirs keeps it, the
 * built-in one goes by its earlier name. By its earlier name ("gmail"): theirs replaces it, as it did before the rename.
 */
function makeRoom(found: Map<string, Tool>, slug: string) {
  const old = [...found.values()].find((b) => b.source === 'builtin' && b.aliases?.includes(slug));
  if (old) return void found.delete(old.slug);
  const b = found.get(slug);
  const alias = b?.source === 'builtin' ? b.aliases?.[0] : undefined;
  if (b && alias) found.set(alias, { ...b, slug: alias, aliases: [] });
}

/**
 * Re-scan both tool folders. A user tool with the same slug as a built-in one replaces it. UPA_TOOLS picks which
 * built-in tools load; user tools always do.
 */
export function loadTools(): Tool[] {
  const found = new Map<string, Tool>();
  for (const [root, source] of [[paths.repoTools, 'builtin'], [paths.userTools, 'user']] as const) {
    if (!fs.existsSync(root)) continue;
    for (const d of fs.readdirSync(root).sort()) {
      const t = readTool(path.join(root, d), source);
      if (source === 'builtin' && config.tools !== 'all' && ![d, ...(t?.aliases ?? [])].some((n) => config.tools.includes(n))) continue;
      if (t && source === 'builtin' && t.optIn && !optedIn.has(t.slug)) continue;
      if (!t) continue;
      if (source === 'user') makeRoom(found, t.slug);
      found.set(t.slug, t);
    }
  }
  tools = [...found.values()];
  bus.publish({ type: 'tools' });
  return tools;
}

export const listTools = () => tools;
/** The name a tool has now, for one of its earlier names; any other name as it is. */
export const canonicalSlug = (slug: string) => (tools.some((t) => t.slug === slug) ? slug : (tools.find((t) => t.source === 'builtin' && t.aliases?.includes(slug))?.slug ?? slug));
export const getTool = (slug: string) => {
  const now = canonicalSlug(slug);
  return tools.find((t) => t.slug === now && !t.error);
};

/**
 * Secrets for tools: state/secrets.env merged with the launchpad's UPA_SECRETS_FILE (the file wins), minus the
 * platform secrets and Claude credentials, which no tool gets.
 */
export function readSecrets(): Record<string, string> {
  const out: Record<string, string> = {};
  const raw = fs.existsSync(paths.secrets) ? fs.readFileSync(paths.secrets, 'utf8') : '';
  for (const line of raw.split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return withoutSecrets({ ...out, ...readSecretsFile() });
}

/** UPA_TOOL_ENV: server settings every tool needs (service URLs, Chromium, TZ …), passed on explicitly. */
export const toolEnv = () => withoutSecrets(Object.fromEntries(config.toolEnv.filter((n) => process.env[n] !== undefined).map((n) => [n, process.env[n]!])));

/** The endpoints of the services a tool declares in its manifest (UPA_SERVICE_<KIND>_URL/_TOKEN, and _LIST when a kind has several: safeenv.ts). */
export const toolServices = (t: Manifest) => {
  const kinds = Array.isArray(t.services) ? t.services.map(String) : [];
  return serviceEnv(forKinds(kinds), allOfKinds(kinds));
};

/** The secrets a tool declares in its manifest, those that are set. */
export const toolSecrets = (t: Manifest, secrets = readSecrets()) => Object.fromEntries((t.secrets ?? []).filter((n) => secrets[n] !== undefined).map((n) => [n, secrets[n]]));

/** How a tool's stdio MCP server starts: command, args (relative ones resolved in its folder) and its environment. */
export function stdioEntry(t: Tool, token: string, secrets = readSecrets()): { command: string; args: string[]; env: Record<string, string> } | null {
  if (t.error || !t.mcp) return null;
  return {
    command: t.mcp.command,
    args: (t.mcp.args ?? []).map((a) => (fs.existsSync(path.join(t.dir, a)) ? path.join(t.dir, a) : a)),
    env: {
      ...toolEnv(),
      ...toolSecrets(t, secrets),
      ...toolServices(t),
      UPA_API: apiUrl(),
      UPA_TOKEN: token,
      UPA_HOME: paths.home,
      UPA_NODE_MODULES: process.env.UPA_NODE_MODULES || path.join(config.appRoot, 'node_modules'),
      ...(config.sharedDir ? { UPA_SHARED: config.sharedDir, UPA_SHARED_DIR: config.sharedDir, KRIYA_SHARED_ROOT: config.sharedDir } : {}),
      UPA_TOOL_DIR: t.dir,
      ...(t.source === 'builtin' && t.slug !== path.basename(t.dir) ? { UPA_TOOL_SLUG: t.slug } : {}),
      UPA_PUBLIC_BASE_URL: secrets.UPA_PUBLIC_BASE_URL ?? process.env.UPA_PUBLIC_BASE_URL ?? '',
      // Kriya One: the tools say where its settings are (e.g. the web-browser tool: Kriya One settings → Vault).
      ...(config.mode === 'one' ? { KRIYA_MODE: 'one' } : {}),
      ...(config.runtime === 'native' ? { KRIYA_RUNTIME: 'native', KRIYA_APP_ROOT: config.appRoot } : {}),
    },
  };
}

/**
 * UPG4 · Kriya's own tool daemons outlive the server (the web browser's broker, guard and Chromium are detached), so
 * after an upgrade the older build's kept running its old code. At the server's start each built-in tool that ships a
 * `lib/retire.mjs` runs it with the tool's environment: it stops a daemon another build started (it records its
 * build), and the next use starts this build's. Never waits on it, never fails the start.
 */
export function retireStaleToolDaemons(log: (m: string) => void = (m) => console.log(m)): Promise<void>[] {
  const runs: Promise<void>[] = [];
  for (const t of tools) {
    const script = path.join(t.dir, 'lib', 'retire.mjs');
    if (t.source !== 'builtin' || t.error || !fs.existsSync(script)) continue;
    const e = stdioEntry(t, '');
    const env = { ...scrubbedEnv(), ...(e?.env ?? {}), ...(config.build ? { UPA_BUILD_ID: config.build } : {}) };
    runs.push(
      new Promise<void>((resolve) => {
        let out = '';
        const p = spawn(process.execPath, [script], { cwd: t.dir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
        p.stdout.on('data', (d) => (out += d));
        p.stderr.on('data', (d) => (out += d));
        const t0 = setTimeout(() => p.kill(), 60_000);
        const done = () => {
          clearTimeout(t0);
          for (const l of out.split('\n').map((x) => x.trim()).filter(Boolean).slice(-5)) log(`tools: ${t.slug}: ${l}`);
          resolve();
        };
        p.on('error', done);
        p.on('close', done);
      }),
    );
  }
  return runs;
}

/**
 * GUARD-RELAX1 (a): the job folder Web DevTools may save screenshots, traces and reports in (its links resolved), or
 * null. The tool runs outside the guard, so a folder that is, holds or lies in something the guard keeps closed, the
 * master's folder or all the workers' folders is never named.
 */
export function devtoolsSaveTo(folder: string): string | null {
  if (!path.isAbsolute(folder)) return null;
  const real = (p: string) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return null;
    }
  };
  const dir = real(folder);
  if (!dir) return null;
  const master = real(paths.master) ?? paths.master;
  const all = real(paths.workspaces) ?? paths.workspaces;
  if (within(all, dir) || within(master, dir) || within(dir, master)) return null;
  return alwaysBlockedPaths().some((b) => within(dir, b) || within(b, dir)) ? null : dir;
}

/**
 * MCP server entries for a session: each selected tool's stdio server, with the session's token so the tool can
 * drive the canvas, and the secrets it declares. `which` = 'all' for the master, a list of slugs for a worker.
 * JAIL3 (b): a worker's tool servers are told so (UPA_CALLER=worker) and get its folder (UPA_WORKER_FOLDER): the web
 * browser saves a worker's screenshot there, since the browser's own folder is private to workers.
 */
export function mcpServersFor(token: string, which: 'all' | string[], worker?: { workerFolder: string }): Record<string, Record<string, unknown>> {
  const secrets = readSecrets();
  const out: Record<string, Record<string, unknown>> = {};
  const named = which === 'all' ? [] : which.map(canonicalSlug);
  for (const t of tools) {
    if (which !== 'all' && !named.includes(t.slug)) continue;
    if (which === 'all' && t.master === false) continue;
    const e = stdioEntry(t, token, secrets);
    if (!e) continue;
    if (worker) e.env = { ...e.env, UPA_CALLER: 'worker', UPA_WORKER_FOLDER: worker.workerFolder };
    const saveTo = worker && t.slug === 'web-devtools' && t.source === 'builtin' ? devtoolsSaveTo(worker.workerFolder) : null;
    if (saveTo) e.env.KRIYA_DEVTOOLS_SAVE_TO = saveTo;
    // TL1: a tool that can be changed while a session runs starts through kriya-tool-run.mjs, which reads its manifest.
    out[t.slug] = { type: 'stdio', ...e, ...(t.source === 'user' ? { command: process.execPath, args: [paths.toolRun, t.dir] } : {}) };
  }
  return out;
}

/**
 * Every tool marked for workers (manifest "workers": true). Until JAIL3 (c) every worker got all of them; now a worker's
 * default is its kind of task's list (engineregistry.ts kindTools). Automations still use this when their brief
 * names no tools (a mail triage set up before needs mail). WORKERTOOL1: with the user's tools whose manifest can't be read
 * (it can't say whether it is for workers): workers.ts leaves them out and says so.
 */
export const workerDefaultTools = () => tools.filter((t) => (t.error ? t.source === 'user' : t.workers && t.mcp)).map((t) => t.slug);

/** The slugs of a list that are installed here as a tool with an MCP server (others are skipped), in the list's order. */
export const installedOf = (slugs: string[]) => slugs.map(canonicalSlug).filter((s, i, all) => all.indexOf(s) === i && tools.some((t) => t.slug === s && !t.error && t.mcp));

/** WORKERTOOL1: of these slugs, the tools the user added that run an MCP server (they run in the worker's own sandbox). */
export const userToolsOf = (slugs: string[]) => tools.filter((t) => t.source === 'user' && !t.error && t.mcp && slugs.includes(t.slug)).map((t) => t.slug);

/**
 * WORKERTOOL1: why a tool the user added can't start for a worker, in plain words for the master; null when nothing is
 * wrong. `guarded`: the worker's engine runs in the guard, which opens the tool's own folder and nothing it links to.
 */
export function userToolProblem(slug: string, guarded: boolean): string | null {
  const t = tools.find((x) => x.slug === slug && x.source === 'user');
  if (!t) return null;
  if (t.error) return `the tool "${slug}" can't start: its manifest.json is not right (${t.error})`;
  if (!t.mcp) return null;
  if (guarded) {
    try {
      userToolGrant(slug);
    } catch (e) {
      return (e as Error).message;
    }
  }
  for (const a of t.mcp.args ?? []) {
    if (path.isAbsolute(a) || !/^[^-].*\.([cm]?[jt]s|py|sh)$/.test(a)) continue;
    const f = path.join(t.dir, a);
    if (!fs.existsSync(f)) return `the tool "${slug}" can't start: its file ${a} is missing from ${t.dir}`;
    if (guarded && path.relative(fs.realpathSync(t.dir), fs.realpathSync(f)).startsWith('..')) return `the tool "${slug}" can't be given to a worker: its file ${a} is a link to a place outside ${t.dir}`;
  }
  return null;
}

/** WORKERTOOL1: of these slugs, the user's tools whose manifest can't be read (installedOf drops them without a word). */
export const unreadableOf = (slugs: string[]) => tools.filter((t) => t.error && t.source === 'user' && slugs.includes(t.slug)).map((t) => t.slug);

export function toolSummary(t: Tool) {
  const secrets = readSecrets();
  return {
    slug: t.slug,
    name: t.name,
    version: t.version ?? null,
    description: t.description,
    source: t.source,
    dir: t.dir,
    hasMcp: !!t.mcp,
    hasApp: !!t.app,
    workers: !!t.workers,
    secrets: (t.secrets ?? []).map((n) => ({ name: n, set: !!secrets[n] })),
    publish: t.publish ?? null,
    error: t.error ?? null,
  };
}
