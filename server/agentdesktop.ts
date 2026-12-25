// Companion's part "work in my apps" (server/companion.ts; before it a switch of its own, Desktop control):
// - Per-machine "desktop.beta" flag (default OFF), persisted in $UPA_HOME/.one/hosts/desktop-beta.json (0600).
// - Changed ONLY by the signed-in user (panel cookie + x-upa-panel token; never by assistant/worker): "Set it up" in
//   Companion's window or its card in Settings. Companion switched off takes it along, and brings back only that.
// - Downloads pinned agent-desktop 1.4.1 on that click, verifies SHA-256 before unpack, and probes status.
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import {
  AGENT_DESKTOP_VERSION,
  AgentDesktopError,
  agentDesktopAsset,
  installAgentDesktop,
  probeAgentDesktop,
  resolveAgentDesktop,
} from '../tools/desktop/lib/agent-desktop-bin.mjs';
import { config, paths } from './config.ts';
import { downloads } from './downloads.ts';
import * as panelAuth from './panelauth.ts';
import { setupChanged } from './setupevents.ts';

export { AGENT_DESKTOP_VERSION, AgentDesktopError, agentDesktopAsset, resolveAgentDesktop };

export type DesktopBetaCheck = {
  at: string;
  ok: boolean;
  binaryOk: boolean;
  version: string | null;
  accessibility: 'granted' | 'denied' | 'unknown' | 'not_checked';
  screenRecording: 'granted' | 'denied' | 'unknown' | 'not_checked';
  summary: string;
  suggestion: string | null;
};

export type DesktopBetaView = {
  machine: string;
  flag: 'desktop.beta';
  on: boolean;
  beta: true;
  platform: string;
  arch: string;
  supported: boolean;
  version: string;
  asset: { name: string; url: string; sha256: string } | null;
  install: {
    state: 'not_installed' | 'downloading' | 'installed' | 'failed' | 'unsupported';
    path: string | null;
    version: string | null;
    why: string | null;
    loaded?: number;
    total?: number | null;
  };
  check: DesktopBetaCheck | null;
  /** macOS: the program its Accessibility list has to allow: the one that runs Kriya's server, not the app around it. */
  permission: { entry: string; path: string } | null;
  flags: Record<string, boolean>;
};

export type DesktopBetaOpts = {
  dir?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  arch?: string;
  pins?: Record<string, string>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

const MACHINE_ID = /^(local|[\w.-]{1,64})$/;
const flagFile = () => path.join(paths.home, '.one', 'hosts', 'desktop-beta.json');

/** withCompanion: off only because Companion is, not because the user said no to it. */
type FlagRecord = { 'desktop.beta': boolean; withCompanion?: true; updatedAt: string };
type Store = { flags: Record<string, FlagRecord> };

function readStore(): Store {
  try {
    const j = JSON.parse(fs.readFileSync(flagFile(), 'utf8'));
    const flags: Record<string, FlagRecord> = {};
    for (const [k, v] of Object.entries(j?.flags ?? {})) {
      const on = (v as any)?.['desktop.beta'];
      if (MACHINE_ID.test(k) && typeof on === 'boolean') {
        flags[k] = { 'desktop.beta': on, ...(!on && (v as any).withCompanion === true ? { withCompanion: true as const } : {}), updatedAt: String((v as any).updatedAt ?? '') };
      }
    }
    return { flags };
  } catch {
    return { flags: {} };
  }
}

function writeStore(store: Store) {
  const f = flagFile();
  fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2) + '\n', { mode: 0o600 });
  if (process.platform !== 'win32') fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, f);
  setupChanged('working in the apps of this computer');
}

export function isDesktopBetaOn(machineId = 'local'): boolean {
  if (!MACHINE_ID.test(machineId)) return false;
  return readStore().flags[machineId]?.['desktop.beta'] === true;
}

export function allDesktopBetaFlags(): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(readStore().flags)) if (v['desktop.beta']) out[k] = true;
  return out;
}

/** What the user last said about it: nothing yet, yes, no; 'paused': yes, and Companion is off. Earlier builds of 0.5.9 took the record away for a no. */
export function desktopChoice(): 'new' | 'on' | 'off' | 'paused' {
  const r = readStore().flags.local;
  if (r) return r['desktop.beta'] ? 'on' : r.withCompanion ? 'paused' : 'off';
  return fs.existsSync(flagFile()) ? 'off' : 'new';
}

function setLocal(on: boolean, withCompanion = false) {
  const store = readStore();
  store.flags.local = { 'desktop.beta': on, ...(withCompanion ? { withCompanion: true as const } : {}), updatedAt: new Date().toISOString() };
  writeStore(store);
}

