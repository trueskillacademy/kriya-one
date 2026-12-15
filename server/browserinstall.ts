// NAT-BROWSER1 (0.5.3) · the web-browser tool's browser, for Setup and /healthz: which one is in use (an installed
// Chrome, Edge, Brave or Chromium, or Kriya's own Chromium), or why there is none; and installing Kriya's own when
// there is none: Setup's Retry (POST /api/one/browser/install) and the tool's first browser_open (the verb
// browser_install: the server runs the installer, outside the engine's sandbox). The logic and the state file
// (<agent>/tool-data/web-browser/browser-install.json, which the install scripts write too) are the tool's own:
// tools/web-browser/lib/browserfind.mjs and browserinstall.mjs.
import path from 'node:path';
import { browserLabel, kriyaBrowserDir, profileBrowser, type FoundBrowser } from '../tools/web-browser/lib/browserfind.mjs';
import { ensureBrowserInstalled, installCommand, readStatus, runInstaller, verifyBrowser, type BrowserInstallResult } from '../tools/web-browser/lib/browserinstall.mjs';
import { paths } from './config.ts';

export interface BrowserView {
  state: 'ready' | 'installing' | 'failed' | 'missing';
  /** "Google Chrome (installed on this computer)", "Kriya’s own Chromium", or "none". */
  label: string;
  kind: FoundBrowser['kind'] | null;
  name: string | null;
  path: string | null;
  why: string | null;
  at: number | null;
  /** Where Kriya's own Chromium goes. */
  dir: string;
}

export interface Deps {
  stateDir: string;
  find: () => FoundBrowser | null;
  install: (o: { log: (l: string) => void }) => Promise<void>;
  verify: (exe: string) => Promise<{ ok: boolean; why?: string }>;
}

const toolEnv = (): NodeJS.ProcessEnv => ({ ...process.env, KRIYA_RUNTIME: process.env.KRIYA_RUNTIME || 'native' });
export const defaultDeps = (): Deps => {
  const stateDir = process.env.WEB_BROWSER_STATE || path.join(paths.home, 'tool-data', 'web-browser');
  return {
    stateDir,
    // the one the tool runs: an existing profile stays on its browser (profileBrowser)
    find: () => profileBrowser(stateDir, { env: toolEnv() }),
    install: ({ log }) => runInstaller({ ...installCommand({ nodeModules: path.join(paths.appRoot, 'node_modules') }), log }),
    verify: (exe) => verifyBrowser(exe),
  };
};

let running: Promise<BrowserInstallResult> | null = null;
let cache: { at: number; view: BrowserView } | null = null;

/** Which browser, or why none (a few stat calls; kept 5 s for /healthz). */
export function browserView(deps: Deps = defaultDeps(), now = Date.now()): BrowserView {
  const b = deps.find();
  const s = readStatus(deps.stateDir);
  const dir = kriyaBrowserDir(toolEnv());
  let view: BrowserView;
  if (b) view = { state: 'ready', label: browserLabel(b), kind: b.kind, name: b.name, path: b.path, why: null, at: s?.at ?? null, dir };
  else if (running || s?.state === 'installing') view = { state: 'installing', label: 'none', kind: null, name: null, path: null, why: 'Kriya is installing its own Chromium', at: s?.at ?? null, dir };
  else if (s?.state === 'failed') view = { state: 'failed', label: 'none', kind: null, name: null, path: null, why: s.why ?? 'the install failed', at: s.at ?? null, dir };
  else view = { state: 'missing', label: 'none', kind: null, name: null, path: null, why: 'no Chrome, Chromium, Edge or Brave on this computer, and Kriya’s own Chromium is not installed yet', at: null, dir };
  cache = { at: now, view };
  return view;
}

/** For /healthz (no auth): the state and which browser, not its path. */
export function browserHealth(): Pick<BrowserView, 'state' | 'label' | 'kind' | 'name'> {
  const v = cache && Date.now() - cache.at < 5000 ? cache.view : browserView();
  return { state: v.state, label: v.label, kind: v.kind, name: v.name };
}

/** Install Kriya's own Chromium when there is no browser (one at a time); `force`: Setup's Retry. */
export function installBrowser({ force = false, deps = defaultDeps() }: { force?: boolean; deps?: Deps } = {}): Promise<BrowserInstallResult> {
  running ??= ensureBrowserInstalled({ ...deps, force, log: (l) => console.log(`[browser] ${l}`) }).finally(() => {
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
