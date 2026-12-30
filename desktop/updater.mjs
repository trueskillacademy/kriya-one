// Kriya One desktop shell · NAT-UPG3 in-app Update (pure logic, no `electron` import: node --test runs it).
// The Update button reuses the one-line installer: deploy/one/install-app.sh (macOS) / install-app.ps1 (Windows),
// the copy inside the installed app (never one fetched from the network). The shell only:
//   - checks the release channel (latest.json + SHA256SUMS, HTTPS from the pinned hosts, no redirect elsewhere) at
//     start, once a day and on "Check for updates", and says whether a newer version is there for this computer;
//   - runs the installer detached with --from-app --progress FILE, and reads its progress (JSON lines) for Settings;
//   - reads the outcome it left in <instance>/update/last.json (ok, rolled_back) after the relaunch.
// Downloading, the SHA-256 check, the ad hoc signature / quarantine (macOS) or Unblock-File (Windows), waiting for a
// reply, the swap or Setup, the restart and the rollback all happen in that script, the same path as from Terminal.
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_CHANNEL = 'https://github.com/trueskillacademy/kriya-one/releases/latest/download';
/** The same pinned hosts as install-app.sh / .ps1: HTTPS only from these (plus the channel's own host). */
export const PINNED_HOSTS = Object.freeze(['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com', 'getkriya.in', 'kriya-ai.web.app']);
export const PRIMARY_HOST = 'getkriya.in';
export const MIRROR_HOST = 'kriya-ai.web.app';
export const CHECK_EVERY_MS = 24 * 60 * 60_000;
export const FIRST_CHECK_MS = 30_000;

/** When a URL points at getkriya.in over HTTPS, return the equivalent kriya-ai.web.app mirror URL (else null). */
export function mirrorUrl(url) {
  let u;
  try {
    u = new URL(String(url));
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.hostname.toLowerCase() !== PRIMARY_HOST) return null;
  u.hostname = MIRROR_HOST;
  return u.toString();
}

/** Recognise a corporate firewall's HTTP 200 HTML block page as not a Kriya release file. */
export function isHtmlBlockPage(res, body) {
  const ct = String(res?.headers?.get?.('content-type') || '').toLowerCase();
  if (ct.startsWith('text/html')) return true;
  const head = Buffer.isBuffer(body)
    ? body.subarray(0, 512).toString('utf8')
    : body instanceof Uint8Array
      ? Buffer.from(body.subarray(0, 512)).toString('utf8')
      : String(body || '').slice(0, 512);
  return /^\s*(?:<!doctype\s+html|<html(?:\s|>|$))/i.test(head);
}

/** The release channel: KRIYA_CHANNEL, else shell-config.json `updateChannel` (an https URL), else GitHub Releases. */
export function channelUrl({ env = process.env, shellConfig = null } = {}) {
  const pick = [env.KRIYA_CHANNEL, shellConfig?.updateChannel].find((u) => typeof u === 'string' && /^https?:\/\/\S+$/.test(u.trim()));
  return (pick || DEFAULT_CHANNEL).trim().replace(/\/+$/, '');
}

/** May the shell fetch this URL? HTTPS from a pinned host (or the channel's host); plain http only to this computer. */
export function urlAllowed(url, channel = DEFAULT_CHANNEL) {
  let u;
  try {
    u = new URL(String(url));
  } catch {
    return false;
  }
  const host = u.hostname.toLowerCase();
  if (u.protocol === 'https:') {
    let ch = '';
    try {
      ch = new URL(channel).hostname.toLowerCase();
    } catch {}
    return PINNED_HOSTS.includes(host) || host === ch;
  }
  return u.protocol === 'http:' && (host === '127.0.0.1' || host === 'localhost');
}

async function fetchPinnedOnce(url, { channel = DEFAULT_CHANNEL, fetchImpl = globalThis.fetch, timeoutMs = 20_000 } = {}) {
  let u = String(url);
  for (let i = 0; i <= 5; i++) {
    if (!urlAllowed(u, channel)) throw new Error(`refused ${u}: Kriya downloads only over HTTPS from its release hosts, never from a redirect elsewhere`);
    const r = await fetchImpl(u, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs), headers: { accept: '*/*' } });
    if ([301, 302, 303, 307, 308].includes(r.status)) {
      const loc = r.headers.get('location');
      if (!loc) throw new Error(`a redirect without a Location from ${u}`);
      u = new URL(loc, u).toString();
      continue;
    }
    if (r.status !== 200) throw new Error(`HTTP ${r.status} from ${u}`);
    const buf = Buffer.from(await r.arrayBuffer());
    if (isHtmlBlockPage(r, buf)) throw new Error(`refused ${u}: got an HTML page instead of a Kriya release file (blocked by a firewall?)`);
    return new Response(buf, { status: r.status, headers: r.headers });
  }
  throw new Error(`too many redirects from ${url}`);
}

