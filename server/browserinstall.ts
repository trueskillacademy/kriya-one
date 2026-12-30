// NAT-BROWSER1 (0.5.3) · the web-browser tool's browser, for Setup and /healthz: which one is in use (an installed
// Chrome, Edge, Brave or Chromium, or Kriya's own Chromium), or why there is none; and installing Kriya's own when
// there is none: Setup's Retry (POST /api/one/browser/install) and the tool's first browser_open (the verb
// browser_install: the server runs the installer, outside the engine's sandbox). The logic and the state file
// (<agent>/tool-data/web-browser/browser-install.json, which the install scripts write too) are the tool's own:
// tools/web-browser/lib/browserfind.mjs and browserinstall.mjs.
import path from 'node:path';
import { browserLabel, kriyaBrowserDir, profileBrowser, type FoundBrowser } from '../tools/web-browser/lib/browserfind.mjs';
import { ensureBrowserInstalled, installCommand, libraryFix, readStatus, runInstaller, startFailure, verifyBrowser, type BrowserInstallResult, type LibraryFix } from '../tools/web-browser/lib/browserinstall.mjs';
import { paths } from './config.ts';

export interface BrowserView {
  state: 'ready' | 'installing' | 'failed' | 'missing';
  /** "Google Chrome (installed on this computer)", "Kriya’s own Chromium", or "none". */
  label: string;
  kind: FoundBrowser['kind'] | null;
  name: string | null;
  path: string | null;
  why: string | null;
  /** The browser's own error when it does not start, or null. */
  detail: string | null;
  /** Terminal command to fix missing system libraries when the browser binary cannot start, or null. */
  fixCmd: string | null;
  at: number | null;
  /** Where Kriya's own Chromium goes. */
  dir: string;
}

export interface Deps {
  stateDir: string;
  find: () => FoundBrowser | null;
  install: (o: { log: (l: string) => void }) => Promise<void>;
  verify: (exe: string) => Promise<{ ok: boolean; why?: string }>;
  fix?: (why: string) => Promise<LibraryFix>;
}

export const PROBE_TTL_MS = 60_000;
/** LOWMEM1: for /healthz, which is asked all day: a browser that started is not started again every minute. Setup and Settings look every minute. */
export const PROBE_OK_TTL_MS = 30 * 60_000;

