#!/usr/bin/env node
// D13 · Kriya Native (Linux + macOS + Windows): zero-Docker entry point for running Kriya One directly with Node.js.
// Sets KRIYA_RUNTIME=native and parameterized paths (KRIYA_APP_ROOT, KRIYA_AGENT_ROOT / UPA_HOME, KRIYA_SHARED_ROOT),
// binds 127.0.0.1:<port> (panel) + 127.0.0.1:<port+100> (canvas), probes the OS native guard (Linux bwrap+seccomp+scope,
// macOS Seatbelt sandbox-exec, or Windows kriya-win-guard.exe), and starts server/main.ts cleanly with zero Docker/Colima/WSL2.
//
// Usage:
//   node scripts/native-start.mjs [--name assistant] [--port 8810] [--bind 127.0.0.1]
//                                 [--data ~/Kriya] [--share PATH[:NAME][:ro]]
//                                 [--memory 4G] [--tasks-max 4096] [--unguarded]
//                                 [--no-agents] [--check] [--print-unit] [--print-plist]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { nativeGuardStatus, validateMemoryMax, validateTasksMax, winGuardBin } from '../server/nativeguard.ts';
import { onPath } from '../server/safeenv.ts';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const expandHome = (p, platform = process.platform, homeDir = process.env.USERPROFILE || process.env.HOME || os.homedir()) => {
  if (!p) return '';
  const pm = platform === 'win32' ? path.win32 : path;
  if (p === '~') return pm.normalize(homeDir);
  if (p.startsWith('~/') || p.startsWith('~\\')) return pm.normalize(pm.join(homeDir, p.slice(2)));
  return platform === 'win32' ? pm.normalize(p.replace(/\//g, '\\')) : path.resolve(p);
};

/** Parse a Node.js version string and report whether it meets >=22.6 and needs --experimental-strip-types (22.6..22.17 or 23.0..23.5). */
export function checkNodeVersion(version = process.versions.node) {
  const m = String(version || '').trim().match(/^v?(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!m) return { ok: false, major: 0, minor: 0, needsStripTypes: false };
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const ok = major > 22 || (major === 22 && minor >= 6);
  const needsStripTypes = (major === 22 && minor >= 6 && minor <= 17) || (major === 23 && minor < 6);
  return { ok, major, minor, needsStripTypes };
}

/** Merge --experimental-strip-types --no-warnings into NODE_OPTIONS when Node requires explicit type-stripping flags. */
export function mergeStripTypesNodeOptions(existing = '', version = process.versions.node) {
  if (!checkNodeVersion(version).needsStripTypes) return existing;
  const parts = String(existing || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.includes('--experimental-strip-types')) parts.push('--experimental-strip-types');
  if (!parts.includes('--no-warnings')) parts.push('--no-warnings');
  return parts.join(' ');
}

/** Extract the host folder path from PATH[:NAME][:ro|rw], preserving Windows drive letters (C:\Users\me\Docs:docs:ro). */
export function parseShareHostPath(spec, platform = process.platform) {
  let s = String(spec || '').trim();
  if (!s) return '';
  if (s.endsWith(':ro') || s.endsWith(':rw')) s = s.slice(0, -3);
  const lastColon = s.lastIndexOf(':');
  // Drive letter colon is at index 1 on Windows (e.g. C:\...); only strip trailing :name when after index 1 with no slashes.
  if (lastColon > (platform === 'win32' ? 1 : 0) && !/[\\/]/.test(s.slice(lastColon + 1))) {
    s = s.slice(0, lastColon);
  }
  return s;
}

/** Escape XML special characters for safe launchd plist values. */
export function xmlEscape(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Escape a value for systemd unit directives (`Environment=`, `WorkingDirectory=`, `EnvironmentFile=`, `ExecStart=`) (L17). */
export function systemdQuote(value) {
  const s = String(value ?? '');
  const escaped = s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%');
  if (/[\s"'$`\\;%]/.test(s)) return `"${escaped}"`;
  return escaped;
}

/** A path for a directive that takes it literally to the end of the line (ConditionPathExists=): only % is special. */
export function systemdPath(value) {
  return String(value ?? '').replace(/%/g, '%%');
}

/** Format a systemd `Environment=` directive safely for values with spaces, `$`, quotes, or `%` (L17). */
export function systemdEnvLine(key, value) {
  const s = String(value ?? '');
  if (/[\s"'$`\\;%]/.test(s)) {
    const escaped = s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%');
    return `Environment="${key}=${escaped}"`;
  }
  return `Environment=${key}=${s}`;
}

/** Read saved KRIYA_ONE_SHARES from an existing instance kriya-one.env when not passed on CLI (L16). */
export function readSavedShares(instanceDir, env = process.env) {
  if (env.KRIYA_ONE_SHARES?.trim()) {
    return env.KRIYA_ONE_SHARES.split('|').map((s) => s.trim()).filter(Boolean);
  }
  try {
    const raw = fs.readFileSync(path.join(instanceDir, 'kriya-one.env'), 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      if (!line || line.startsWith('#')) continue;
      const idx = line.indexOf('=');
      if (idx <= 0) continue;
      const k = line.slice(0, idx).trim();
      if (k !== 'KRIYA_ONE_SHARES') continue;
      let v = line.slice(idx + 1).trim();
      if ((v.startsWith("'") && v.endsWith("'")) || (v.startsWith('"') && v.endsWith('"'))) {
        v = v.slice(1, -1).replace(/'\\''/g, "'");
      }
      return v.split('|').map((s) => s.trim()).filter(Boolean);
    }
  } catch {}
  return [];
}

/** O6: Collect panel and canvas ports already assigned to sibling instances under `dataBase`. */
export function findUsedInstancePorts(dataBase, excludeName = '') {
  const used = new Set();
  if (!dataBase || !fs.existsSync(dataBase)) return used;
  let entries = [];
  try {
    entries = fs.readdirSync(dataBase, { withFileTypes: true });
  } catch {
    return used;
  }
  for (const ent of entries) {
    if (!ent.isDirectory() || ent.name === excludeName) continue;
    const envFile = path.join(dataBase, ent.name, 'kriya-one.env');
    if (!fs.existsSync(envFile)) continue;
    try {
      const raw = fs.readFileSync(envFile, 'utf8');
      for (const line of raw.split(/\r?\n/)) {
        const m = line.match(/^(KRIYA_ONE_PORT|UPA_PORT|KRIYA_ONE_CANVAS_PORT|UPA_CANVAS_PORT)=['"]?(\d+)['"]?/);
        if (m) {
          const p = Number(m[2]);
          if (Number.isInteger(p) && p >= 1024 && p <= 65535) {
            used.add(p);
            if (m[1] === 'KRIYA_ONE_PORT' || m[1] === 'UPA_PORT') used.add(p + 100);
          }
        }
      }
    } catch {}
  }
  return used;
}

/** O6: Probe whether a TCP port is currently free on `host`. */
export function isPortFree(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, host);
  });
}

/**
 * O6: Pick an available `(port, port + 100)` pair, avoiding both active TCP listeners and ports reserved
 * by sibling instances under `dataBase`. Returns `{ port, canvasPort, collided, skipped }`.
 */
export async function pickAvailablePortPair({
  startPort = 8810,
  bind = '127.0.0.1',
  dataBase = '',
  excludeName = '',
  usedPorts = null,
  maxAttempts = 50,
  probe = isPortFree,
} = {}) {
  const reserved = usedPorts instanceof Set ? usedPorts : findUsedInstancePorts(dataBase, excludeName);
  const skipped = [];
  for (let i = 0; i < maxAttempts; i++) {
    const cand = startPort + i;
    const canvas = cand + 100;
    if (canvas > 65535) break;
    if (reserved.has(cand) || reserved.has(canvas)) {
      skipped.push(cand);
      continue;
    }
    const panelOk = await probe(cand, bind);
    const canvasOk = panelOk ? await probe(canvas, bind) : false;
    if (panelOk && canvasOk) {
      return { port: cand, canvasPort: canvas, collided: cand !== startPort, skipped };
    }
    skipped.push(cand);
  }
  throw new Error(`no free port pair (port, port+100) found starting at ${startPort} on ${bind}`);
}

/** NAT-NOTMUX1: the Mac and Linux apps' bundled tmux (scripts/build-tmux.sh), first on the service PATH. */
export const bundledTmuxBin = (appRoot) => {
  const dir = appRoot ? path.join(appRoot, 'vendor', 'tmux', 'bin') : '';
  return dir && fs.existsSync(path.join(dir, 'tmux')) ? dir : '';
};

/**
 * The folders of a Mac install kept apart from the usual one, for its LaunchAgent: without them its rollback from
 * Settings aims at /Applications and ~/Library/LaunchAgents. TMUX_TMPDIR only together with a LaunchAgents folder of
 * its own: one from the user's shell alone would hide the sessions that already run.
 */
export function ownMacFolders(env = process.env) {
  const keys = ['KRIYA_APPLICATIONS', 'KRIYA_LAUNCH_AGENTS_DIR', ...(env.KRIYA_LAUNCH_AGENTS_DIR ? ['TMUX_TMPDIR'] : [])];
  return Object.fromEntries(keys.filter((k) => env[k]).map((k) => [k, env[k]]));
}

/** Generate a macOS launchd LaunchAgent plist (~/Library/LaunchAgents/in.getkriya.one.<name>.plist). */
export function renderLaunchdPlist(opts) {
  const {
    name,
    appRoot,
    instanceDir,
    nodeBin,
    port,
    bind,
    shares = [],
    unguarded = false,
    noAgents = false,
    home = '',
    lang = 'en_US.UTF-8',
    lcAll = '',
    nodeVersion = process.versions.node,
    ownFolders = {},
  } = opts;
  const label = `in.getkriya.one.${name}`;
  const agentRoot = path.join(instanceDir, 'agent');
  const sharedRoot = path.join(instanceDir, 'shared');
  const logsDir = path.join(instanceDir, 'logs');
  const fileRoots = [...new Set([sharedRoot, ...shares.map((s) => parseShareHostPath(s, 'darwin')).filter(Boolean).map((p) => expandHome(p, 'darwin', home || os.homedir()))])];
  const nodeDir = nodeBin ? path.dirname(nodeBin) : '';
  const userHome = home || process.env.HOME || os.homedir();
  const kriyaBin = path.join(path.dirname(instanceDir), 'bin');
  const userCliDirs = userHome
    ? [path.join(userHome, '.local', 'bin'), path.join(userHome, '.npm-global', 'bin'), path.join(userHome, '.claude', 'local')]
    : [];
  const pathParts = [...new Set([bundledTmuxBin(appRoot), nodeDir, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin', kriyaBin, ...userCliDirs].filter(Boolean))];
  const nodeOptions = mergeStripTypesNodeOptions('', nodeVersion);
  const envEntries = [
    ['PATH', pathParts.join(':')],
    ...(home ? [['HOME', home]] : []),
    ['LANG', lang || 'en_US.UTF-8'],
    ['LC_ALL', lcAll || lang || 'en_US.UTF-8'],
    ...(nodeOptions ? [['NODE_OPTIONS', nodeOptions]] : []),
    ['NODE_USE_SYSTEM_CA', '1'], // NAT-TLS1: the OS trust store too (a company proxy's root)
    ['KRIYA_RUNTIME', 'native'],
    ['KRIYA_MODE', 'one'],
    ['KRIYA_APP_ROOT', appRoot],
    ['KRIYA_ONE_NAME', name],
    // NAT-UPD2: the data folder, as the systemd unit has it: without it a --data instance's VS Code (and the rest that
    // reads KRIYA_DIR) went to ~/Kriya.
    ['KRIYA_DIR', path.dirname(instanceDir)],
    ['KRIYA_AGENT_ROOT', agentRoot],
    ['UPA_HOME', agentRoot],
    ['KRIYA_SHARED_ROOT', sharedRoot],
    ['UPA_SHARED_DIR', sharedRoot],
    ['KRIYA_VOICE_ENGINE_DIR', path.join(path.dirname(instanceDir), 'engine')],
    ['UPA_NODE_MODULES', path.join(appRoot, 'node_modules')],
    ['UPA_FILE_ROOTS', fileRoots.join(':')],
    ['UPA_HOST', bind],
    ['UPA_PORT', String(port)],
    ['UPA_CANVAS_PORT', String(port + 100)],
    ['KRIYA_ONE_PORT', String(port)],
    ['KRIYA_ONE_BIND', bind],
    ['KRIYA_ONE_NETWORK', 'host'],
    ['UPA_TMUX_SOCKET', `kriya-one-${name}`],
    ...(shares.length ? [['KRIYA_ONE_SHARES', shares.join('|')]] : []),
    ...(unguarded ? [['KRIYA_NATIVE_GUARD', 'unguarded']] : []),
    ...(noAgents ? [['UPA_NO_AGENTS', '1']] : []),
    ...Object.entries(ownFolders),
  ];
  const envXml = envEntries
    .map(([k, v]) => `    <key>${xmlEscape(k)}</key>\n    <string>${xmlEscape(v)}</string>`)
    .join('\n');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    `  <string>${xmlEscape(label)}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    `    <string>${xmlEscape(nodeBin)}</string>`,
    `    <string>${xmlEscape(path.join(appRoot, 'server', 'main.ts'))}</string>`,
    '  </array>',
    // NAT-UPG1: the instance folder, never the app: an in-place upgrade deletes the bundle, and the tmux server the
    // backend starts would keep it as its cwd.
    '  <key>WorkingDirectory</key>',
    `  <string>${xmlEscape(instanceDir)}</string>`,
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    envXml,
    '  </dict>',
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>KeepAlive</key>',
    '  <dict>',
    '    <key>SuccessfulExit</key>',
    '    <false/>',
    '  </dict>',
    '  <key>ThrottleInterval</key>',
    '  <integer>3</integer>',
    '  <key>StandardOutPath</key>',
    `  <string>${xmlEscape(path.join(logsDir, 'server.log'))}</string>`,
    '  <key>StandardErrorPath</key>',
    `  <string>${xmlEscape(path.join(logsDir, 'server.err.log'))}</string>`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

/** Generate a systemd --user service unit for a native Kriya One instance (kriya-one-<name>.service). */
export function renderSystemdUnit(opts) {
  const { name, appRoot, instanceDir, nodeBin, port, bind, shares = [], memoryMax, tasksMax, unguarded, noAgents = false, home = '', nodeVersion = process.versions.node } = opts;
  const envFile = path.join(instanceDir, 'kriya-one.env');
  const agentRoot = path.join(instanceDir, 'agent');
  const sharedRoot = path.join(instanceDir, 'shared');
  const kriyaBase = path.dirname(instanceDir);
  const kriyaBin = path.join(kriyaBase, 'bin');
  const nodeDir = nodeBin ? path.dirname(nodeBin) : '';
  const userHome = home || process.env.HOME || os.homedir();
  const fileRoots = [...new Set([sharedRoot, ...shares.map((s) => parseShareHostPath(s, 'linux')).filter(Boolean).map((p) => expandHome(p, 'linux', userHome))])];
  const userCliDirs = userHome
    ? [path.join(userHome, '.local', 'bin'), path.join(userHome, '.npm-global', 'bin'), path.join(userHome, '.claude', 'local')]
    : [];
  const pathParts = [...new Set([bundledTmuxBin(appRoot), nodeDir, kriyaBin, ...userCliDirs, '/usr/local/bin', '/usr/bin', '/bin'].filter(Boolean))];
  const nodeOptions = mergeStripTypesNodeOptions('', nodeVersion);
  const lines = [
    '[Unit]',
    `Description=Kriya One Native (${name})`,
    'After=network-online.target',
    'Wants=network-online.target',
    // NAT-D1: an app that is gone (the .deb removed, an AppImage copy pruned) skips the unit instead of failing it
    // (203/EXEC every RestartSec=3 forever: the default limit, 5 starts in 10 s, is never reached); any other failure
    // loop stops after 10 starts in 5 min (kriya-native.sh start resets it).
    'StartLimitIntervalSec=300',
    'StartLimitBurst=10',
    ...(nodeBin ? [`ConditionPathExists=${systemdPath(nodeBin)}`] : []),
    `ConditionPathExists=${systemdPath(path.join(appRoot, 'server', 'main.ts'))}`,
    '',
    '[Service]',
    'Type=simple',
    `WorkingDirectory=${systemdQuote(instanceDir)}`, // NAT-UPG1: never the app folder an upgrade replaces
    `EnvironmentFile=-${systemdQuote(envFile)}`,
    systemdEnvLine('PATH', pathParts.join(':')),
    'Environment=NODE_USE_SYSTEM_CA=1', // NAT-TLS1
    'Environment=KRIYA_RUNTIME=native',
    'Environment=KRIYA_MODE=one',
    systemdEnvLine('KRIYA_APP_ROOT', appRoot),
    systemdEnvLine('KRIYA_ONE_NAME', name),
    systemdEnvLine('KRIYA_DIR', kriyaBase),
    systemdEnvLine('KRIYA_AGENT_ROOT', agentRoot),
    systemdEnvLine('UPA_HOME', agentRoot),
    systemdEnvLine('KRIYA_SHARED_ROOT', sharedRoot),
    systemdEnvLine('UPA_SHARED_DIR', sharedRoot),
    systemdEnvLine('KRIYA_VOICE_ENGINE_DIR', path.join(kriyaBase, 'engine')),
    systemdEnvLine('UPA_FILE_ROOTS', fileRoots.join(':')),
    systemdEnvLine('UPA_HOST', bind),
    `Environment=UPA_PORT=${port}`,
    `Environment=UPA_CANVAS_PORT=${port + 100}`,
    `Environment=KRIYA_ONE_PORT=${port}`,
    systemdEnvLine('KRIYA_ONE_BIND', bind),
    'Environment=KRIYA_ONE_NETWORK=host',
    systemdEnvLine('UPA_TMUX_SOCKET', `kriya-one-${name}`),
    ...(shares.length ? [systemdEnvLine('KRIYA_ONE_SHARES', shares.join('|'))] : []),
    ...(nodeOptions ? [systemdEnvLine('NODE_OPTIONS', nodeOptions)] : []),
    ...(unguarded ? ['Environment=KRIYA_NATIVE_GUARD=unguarded'] : []),
    ...(noAgents ? ['Environment=UPA_NO_AGENTS=1'] : []),
    `ExecStart=${systemdQuote(nodeBin)} ${systemdQuote(path.join(appRoot, 'server', 'main.ts'))}`,
    'Restart=on-failure',
    'RestartPreventExitStatus=78',
    'RestartSec=3',
    'KillMode=control-group',
    'TimeoutStopSec=15',
    ...(tasksMax ? [`TasksMax=${tasksMax}`] : []),
    ...(memoryMax ? [`MemoryMax=${memoryMax}`] : []),
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ];
  return lines.join('\n');
}

/** Build the runtime environment for a native Kriya One instance (pure helper for tests & launcher). */
export function buildNativeEnv(opts, baseEnv = process.env, platform = process.platform) {
  const { name, appRoot, instanceDir, port, bind, shares = [], unguarded = false, noAgents = false, memoryMax = '', tasksMax = 0, nodeVersion = process.versions.node } = opts;
  const win = platform === 'win32';
  const pm = win ? path.win32 : path;
  const delim = win ? ';' : ':';
  const homeDir = win ? baseEnv.USERPROFILE || baseEnv.HOME || os.homedir() : baseEnv.HOME || os.homedir();
  const agentRoot = pm.join(instanceDir, 'agent');
  const sharedRoot = pm.join(instanceDir, 'shared');
  const fileRoots = [sharedRoot, ...shares.map((s) => parseShareHostPath(s, platform)).filter(Boolean).map((p) => expandHome(p, platform, homeDir))];
  const mergedNodeOpts = mergeStripTypesNodeOptions(baseEnv.NODE_OPTIONS || '', nodeVersion);
  const basePathParts = String(baseEnv.PATH || (win ? baseEnv.Path || '' : '')).split(delim).filter(Boolean);
  const nodeDir = opts.nodeBin ? pm.dirname(opts.nodeBin) : platform === process.platform ? pm.dirname(process.execPath) : '';
  const kriyaBin = pm.join(pm.dirname(instanceDir), 'bin');
  const extraPath = win
    ? [
        kriyaBin,
        nodeDir,
        pm.join(homeDir, '.local', 'bin'),
        pm.join(homeDir, '.npm-global'),
        pm.join(homeDir, '.claude', 'local'),
        ...(baseEnv.APPDATA ? [pm.join(baseEnv.APPDATA, 'npm')] : []),
      ]
    : [
        kriyaBin,
        nodeDir,
        pm.join(homeDir, '.local', 'bin'),
        pm.join(homeDir, '.npm-global', 'bin'),
        pm.join(homeDir, '.claude', 'local'),
        ...(platform === 'darwin' ? ['/opt/homebrew/bin', '/usr/local/bin'] : []),
      ];
  const mergedPath = [...new Set([...(win ? [] : [bundledTmuxBin(appRoot)]), kriyaBin, ...basePathParts, ...extraPath].filter(Boolean))].join(delim);
  const posixLang = !win && baseEnv.LANG?.trim() && !/^(?:C|POSIX)$/i.test(baseEnv.LANG.trim()) ? baseEnv.LANG.trim() : 'en_US.UTF-8';
  const posixLcAll = !win && baseEnv.LC_ALL?.trim() && !/^(?:C|POSIX)$/i.test(baseEnv.LC_ALL.trim()) ? baseEnv.LC_ALL.trim() : posixLang;
  return {
    ...baseEnv,
    PATH: mergedPath,
    ...(!win ? { LANG: posixLang, LC_ALL: posixLcAll } : {}),
    ...(mergedNodeOpts ? { NODE_OPTIONS: mergedNodeOpts } : {}),
    NODE_USE_SYSTEM_CA: baseEnv.NODE_USE_SYSTEM_CA === '0' ? '0' : '1', // NAT-TLS1
    KRIYA_RUNTIME: 'native',
    KRIYA_MODE: 'one',
    KRIYA_APP_ROOT: appRoot,
    KRIYA_ONE_NAME: name,
    KRIYA_AGENT_ROOT: agentRoot,
    UPA_HOME: agentRoot,
    KRIYA_SHARED_ROOT: sharedRoot,
    UPA_SHARED_DIR: sharedRoot,
    KRIYA_VOICE_ENGINE_DIR: baseEnv.KRIYA_VOICE_ENGINE_DIR || pm.join(pm.dirname(instanceDir), 'engine'),
    UPA_NODE_MODULES: pm.join(appRoot, 'node_modules'),
    UPA_FILE_ROOTS: [...new Set(fileRoots)].join(delim),
    UPA_HOST: bind,
    UPA_PORT: String(port),
    UPA_CANVAS_PORT: String(port + 100),
    KRIYA_ONE_PORT: String(port),
    KRIYA_ONE_BIND: bind,
    KRIYA_ONE_NETWORK: 'host',
    UPA_TMUX_SOCKET: `kriya-one-${name}`,
    ...(shares.length ? { KRIYA_ONE_SHARES: shares.join('|') } : {}),
    ...(unguarded ? { KRIYA_NATIVE_GUARD: 'unguarded' } : {}),
    ...(noAgents ? { UPA_NO_AGENTS: '1' } : {}),
    ...(memoryMax ? { KRIYA_NATIVE_MEMORY_MAX: memoryMax } : {}),
    ...(tasksMax ? { KRIYA_NATIVE_TASKS_MAX: String(tasksMax) } : {}),
  };
}

function usage() {
  console.log(`Kriya One Native Launcher (D13 — Zero Docker, Linux, macOS & Windows)
Usage: node scripts/native-start.mjs [options]
  --name NAME          Instance name (default: assistant; data in ~/Kriya/NAME)
  --port PORT          Panel port (default: 8810; canvas on PORT+100)
  --bind ADDR          Bind address (default: 127.0.0.1)
  --data DIR           Base data directory (default: ~/Kriya or $KRIYA_DIR)
  --share SPEC         Extra shared folder PATH[:NAME][:ro] (repeatable)
  --memory SIZE        Optional systemd MemoryMax (Linux: e.g. 4G, 50%, off)
  --tasks-max N        Worker scope TasksMax (Linux default: 4096)
  --unguarded          Explicitly allow unguarded workers if OS sandbox is unavailable
  --no-agents          Start HTTP panel/canvas only (no master/worker agent sessions)
  --check              Print prerequisites & native guard status and exit
  --pick-port          Find and print the next free port pair (port, port+100) and exit
  --auto-port          Automatically shift to the next free port pair on collision
  --print-unit         Print Linux systemd --user unit (kriya-one-<name>.service) and exit
  --print-plist        Print macOS launchd LaunchAgent plist (in.getkriya.one.<name>.plist) and exit
  -h, --help           Show this help`);
}

async function main() {
  const { values } = parseArgs({
    options: {
      name: { type: 'string', default: process.env.KRIYA_ONE_NAME || 'assistant' },
      port: { type: 'string', default: process.env.KRIYA_ONE_PORT || process.env.UPA_PORT || '8810' },
      bind: { type: 'string', default: process.env.KRIYA_ONE_BIND || '127.0.0.1' },
      data: { type: 'string', default: process.env.KRIYA_DIR || path.join(os.homedir(), 'Kriya') },
      share: { type: 'string', multiple: true, default: [] },
      memory: { type: 'string', default: process.env.KRIYA_NATIVE_MEMORY_MAX || '' },
      'tasks-max': { type: 'string', default: process.env.KRIYA_NATIVE_TASKS_MAX || '' },
      unguarded: { type: 'boolean', default: process.env.KRIYA_NATIVE_GUARD === 'unguarded' },
      'no-agents': { type: 'boolean', default: process.env.UPA_NO_AGENTS === '1' },
      check: { type: 'boolean', default: false },
      'pick-port': { type: 'boolean', default: false },
      'auto-port': { type: 'boolean', default: false },
      'print-unit': { type: 'boolean', default: false },
      'print-plist': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (values.help) {
    usage();
    process.exit(0);
  }

  const name = String(values.name).trim();
  if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(name)) {
    console.error(`kriya-native: invalid --name "${name}" (use a-z, 0-9, -, up to 31 chars)`);
    process.exit(2);
  }
  let port = Number(values.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65000) {
    console.error(`kriya-native: invalid --port "${values.port}" (must be 1024..65000)`);
    process.exit(2);
  }
  const bind = String(values.bind).trim();
  const dataBase = expandHome(String(values.data));
  const instanceDir = path.join(dataBase, name);
  const memoryMax = values.memory ? validateMemoryMax(values.memory) : '';
  const tasksMax = values['tasks-max'] ? validateTasksMax(Number(values['tasks-max'])) : 0;

  if (values['pick-port']) {
    const picked = await pickAvailablePortPair({ startPort: port, bind, dataBase, excludeName: name });
    process.stdout.write(`${picked.port}\n`);
    process.exit(0);
  }

  const shares = values.share.length ? values.share : readSavedShares(instanceDir);

  if (values['print-unit']) {
    process.stdout.write(
      renderSystemdUnit({
        name,
        appRoot: APP_ROOT,
        instanceDir,
        nodeBin: process.execPath,
        port,
        bind,
        shares,
        memoryMax,
        tasksMax: tasksMax || 4096,
        unguarded: values.unguarded,
        noAgents: values['no-agents'],
      }),
    );
    process.exit(0);
  }

  if (values['print-plist']) {
    process.stdout.write(
      renderLaunchdPlist({
        name,
        appRoot: APP_ROOT,
        instanceDir,
        nodeBin: process.execPath,
        port,
        bind,
        shares,
        unguarded: values.unguarded,
        noAgents: values['no-agents'],
        home: os.homedir(),
        ownFolders: ownMacFolders(),
      }),
    );
    process.exit(0);
  }

  const isWin = process.platform === 'win32';
  const nv = checkNodeVersion(process.versions.node);
  const searchPath =
    process.platform === 'darwin'
      ? `${process.env.PATH || ''}:/opt/homebrew/bin:/usr/local/bin`
      : process.env.PATH;
  const tmux = isWin ? null : onPath('tmux', [bundledTmuxBin(APP_ROOT), searchPath].join(':'));
  const jq = isWin ? null : onPath('jq', searchPath);
  const winGuard = isWin ? winGuardBin(process.env, APP_ROOT) : null;
  const ng = nativeGuardStatus(true);
  // X11 & X8: tmux and jq are strictly optional in Kriya Native (built-in DirectSessionHost + pure-Node hooks).
  const prereqsOk = nv.ok;

  if (values.check) {
    console.log(
      JSON.stringify(
        {
          ok: prereqsOk,
          runtime: 'native',
          platform: process.platform,
          arch: process.arch,
          node: process.versions.node,
          tmux: tmux || null,
          jq: jq || null,
          ...(isWin ? { winGuard: winGuard || null } : {}),
          appRoot: APP_ROOT,
          instanceDir,
          guard: {
            available: ng.available,
            backend: ng.backend,
            mode: ng.mode,
            bwrap: ng.bwrap,
            ...(ng.seatbelt ? { seatbelt: ng.seatbelt } : {}),
            seccomp: ng.seccomp,
            systemdScope: ng.systemdScope,
            ...(ng.jobObject !== undefined ? { jobObject: ng.jobObject } : {}),
            ...(ng.restrictedToken !== undefined ? { restrictedToken: ng.restrictedToken } : {}),
            reason: ng.reason,
            hint: ng.hint,
            // NAT-LNX1: the Linux sandbox diagnosis (the userns sysctl, the AppArmor profile, the probe, the fix).
            ...(ng.linux ? { linux: ng.linux } : {}),
          },
        },
        null,
        2,
      ),
    );
    process.exit(prereqsOk ? 0 : 1);
  }

  if (!nv.ok) {
    console.error(`kriya-native: Node.js >= 22.6 required (24+ recommended; have ${process.versions.node})`);
    process.exit(1);
  }
  if (!isWin) {
    for (const [bin, found] of [['tmux', tmux], ['jq', jq]]) {
      if (!found) {
        console.error(`kriya-native: optional ${bin} not found on PATH (continuing with built-in Node runtime)`);
      }
    }
  }

  // O6: Detect port collision when launching a second named instance (or when --auto-port is enabled).
  const autoPort = values['auto-port'] || (name !== 'assistant' && !process.env.KRIYA_ONE_PORT && !fs.existsSync(path.join(instanceDir, 'kriya-one.env')));
  if (autoPort) {
    const picked = await pickAvailablePortPair({ startPort: port, bind, dataBase, excludeName: name });
    if (picked.collided) {
      console.log(`kriya-native: port ${port} is already in use; selected free pair ${picked.port} / ${picked.canvasPort} for "${name}"`);
      port = picked.port;
    }
  }

  // Ensure instance layout under ~/Kriya/<name>/{agent,shared,logs}
  const agentRoot = path.join(instanceDir, 'agent');
  const sharedRoot = path.join(instanceDir, 'shared');
  const logsDir = path.join(instanceDir, 'logs');
  fs.mkdirSync(agentRoot, { recursive: true, mode: 0o750 });
  fs.mkdirSync(path.join(agentRoot, '.one'), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(agentRoot, 'state'), { recursive: true, mode: 0o700 });
  fs.mkdirSync(sharedRoot, { recursive: true, mode: 0o755 });
  fs.mkdirSync(logsDir, { recursive: true, mode: 0o750 });

  const env = buildNativeEnv({
    name,
    appRoot: APP_ROOT,
    instanceDir,
    port,
    bind,
    shares,
    unguarded: values.unguarded,
    noAgents: values['no-agents'],
    memoryMax,
    tasksMax,
  });

  console.log(`kriya-native: starting "${name}" on http://${bind}:${port} (canvas :${port + 100}, data: ${instanceDir})`);
  if (!ng.available && !values.unguarded) {
    console.error(`kriya-native: guard status: ${ng.reason}`);
    if (ng.hint) console.error(`kriya-native: fix: ${ng.hint}`);
  }

  // NAT-UPG1: this launcher and the backend run from the instance folder, not the app an upgrade replaces.
  process.chdir(instanceDir);
  const child = spawn(process.execPath, [path.join(APP_ROOT, 'server', 'main.ts')], {
    cwd: instanceDir,
    env,
    stdio: 'inherit',
    windowsHide: true,
  });

  const forward = (sig) => {
    try {
      child.kill(sig);
    } catch {}
  };
  process.on('SIGTERM', () => forward('SIGTERM'));
  process.on('SIGINT', () => forward('SIGINT'));
  // L20: ignore SIGHUP so detaching a terminal does not kill the native server.
  process.on('SIGHUP', () => {});
  child.on('exit', (code, sig) => process.exit(code ?? (sig ? 128 : 0)));
  child.on('error', (e) => {
    console.error(`kriya-native: failed to start server: ${e.message}`);
    process.exit(1);
  });
}

const isMain = () => {
  if (!process.argv[1]) return false;
  try {
    const a = fs.realpathSync(process.argv[1]);
    const b = fs.realpathSync(fileURLToPath(import.meta.url));
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
};

if (isMain()) {
  main().catch((e) => {
    console.error(`kriya-native: ${e?.message ?? e}`);
    process.exit(1);
  });
}