/** GET with redirects followed one at a time, each one checked; getkriya.in falls back once to kriya-ai.web.app. */
export async function fetchPinned(url, { channel = DEFAULT_CHANNEL, fetchImpl = globalThis.fetch, timeoutMs = 20_000, mirrorState = null, log = (s) => console.log(s) } = {}) {
  const m = mirrorUrl(url);
  const target = mirrorState?.used && m ? m : String(url);
  try {
    return await fetchPinnedOnce(target, { channel, fetchImpl, timeoutMs });
  } catch (err) {
    if (m && !mirrorState?.used) {
      if (mirrorState) mirrorState.used = true;
      log(`${PRIMARY_HOST} could not be reached; trying ${MIRROR_HOST} instead.`);
      return await fetchPinnedOnce(m, { channel, fetchImpl, timeoutMs });
    }
    throw err;
  }
}

/** "0.4.20" > "0.4.19", "0.5.1-dev.3" > "0.5.1-dev.2", "0.5.1" > "0.5.1-rc.1" (semver, as server/oneversion.ts newer()). */
export function newer(a, b) {
  return compareVersions(a, b) > 0;
}

/** Semver order (NAT-UPD2): the same as server/oneversion.ts compareVersions (a leading v and +build ignored). */
export function compareVersions(a, b) {
  const parse = (s) => {
    const v = String(s || '').trim().replace(/^v/, '').replace(/\+.*$/, '');
    const dash = v.indexOf('-');
    const core = (dash < 0 ? v : v.slice(0, dash)).split('.').map((x) => Number(x) || 0);
    return { core, pre: dash < 0 ? [] : v.slice(dash + 1).split('.') };
  };
  const x = parse(a);
  const y = parse(b);
  for (let k = 0; k < Math.max(x.core.length, y.core.length); k++) {
    const d = (x.core[k] ?? 0) - (y.core[k] ?? 0);
    if (d) return Math.sign(d);
  }
  if (!x.pre.length || !y.pre.length) return Math.sign(y.pre.length - x.pre.length);
  for (let k = 0; k < Math.max(x.pre.length, y.pre.length); k++) {
    const p = x.pre[k];
    const q = y.pre[k];
    if (p === undefined || q === undefined) return p === undefined ? -1 : 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return Math.sign(Number(p) - Number(q));
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

/** The release file the installer would take for this computer (the first one SHA256SUMS lists), as install-app.* do. */
export function assetFor(version, { platform = process.platform, arch = process.arch } = {}) {
  const a = arch === 'arm64' ? 'arm64' : 'x64';
  if (platform === 'darwin') return ['zip', 'dmg', 'app.tar.gz'].map((ext) => `Kriya-One-${version}-${a}-unsigned.${ext}`);
  if (platform === 'win32') return [`KriyaOne-Setup-${version}-x64-unsigned.exe`];
  return [];
}

/** SHA256SUMS lines → Map(file → sha256). */
export function parseSums(text) {
  const out = new Map();
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.match(/^([0-9a-f]{64}) [ *](.+)$/);
    if (m) out.set(m[2].trim(), m[1]);
  }
  return out;
}

/**
 * Is a newer Kriya One there for this computer? { available, current, latest, notes, notesUrl, changes, file, sha256,
 * checkedAt, error }. `available` only when SHA256SUMS lists this computer's app (what the installer will need).
 */
export async function checkForUpdate({ current, channel = DEFAULT_CHANNEL, platform = process.platform, arch = process.arch, fetchImpl = globalThis.fetch, timeoutMs = 20_000, log = (s) => console.log(s), now = () => new Date() } = {}) {
  const base = { available: false, current: String(current || ''), latest: null, notes: null, notesUrl: null, changes: [], file: null, sha256: null, checkedAt: now().toISOString(), error: null, channel };
  const mirrorState = { used: false };
  try {
    const m = await (await fetchPinned(`${channel}/latest.json`, { channel, fetchImpl, timeoutMs, mirrorState, log })).json();
    const latest = typeof m?.version === 'string' ? m.version.trim().replace(/^v/, '') : '';
    if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(latest)) throw new Error('the release channel has no valid version');
    const info = {
      ...base,
      latest,
      notes: typeof m.notes === 'string' ? m.notes.slice(0, 4000) : null,
      notesUrl: typeof m.notesUrl === 'string' && /^https:\/\//.test(m.notesUrl) ? m.notesUrl : null,
      changes: Array.isArray(m.changes) ? m.changes.filter((c) => typeof c === 'string').slice(0, 30) : [],
    };
    if (!newer(latest, current)) return info;
    const sums = parseSums(await (await fetchPinned(`${channel}/SHA256SUMS`, { channel, fetchImpl, timeoutMs, mirrorState, log })).text());
    const file = assetFor(latest, { platform, arch }).find((f) => sums.has(f));
    if (!file) return { ...info, error: `Kriya One ${latest} has no download for this computer yet` };
    return { ...info, available: true, file, sha256: sums.get(file) };
  } catch (e) {
    return { ...base, error: String(e?.message || e) };
  }
}