type Failure = { why: string; detail: string | null; fixCmd: string | null };
/** A failed state as saved; a reason 0.5.8 wrote loses the command in it (there is no npx under sudo): the check says it anew. */
const savedFailure = (s: ReturnType<typeof readStatus>): Failure => ({
  why: (s?.why ?? 'the install failed').replace(/: its system libraries are missing: run `[^`]*`.*$/s, '.'),
  detail: s?.detail ?? null,
  fixCmd: s?.fixCmd ?? null,
});

const probeKey = (stateDir: string, exePath: string) => `${path.resolve(stateDir)}::${exePath}`;

const toolEnv = (): NodeJS.ProcessEnv => ({ ...process.env, KRIYA_RUNTIME: process.env.KRIYA_RUNTIME || 'native' });
export const defaultDeps = (): Deps => {
  const stateDir = process.env.WEB_BROWSER_STATE || path.join(paths.home, 'tool-data', 'web-browser');
  return {
    stateDir,
    // the one the tool runs: an existing profile stays on its browser (profileBrowser)
    find: () => profileBrowser(stateDir, { env: toolEnv() }),
    install: ({ log }) => runInstaller({ ...installCommand({ nodeModules: path.join(paths.appRoot, 'node_modules') }), log }),
    verify: (exe) => verifyBrowser(exe),
    fix: (why) => libraryFix(why),
  };
};

let running: Promise<BrowserInstallResult> | null = null;
let cache: { at: number; view: BrowserView } | null = null;
const probeCache = new Map<string, { ok: boolean; at: number } & Partial<Failure>>();
const probeInFlight = new Map<string, Promise<{ ok: boolean; why?: string }>>();

export function _resetBrowserCaches(): void {
  cache = null;
  probeCache.clear();
  probeInFlight.clear();
}

/** Run the real start check (`verify`) for the found browser and cache the result for PROBE_TTL_MS. */
export async function probeBrowser(deps: Deps = defaultDeps(), now = Date.now()): Promise<{ ok: boolean; why?: string } | null> {
  const b = deps.find();
  if (!b) return null;
  const key = probeKey(deps.stateDir, b.path);
  const existing = probeInFlight.get(key);
  if (existing) return existing;
  const p = Promise.resolve()
    .then(() => deps.verify(b.path))
    .then(async (res) => {
      const entry = { ok: res.ok, at: now, ...(res.ok ? {} : await startFailure(res.why, `${browserLabel(b)} is there`, deps.fix)) };
      probeCache.set(key, entry);
      cache = null;
      return { ok: entry.ok, why: entry.why };
    })
    .finally(() => probeInFlight.delete(key));
  probeInFlight.set(key, p);
  return p;
}

/** Which browser, or why none (uses cached launch probe + install state; fast for /healthz). */
export function browserView(deps: Deps = defaultDeps(), now = Date.now(), okTtl = PROBE_TTL_MS): BrowserView {
  const b = deps.find();
  const s = readStatus(deps.stateDir);
  const dir = kriyaBrowserDir(toolEnv());
  let view: BrowserView;
  if (running || s?.state === 'installing') {
    view = { state: 'installing', label: 'none', kind: null, name: null, path: null, why: 'Kriya is installing its own Chromium', detail: null, fixCmd: null, at: s?.at ?? null, dir };
  } else if (b) {
    const key = probeKey(deps.stateDir, b.path);
    const probed = probeCache.get(key);
    const ttl = probed?.ok ? okTtl : PROBE_TTL_MS;
    const fresh = probed && now - probed.at < ttl;
    if (!fresh && !probeInFlight.has(key)) void probeBrowser(deps, now).catch(() => {});
    const failedStatusForThis = s?.state === 'failed' && (!s.browser?.path || s.browser.path === b.path || b.kind === 'kriya');
    if (probed && !probed.ok) {
      view = { state: 'failed', label: 'none', kind: null, name: null, path: b.path, why: probed.why || 'the browser can’t start', detail: probed.detail ?? null, fixCmd: probed.fixCmd ?? null, at: probed.at, dir };
    } else if (probed && probed.ok) {
      view = { state: 'ready', label: browserLabel(b), kind: b.kind, name: b.name, path: b.path, why: null, detail: null, fixCmd: null, at: s?.at ?? probed.at, dir };
    } else if (failedStatusForThis) {
      view = { state: 'failed', label: 'none', kind: null, name: null, path: b.path, ...savedFailure(s), at: s.at ?? null, dir };
    } else {
      view = { state: 'ready', label: browserLabel(b), kind: b.kind, name: b.name, path: b.path, why: null, detail: null, fixCmd: null, at: s?.at ?? null, dir };
    }
  } else if (s?.state === 'failed') {
    view = { state: 'failed', label: 'none', kind: null, name: null, path: null, ...savedFailure(s), at: s.at ?? null, dir };
  } else {
    view = { state: 'missing', label: 'none', kind: null, name: null, path: null, why: 'no Chrome, Chromium, Edge or Brave on this computer, and Kriya’s own Chromium is not installed yet', detail: null, fixCmd: null, at: null, dir };
  }
  cache = { at: now, view };
  return view;
}

/** For /healthz (no auth): the state and which browser, not its path. */
export function browserHealth(): Pick<BrowserView, 'state' | 'label' | 'kind' | 'name'> {
  const v = cache && Date.now() - cache.at < 5000 ? cache.view : browserView(defaultDeps(), Date.now(), PROBE_OK_TTL_MS);
  return { state: v.state, label: v.label, kind: v.kind, name: v.name };
}

/** Install Kriya's own Chromium when there is no browser (one at a time); `force`: Setup's Retry. */
export function installBrowser({ force = false, deps = defaultDeps() }: { force?: boolean; deps?: Deps } = {}): Promise<BrowserInstallResult> {
  const prefix = `${path.resolve(deps.stateDir)}::`;
  for (const k of probeCache.keys()) if (k.startsWith(prefix)) probeCache.delete(k);
  running ??= ensureBrowserInstalled({ ...deps, force, log: (l) => console.log(`[browser] ${l}`) })
    .then((res) => {
      if (res.browser?.path) {
        const key = probeKey(deps.stateDir, res.browser.path);
        if (res.state === 'ready') probeCache.set(key, { ok: true, at: Date.now() });
        else if (res.state === 'failed') probeCache.set(key, { ok: false, ...savedFailure(res), at: Date.now() });
      }
      return res;
    })
    .finally(() => {
      running = null;
      cache = null;
    });
  cache = null;
  return running;
}

/** The verb browser_install (the tool's first browser_open with no browser): the result, or "installing" after `waitMs`. */
export async function installForTool({ waitMs = 100_000, deps = defaultDeps() }: { waitMs?: number; deps?: Deps } = {}): Promise<BrowserInstallResult> {
  const p = installBrowser({ deps });
  let t: NodeJS.Timeout | undefined;
  const late = new Promise<BrowserInstallResult>((r) => (t = setTimeout(() => r({ state: 'installing', why: 'still installing', installed: false }), waitMs)));
  try {
    return await Promise.race([p, late]);
  } finally {
    clearTimeout(t);
  }
}
