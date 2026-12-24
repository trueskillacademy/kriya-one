// NAT-BROWSER1 (0.5.3) · "If no browser is found, Kriya installs one." When lib/browserfind.mjs finds no Chrome,
// Chromium, Edge or Brave, Kriya's own Chromium is installed with the app's playwright-core (`cli.js install chromium`,
// run by the Node that runs Kriya) into the standard Playwright cache, where the tool then finds it. Who runs it:
//   - the install and upgrade scripts (kriya-native.sh install / restart, kriya-native.ps1 install / restart: the
//     Windows setup and the macOS app's first start go through them), with a progress line: bin/ensure-browser.mjs
//   - the Kriya server, for Setup's Retry and for the tool (the verb browser_install, server/browserinstall.ts)
//   - the tool itself, outside Kriya: the first browser_open with no browser (lib/browser.mjs)
// A failure never breaks the caller: the state ({ state: ready | installing | failed, browser, why, at }) is written
// to <state>/browser-install.json for Setup and /healthz, and an automatic attempt is not repeated for FAIL_RETRY_MS
// (Retry forces one). One install at a time: in this process (a shared promise) and across processes (the state's
// live pid: the others wait for it).
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { browserLabel } from './browserfind.mjs';

export const FAIL_RETRY_MS = 10 * 60_000;
/** The longest an install may take (a slow line: ~300 MB: Chromium and its headless shell). */
export const INSTALL_TIMEOUT_MS = 20 * 60_000;
const STALE_MS = INSTALL_TIMEOUT_MS + 60_000;

export const statusFile = (stateDir) => path.join(stateDir, 'browser-install.json');

/** The last state written, or null. */
export function readStatus(stateDir) {
  try { return JSON.parse(fs.readFileSync(statusFile(stateDir), 'utf8')); } catch { return null; }
}

function writeStatus(stateDir, s) {
  try {
    fs.mkdirSync(stateDir, { recursive: true });
    const f = statusFile(stateDir);
    fs.writeFileSync(`${f}.${process.pid}.tmp`, JSON.stringify(s));
    fs.renameSync(`${f}.${process.pid}.tmp`, f);
  } catch {}
  return s;
}

/** Record that a browser started cleanly so any earlier failed status is cleared immediately. */
export function recordBrowserReady(stateDir, browser, now = Date.now) {
  if (!stateDir || !browser?.path) return null;
  return writeStatus(stateDir, { state: 'ready', browser, label: browserLabel(browser), installed: false, at: now() });
}

const pidAlive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; }
};

/** The installer: the Node running Kriya runs the app's playwright-core CLI. */
export function installCommand({ nodeModules, execPath = process.execPath }) {
  return { cmd: execPath, args: [path.join(nodeModules, 'playwright-core', 'cli.js'), 'install', 'chromium'] };
}