/** Companion was switched off or on (companion.ts): off takes this along, on brings back what that took, never a no. */
export function followCompanion(on: boolean) {
  const was = desktopChoice();
  if (!on) offs++; // a download still on its way must not switch it on
  if (on ? was === 'paused' : was === 'on') setLocal(on, !on);
}

export function forgetDesktopBeta(machineId: string) {
  const s = readStore();
  if (s.flags[machineId]) {
    delete s.flags[machineId];
    writeStore(s);
  }
}

/**
 * Only the signed-in user on the Settings page may change desktop.beta.
 * Assistant and worker sessions carry Bearer tokens and never have a valid x-upa-panel token.
 */
export function assertSettingsUser(req: http.IncomingMessage) {
  if (req.headers.authorization) {
    throw new AgentDesktopError('Only the signed-in user can change this, in Settings or in Companion’s window.', 403);
  }
  if (!panelAuth.fromPanel(req)) {
    throw new AgentDesktopError('Only the signed-in user can change this, in Settings or in Companion’s window.', 403);
  }
}

/** How often it was switched off: a switch-on that waited for the download must not undo a later off. */
let offs = 0;
let inFlight: { promise: Promise<unknown>; loaded: number; total: number | null } | null = null;
let lastError: string | null = null;
let lastCheck: DesktopBetaCheck | null = null;

/** Tests only. */
export function _resetForTest() {
  inFlight = null;
  lastError = null;
  lastCheck = null;
  try {
    fs.rmSync(flagFile(), { force: true });
  } catch {
    // ignore
  }
}

function serverProgram() {
  let file = process.execPath;
  try {
    file = fs.realpathSync(file);
  } catch {}
  return { entry: path.basename(file), path: file };
}

export function desktopBetaView(opts: DesktopBetaOpts = {}): DesktopBetaView {
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const env = opts.env ?? process.env;
  const asset = agentDesktopAsset(platform, arch, env);
  const resolved = resolveAgentDesktop({ ...opts, platform, arch, env });
  const flags = allDesktopBetaFlags();
  const on = flags.local === true;

  let install: DesktopBetaView['install'];
  if (!asset) {
    install = {
      state: 'unsupported',
      path: null,
      version: null,
      why: `No official agent-desktop ${AGENT_DESKTOP_VERSION} release is published for ${platform}/${arch}.`,
    };
  } else if (inFlight) {
    install = {
      state: 'downloading',
      path: null,
      version: null,
      why: `Downloading agent-desktop ${AGENT_DESKTOP_VERSION}…`,
      loaded: inFlight.loaded,
      total: inFlight.total,
    };
  } else if (resolved.ok) {
    install = { state: 'installed', path: resolved.path, version: resolved.version, why: null };
  } else if (lastError) {
    install = { state: 'failed', path: null, version: null, why: lastError };
  } else {
    install = { state: 'not_installed', path: null, version: null, why: resolved.why };
  }

  return {
    machine: 'local',
    flag: 'desktop.beta',
    on,
    beta: true,
    platform,
    arch,
    supported: !!asset,
    version: AGENT_DESKTOP_VERSION,
    asset: asset ? { name: asset.name, url: asset.url, sha256: asset.sha256 } : null,
    install,
    check: lastCheck,
    permission: platform === 'darwin' ? serverProgram() : null,
    flags,
  };
}

/**
 * Turn "desktop.beta" on or off. On: only for `local`, the computer Kriya runs on (a joined one has no such driver).
 * Turning on for `local` downloads and SHA-256 verifies agent-desktop 1.4.1 first; if that fails, the flag stays OFF.
 */
