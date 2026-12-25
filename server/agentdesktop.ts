// NAT-DESKCTL1 (0.5.9, stream desktop-setup):
// - Per-machine "desktop.beta" flag (default OFF), persisted in $UPA_HOME/.one/hosts/desktop-beta.json (0600).
// - Changed ONLY by the signed-in user in Settings (panel cookie + x-upa-panel token; never by assistant/worker).
// - Downloads pinned agent-desktop 1.4.1 on demand when turned on, verifies SHA-256 before unpack, and probes status.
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
import { paths } from './config.ts';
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

type FlagRecord = { 'desktop.beta': true; updatedAt: string };
type Store = { flags: Record<string, FlagRecord> };

function readStore(): Store {
  try {
    const j = JSON.parse(fs.readFileSync(flagFile(), 'utf8'));
    const flags: Record<string, FlagRecord> = {};
    for (const [k, v] of Object.entries(j?.flags ?? {})) {
      if (MACHINE_ID.test(k) && v && typeof v === 'object' && (v as any)['desktop.beta'] === true) {
        flags[k] = { 'desktop.beta': true, updatedAt: String((v as any).updatedAt ?? '') };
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
  setupChanged('desktop control');
}

export function isDesktopBetaOn(machineId = 'local'): boolean {
  if (!MACHINE_ID.test(machineId)) return false;
  return readStore().flags[machineId]?.['desktop.beta'] === true;
}

export function allDesktopBetaFlags(): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const k of Object.keys(readStore().flags)) out[k] = true;
  return out;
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
    throw new AgentDesktopError('Desktop control (Beta) can only be changed by the signed-in user in Settings.', 403);
  }
  if (!panelAuth.fromPanel(req)) {
    throw new AgentDesktopError('Desktop control (Beta) can only be changed by the signed-in user in Settings.', 403);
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
    const store = readStore();
    delete store.flags[machineId];
    writeStore(store);
    return desktopBetaView(opts);
  }

  if (machineId !== 'local') throw new AgentDesktopError('Desktop control (Beta) only works on the computer Kriya runs on, not on a joined one.', 409);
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
  const store = readStore();
  store.flags.local = { 'desktop.beta': true, updatedAt: new Date().toISOString() };
  writeStore(store);
  lastCheck = (await probeAgentDesktop({ ...opts, platform, arch, env })) as DesktopBetaCheck;
  return desktopBetaView(opts);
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
        ? `agent-desktop ${AGENT_DESKTOP_VERSION} is not installed yet. Turn the switch off and back on to download it.`
        : `Desktop control (Beta) is off. Turn the switch on to download agent-desktop ${AGENT_DESKTOP_VERSION} and check permissions.`,
      suggestion: null,
    };
    return desktopBetaView(opts);
  }

  lastCheck = (await probeAgentDesktop({ ...opts, platform, arch, env })) as DesktopBetaCheck;
  return desktopBetaView(opts);
}