/** Run it; each output line to `log` (the download's progress); rejects with the output's last lines. */
export function runInstaller({ cmd, args, env = process.env, log = () => {}, timeoutMs = INSTALL_TIMEOUT_MS }) {
  return new Promise((resolve, reject) => {
    const tail = [];
    const errors = new Set(); // "Error: …" lines: the reason (the first cause, then what failed)
    const p = spawn(cmd, args, { env: { ...env, PLAYWRIGHT_SKIP_BROWSER_GC: env.PLAYWRIGHT_SKIP_BROWSER_GC ?? '1' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const t = setTimeout(() => p.kill(), timeoutMs);
    let buf = '';
    const line = (l) => {
      const s = l.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trim();
      if (!s) return;
      if (/^Error: /.test(s)) errors.add(s.slice(7).replace(/,? caused by$/, ''));
      tail.push(s);
      if (tail.length > 8) tail.shift();
      log(s);
    };
    const feed = (c) => {
      buf += c.toString();
      const parts = buf.split(/\r?\n|\r/);
      buf = parts.pop() ?? '';
      parts.forEach(line);
    };
    p.stdout.on('data', feed);
    p.stderr.on('data', feed);
    p.on('error', (e) => (clearTimeout(t), reject(e)));
    p.on('close', (code, sig) => {
      clearTimeout(t);
      line(buf);
      if (code === 0) resolve();
      else {
        const why = errors.size ? [...errors].slice(0, 2).join('; ') : tail.filter((l) => !/^(\||at\s|[{}]|\w+: )/.test(l)).slice(-2).join(' / ');
        reject(new Error(`the download failed (${sig ? (sig === 'SIGTERM' ? 'it took too long' : sig) : `exit ${code}`}): ${why || 'no output'}`));
      }
    });
  });
}

/** Does the browser start at all (`--version`)? A missing system library shows here, not at the download. */
export async function verifyBrowser(exe, platform = process.platform) {
  if (platform === 'win32') return { ok: true }; // chrome.exe --version opens a window there
  return new Promise((resolve) => {
    execFile(exe, ['--version'], { encoding: 'utf8', timeout: 15000, windowsHide: true }, (e, _out, stderr) => {
      if (!e) return resolve({ ok: true });
      resolve({ ok: false, why: String(stderr || e.message).trim().split('\n').slice(-2).join(' ').slice(0, 300) });
    });
  });
}

/** What Playwright says this Linux lacks for Chromium (it asks apt, changes nothing); rejects without apt or on a Linux it does not know. */
const depsDryRun = () => new Promise((resolve, reject) => {
  const nodeModules = process.env.UPA_NODE_MODULES || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'node_modules');
  execFile(process.execPath, [path.join(nodeModules, 'playwright-core', 'cli.js'), 'install-deps', 'chromium', '--dry-run'], { encoding: 'utf8', timeout: 20_000 }, (e, out, stderr) =>
    (/^Missing system dependencies/m.test(out) ? resolve(out) : reject(e ?? new Error(String(stderr || 'nothing missing')))));
});

/**
 * Why a browser does not start, from its error: are system libraries missing (Linux only), and the Terminal command that
 * installs them (null where there is no apt). A plain apt-get line: Kriya's own Node brings no npx, least of all under sudo.
 */
export async function libraryFix(why, { platform = process.platform, dryRun = depsDryRun } = {}) {
  if (platform !== 'linux' || !/shared librar|shared object/i.test(String(why ?? ''))) return { missingLibs: false, fixCmd: null };
  const out = await dryRun().catch(() => '');
  const libs = String(out).split('\n').map((l) => l.trim()).filter((l) => /^lib[a-z0-9.+-]+$/.test(l));
  return { missingLibs: true, fixCmd: libs.length ? `sudo apt-get install -y --no-install-recommends ${libs.join(' ')}` : null };
}

/** The state of a browser that does not start: a short reason, the technical error beside it, and the command that fixes it, if any. */
export async function startFailure(why, how, fix = libraryFix) {
  const f = await fix(why ?? '');
  return {
    why: f.missingLibs ? `${how} but can’t start: some system libraries are missing on this computer.${f.fixCmd ? '' : ' Install Google Chrome or Chromium with this computer’s own package manager: that brings them.'}` : `${how} but does not start.`,
    detail: String(why || 'no reason given').slice(0, 300),
    fixCmd: f.fixCmd,
  };
}

const inFlight = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * The browser, installing Kriya's own Chromium when none is found. Never throws: { state, browser?, why?, installed }.
 *   find()            → { path, kind, name } | null (lib/browserfind.mjs findBrowser)
 *   install({ log })  → resolves when the installer succeeded, rejects with why
 *   verify(exe)       → { ok, why? }
 *   fix(why)          → { missingLibs, fixCmd } (libraryFix)
 *   force             Retry: even within FAIL_RETRY_MS of a failure
 */
export function ensureBrowserInstalled({ stateDir, find, install, verify = async () => ({ ok: true }), fix = libraryFix, force = false, now = Date.now, log = () => {}, alive = pidAlive, pollMs = 2000, waitMs = INSTALL_TIMEOUT_MS }) {
  const key = path.resolve(stateDir);
  if (inFlight.has(key)) return inFlight.get(key);
  const run = (async () => {
    const ready = (browser, installed) => writeStatus(stateDir, { state: 'ready', browser, label: browserLabel(browser), installed, at: now() });
    const prev = readStatus(stateDir);
    const have = find();
    if (have) {
      const v = await verify(have.path);
      if (v.ok) return { ...ready(have, false), installed: false };
      return { ...writeStatus(stateDir, { state: 'failed', browser: have, ...(await startFailure(v.why, `${browserLabel(have)} is there`, fix)), at: now() }), installed: false };
    }
    // Another process installs right now: wait for it.
    if (prev?.state === 'installing' && prev.pid !== process.pid && alive(prev.pid) && now() - (prev.at ?? 0) < STALE_MS) {
      log('Browser: Kriya is already installing its own Chromium; waiting for it…');
      const until = Date.now() + waitMs;
      while (Date.now() < until) {
        await sleep(pollMs);
        const b = find();
        if (b) return { ...ready(b, true), installed: true };
        const s = readStatus(stateDir);
        if (s?.state !== 'installing' || !alive(s.pid)) return s?.state === 'failed' ? { ...s, installed: false } : { state: 'failed', why: 'the other install ended without a browser', installed: false };
      }
      return { state: 'installing', why: 'still installing', installed: false };
    }
    if (!force && prev?.state === 'failed' && now() - (prev.at ?? 0) < FAIL_RETRY_MS) {
      const waitMin = Math.max(1, Math.ceil((FAIL_RETRY_MS - (now() - (prev.at ?? 0))) / 60_000));
      const baseWhy = prev.why || 'previous install failed';
      const why = `${baseWhy} (no new attempt was made; automatic retry waits ${waitMin} min, or press Retry to try now)`;
      return { ...prev, why, cachedFailure: true, installed: false };
    }
    writeStatus(stateDir, { state: 'installing', pid: process.pid, at: now() });
    let why;
    let failedBrowser;
    let more = {};
    try {
      await install({ log });
      const b = find();
      if (!b) why = 'the installer finished, but no browser was found afterwards';
      else {
        const v = await verify(b.path);
        if (v.ok) return { ...ready(b, true), installed: true };
        failedBrowser = b;
        ({ why, ...more } = await startFailure(v.why, 'Kriya’s own Chromium was downloaded', fix));
      }
    } catch (e) {
      why = String(e?.message || e).slice(0, 400);
    }
    return { ...writeStatus(stateDir, { state: 'failed', ...(failedBrowser ? { browser: failedBrowser } : {}), why, ...more, at: now() }), installed: false };
  })().finally(() => inFlight.delete(key));
  inFlight.set(key, run);
  return run;
}

/**
 * For the tool's browser start: the browser to run, and a note for the call's result when Kriya just installed one.
 * `install()` → ensureBrowserInstalled's result (here, or through the Kriya server). Throws (with why) when there is
 * none and the install failed.
 */
export async function browserOrInstall({ find, install }) {
  const b = find();
  if (b) return { exe: b.path, note: '' };
  const r = await install();
  if (r.state === 'ready' && r.browser?.path) {
    return { exe: r.browser.path, note: r.installed ? ' [no browser was found on this computer: Kriya installed its own Chromium for the web browser (once)]' : '' };
  }
  if (r.state === 'installing') throw new Error('no browser on this computer yet: Kriya is installing its own Chromium. Try again in a minute.');
  throw new Error(`no browser on this computer, and Kriya could not install its own Chromium: ${[r.why || 'unknown error', r.detail, r.fixCmd && `Run: ${r.fixCmd}`].filter(Boolean).join(' ')} Install Google Chrome, Edge or Brave, or retry in Setup.`);
}