/** The installer inside the installed app: Resources/kriya/deploy/one/install-app.sh, {app}\app\deploy\one\install-app.ps1. */
export function bundledInstaller(appRoot, platform = process.platform) {
  if (!appRoot) return '';
  const f = path.join(appRoot, 'deploy', 'one', platform === 'win32' ? 'install-app.ps1' : 'install-app.sh');
  return fs.existsSync(f) ? f : '';
}

/**
 * The command that updates the whole app: [file, args, env]. The script is a copy in <instDir>/update (the app it came
 * from is about to be moved aside or overwritten), run with --from-app (a reply is waited for however long it takes)
 * and --progress (JSON lines for Settings). The channel the shell checked is the one the script installs from.
 */
export function installCommand({ platform = process.platform, script, inst, channel = DEFAULT_CHANNEL, progressFile, env = process.env }) {
  if (!script) return null;
  const copy = path.join(inst.instDir, 'update', path.basename(script));
  const extra = { KRIYA_CHANNEL: channel, KRIYA_DIR: inst.dataDir };
  if (platform === 'win32') {
    const sysRoot = env.SystemRoot || env.SYSTEMROOT || env.windir || 'C:\\Windows';
    const ps = path.win32.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    return { copy, file: ps, args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', copy, '-FromApp', '-Progress', progressFile, '-Name', inst.name, '-Data', inst.dataDir], env: extra };
  }
  return { copy, file: '/bin/sh', args: [copy, '--from-app', '--progress', progressFile, '--name', inst.name, '--data', inst.dataDir], env: extra };
}

/** The installer's progress file → its last step { phase, text, done, total, at }, or null. */
export function readProgress(file) {
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  } catch {
    return null;
  }
  const lines = text.trim().split(/\r?\n/).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const j = JSON.parse(lines[i]);
      if (j && typeof j.phase === 'string') return { phase: j.phase, text: String(j.text || ''), done: Number(j.done) || 0, total: Number(j.total) || 0, at: Number(j.at) || 0 };
    } catch {}
  }
  return null;
}

/** <instDir>/update/last.json: the last update's outcome (ok, rolled_back, failed), or null. */
export function readLastResult(instDir) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(instDir, 'update', 'last.json'), 'utf8').replace(/^\uFEFF/, ''));
    return j && typeof j.status === 'string' ? j : null;
  } catch {
    return null;
  }
}

/**
 * What Settings shows (window.kriyaDesktop.update.status()): state one of 'unsupported' | 'idle' | 'checking' |
 * 'up-to-date' | 'available' | 'waiting' (a reply in progress) | 'downloading' | 'verifying' | 'installing' |
 * 'restarting' | 'failed' | 'rolled-back' | 'error' (the check failed), with the words for it.
 */
export function updateView({ supported = true, checking = false, check = null, progress = null, running = false, last = null, now = Date.now } = {}) {
  if (!supported) return { state: 'unsupported', text: 'This Kriya One updates with its installer.' };
  if (running || (progress && !['done', 'failed'].includes(progress.phase))) {
    const p = progress?.phase || 'check';
    const state = { check: 'downloading', download: 'downloading', verify: 'verifying', trust: 'verifying', turn: 'waiting', backup: 'installing', install: 'installing', recover: 'installing', restart: 'restarting', health: 'restarting', rollback: 'rolled-back' }[p] || 'installing';
    const pct = p === 'download' && progress.total > 0 ? Math.min(100, Math.floor((progress.done / progress.total) * 100)) : null;
    return { state, text: progress?.text || 'Preparing the update…', pct, done: progress?.done || 0, total: progress?.total || 0, latest: check?.latest || null };
  }
  if (progress?.phase === 'failed') return { state: 'failed', text: progress.text, latest: check?.latest || null };
  if (last?.status === 'rolled_back' && now() - Date.parse(last.at) < 24 * 60 * 60_000) return { state: 'rolled-back', text: `The update to ${last.to} didn't start (${last.reason}), so Kriya One ${last.from} came back by itself. Nothing else changed.`, latest: check?.latest || null };
  if (checking) return { state: 'checking', text: 'Checking for updates…' };
  if (!check) return { state: 'idle', text: 'Not checked yet.' };
  if (check.error && !check.latest) return { state: 'error', text: `Couldn’t check: ${check.error}`, checkedAt: check.checkedAt };
  if (check.available) return { state: 'available', text: `Kriya One ${check.latest} is available`, latest: check.latest, current: check.current, notes: check.notes, notesUrl: check.notesUrl, changes: check.changes, checkedAt: check.checkedAt };
  return { state: 'up-to-date', text: check.error ? check.error : `Kriya One ${check.current} is up to date`, current: check.current, latest: check.latest, checkedAt: check.checkedAt };
}