export async function setDesktopBeta(machineId: string, on: unknown, opts: DesktopBetaOpts = {}): Promise<DesktopBetaView> {
  if (!MACHINE_ID.test(machineId)) throw new AgentDesktopError(`Invalid machine id: ${machineId}`, 400);
  if (typeof on !== 'boolean') throw new AgentDesktopError('on: true or false', 400);

  if (!on) {
    offs++;
    if (machineId === 'local') setLocal(false);
    else forgetDesktopBeta(machineId);
    return desktopBetaView(opts);
  }

  if (machineId !== 'local') throw new AgentDesktopError('Companion works in the apps of the computer Kriya runs on, not on a joined one.', 409);
  const before = offs;

  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const env = opts.env ?? process.env;
  const asset = agentDesktopAsset(platform, arch, env);
  if (!asset) {
    throw new AgentDesktopError(
      `No official agent-desktop ${AGENT_DESKTOP_VERSION} release is published for ${platform}/${arch}.`,
      501,
    );
  }

  lastError = null;
  const already = resolveAgentDesktop({ ...opts, platform, arch, env });
  if (already.ok) {
    downloads.dismiss('tool:agent-desktop');
  } else {
    if (inFlight) {
      await inFlight.promise;
    } else {
      downloads.start('tool:agent-desktop', {
        kind: 'tool',
        name: `agent-desktop ${AGENT_DESKTOP_VERSION}`,
        bytesTotal: 5 * 1024 * 1024,
        step: `Downloading ${asset.name}…`,
        retryTarget: '/api/one/desktop-beta',
      });
      const state = { loaded: 0, total: null as number | null, promise: null as unknown as Promise<unknown> };
      state.promise = installAgentDesktop({
        ...opts,
        platform,
        arch,
        env,
        onProgress: (loaded: number, total: number | null) => {
          state.loaded = loaded;
          state.total = total;
          downloads.progress('tool:agent-desktop', loaded, total ?? 5 * 1024 * 1024, `Downloading ${asset.name}…`);
        },
      })
        .then((res) => {
          downloads.done('tool:agent-desktop');
          return res;
        })
        .catch((err) => {
          lastError = err instanceof Error ? err.message : String(err);
          downloads.fail('tool:agent-desktop', err);
          throw err;
        })
        .finally(() => {
          inFlight = null;
        });
      inFlight = state;
      await state.promise;
    }
  }

  if (offs !== before) return desktopBetaView(opts);
  setLocal(true);
  lastCheck = (await probeAgentDesktop({ ...opts, platform, arch, env })) as DesktopBetaCheck;
  return desktopBetaView(opts);
}

export type DesktopSetup = {
  /** new: never set up; off: the user said no to it; missing: on, but its program is gone; permission: the system refuses it. */
  state: 'ready' | 'new' | 'off' | 'downloading' | 'failed' | 'missing' | 'permission' | 'unsupported';
  why: string | null;
  /** Of the download, 0 to 100. */
  percent: number | null;
  platform: string;
  permission: DesktopBetaView['permission'];
};

/** Where the set-up stands, for Companion's window and its card in Settings. The system is asked again unless its last answer is younger than maxAgeMs. */
export async function desktopSetup({ maxAgeMs = 0 } = {}): Promise<DesktopSetup> {
  let v = desktopBetaView();
  const on = v.on && v.install.state === 'installed';
  if (on && !(lastCheck && Date.now() - Date.parse(lastCheck.at) < maxAgeMs)) {
    const seen = await Promise.race([probeAgentDesktop().catch(() => null), new Promise<null>((r) => setTimeout(r, 3000, null).unref())]);
    if (seen) lastCheck = seen as DesktopBetaCheck;
    v = desktopBetaView();
  }
  const { install, check } = v;
  const said = desktopChoice();
  const state = config.runtime !== 'native' || install.state === 'unsupported' ? 'unsupported'
    : install.state === 'downloading' ? 'downloading'
      : install.state === 'failed' ? 'failed'
        : said === 'off' ? 'off'
          : said !== 'on' ? 'new'
            : install.state !== 'installed' ? 'missing'
              : check?.accessibility === 'denied' ? 'permission'
                : 'ready';
  return {
    state,
    why: config.runtime !== 'native' ? 'This kind of Kriya install can’t use this computer’s apps.' : state === 'permission' ? check!.suggestion : state === 'ready' ? null : install.why,
    percent: install.state === 'downloading' && install.total ? Math.min(100, Math.round(((install.loaded ?? 0) / install.total) * 100)) : null,
    platform: v.platform,
    permission: v.permission,
  };
}

/** Always runs a fresh check and returns a visible result for the "Check again" button. */
export async function checkDesktopBeta(opts: DesktopBetaOpts = {}): Promise<DesktopBetaView> {
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const env = opts.env ?? process.env;
  const asset = agentDesktopAsset(platform, arch, env);
  const at = new Date().toISOString();

  if (!asset) {
    lastCheck = {
      at,
      ok: false,
      binaryOk: false,
      version: null,
      accessibility: 'not_checked',
      screenRecording: 'not_checked',
      summary: `No official agent-desktop ${AGENT_DESKTOP_VERSION} release is published for ${platform}/${arch}.`,
      suggestion: null,
    };
    return desktopBetaView(opts);
  }

  const resolved = resolveAgentDesktop({ ...opts, platform, arch, env });
  if (!resolved.ok) {
    const on = isDesktopBetaOn('local');
    lastCheck = {
      at,
      ok: false,
      binaryOk: false,
      version: null,
      accessibility: 'not_checked',
      screenRecording: 'not_checked',
      summary: on
        ? `The program for it (agent-desktop ${AGENT_DESKTOP_VERSION}) is not here. Press “Set it up” to download it.`
        : 'This is not set up yet. Press “Set it up”.',
      suggestion: null,
    };
    return desktopBetaView(opts);
  }

  lastCheck = (await probeAgentDesktop({ ...opts, platform, arch, env })) as DesktopBetaCheck;
  return desktopBetaView(opts);
}
