#!/usr/bin/env node
// NAT-QA2 runner: zero-token Playwright walk of the founder journeys in journeys.mjs against a freshly booted,
// isolated Kriya One Native server (mock Claude 2.1.345, the scripts/native-e2e-harness.mjs technique).
//
//   node run.mjs --repo <kriya-one> --out <artifacts> [--baselines <dir>] [--theme light|dark|both] [--filter <re>]
//                [--port <base>] [--chromium <path>] [--keep-tmp] [--full-page]
//
// Every checkpoint → screenshots/<id>--<theme>.png (1280×800 viewport) + an entry in run-report.json with:
// HTTP ≥400, failed requests, console errors, page errors, banned text leaks (nullnull / onnull / undefined /
// NaN / [object Object]), Docker/container copy in Native, horizontal overflow, main-frame navigations (reload
// loops), idle request rate, OS-Spy calls (openExternal / pickFolder) and a structural DOM hash for shard.mjs.
//
// OS-Spy: the run sets KRIYA_QA_OS_SPY=<out>/os-spy.jsonl (read by the os-spy-patch.md hooks once merged) AND puts
// recording shims for the OS launchers (xdg-open, open, rundll32, zenity, kdialog, osascript) first on the server's
// PATH, so the real server code path (execFile of the launcher) is proven today with no repo change.
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JOURNEYS, PASSWORD, THEMES, VIEWPORT, keyOf, plan } from './journeys.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/**
 * @typedef {{ do: string, [k: string]: any }} Step
 * @typedef {{ id: string, area: string, title: string, intent: string, world: string, themes?: string[],
 *   viewport?: {width:number,height:number}, steps: Step[], shotThen?: Step[], after?: Step[] }} Journey
 */

// ---------------------------------------------------------------- pure helpers (unit-tested)

/** Text a founder must never see. */
export const BANNED_TEXT_RE = /nullnull|onnull|\bundefined\b|\bNaN\b|\[object Object\]/g;
/** Native mode must never talk about the container runtime. */
export const DOCKER_COPY_RE = /\b(docker|colima|kriya one image|command jail)\b/gi;

export function parseArgs(argv) {
  const o = { repo: '', out: '', baselines: '', theme: 'both', filter: '', port: 0, chromium: '', keepTmp: false, fullPage: false, idleMs: 1500, bridge: 'auto' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = () => argv[++i];
    if (a === '--repo') o.repo = v();
    else if (a === '--out') o.out = v();
    else if (a === '--baselines') o.baselines = v();
    else if (a === '--theme') o.theme = v();
    else if (a === '--filter') o.filter = v();
    else if (a === '--port') o.port = Number(v());
    else if (a === '--chromium') o.chromium = v();
    else if (a === '--idle-ms') o.idleMs = Number(v());
    else if (a === '--commit') process.env.KRIYA_QA_COMMIT = v();
    else if (a === '--net-bridge') {
      const b = v();
      o.bridge = b === 'on' ? true : b === 'off' ? false : 'auto';
    } else if (a === '--keep-tmp') o.keepTmp = true;
    else if (a === '--full-page') o.fullPage = true;
    else if (a === '-h' || a === '--help') o.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  if (!['light', 'dark', 'both'].includes(o.theme)) throw new Error(`--theme must be light, dark or both (got ${o.theme})`);
  o.themes = o.theme === 'both' ? [...THEMES] : [o.theme];
  return o;
}

/** Banned literals and Docker copy in visible text, each with ±50 chars of context. */
export function scanText(text) {
  const grab = (re) => {
    const out = [];
    for (const m of String(text).matchAll(re)) {
      out.push({ match: m[0], context: text.slice(Math.max(0, m.index - 50), m.index + m[0].length + 50).replace(/\s+/g, ' ').trim() });
      if (out.length >= 5) break;
    }
    return out;
  };
  return { leaks: grab(BANNED_TEXT_RE), docker: grab(DOCKER_COPY_RE) };
}

/** A reload loop: the same URL loaded ≥3 times in one checkpoint, or more loads than the journey asked for + 3. */
export function detectReloadLoop(navUrls, gotos = 0) {
  const counts = {};
  for (const u of navUrls) counts[u] = (counts[u] ?? 0) + 1;
  const worst = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  const loop = (worst && worst[1] >= 3 && worst[1] > gotos) || navUrls.length > gotos + 3;
  return { loop, worst: worst ? { url: worst[0], count: worst[1] } : null };
}

/** Limits of the machine the QA runs on (a sandbox), not of Kriya: they make a checkpoint BLOCKED, not FAIL. */
export const ENV_LIMIT_RE = /tmux-\d+\/[^ ]* \(Operation not permitted\)|ERR_NETWORK_ACCESS_DENIED|process_singleton/;

/** Is an HTTP anomaly one the journey expects (allowHttp: [{ status, url }])? */
export const allowedHttp = (r, allow = []) => allow.some((x) => x.status === r.status && (!x.url || r.url.startsWith(x.url)));

/**
 * Deterministic verdict for one checkpoint from its telemetry and asserts → { status, anomalies[] }.
 * status: PASS · FAIL (any error) · BLOCKED (failed, but the run environment caused it: see ENV_LIMIT_RE).
 */
export function evaluateCheckpoint(t, asserts = [], { idleMaxRps = 6, allowHttp = [], envNotes = [] } = {}) {
  const a = [];
  for (const n of envNotes) a.push({ kind: 'environment', severity: 'env', detail: n });
  for (const r of (t.http ?? []).filter((r) => !allowedHttp(r, allowHttp))) a.push({ kind: 'http', severity: r.status >= 500 ? 'error' : 'error', detail: `HTTP ${r.status} ${r.method} ${r.url}` });
  for (const r of t.requestFailed ?? []) a.push({ kind: 'request-failed', severity: 'error', detail: r });
  const okStatus = new Set(allowHttp.map((x) => x.status));
  for (const m of (t.console ?? []).filter((m) => !okStatus.has(Number(/status of (\d{3})/.exec(m)?.[1])))) a.push({ kind: 'console-error', severity: 'error', detail: m });
  for (const m of t.pageErrors ?? []) a.push({ kind: 'page-error', severity: 'error', detail: m });
  for (const l of t.textLeaks ?? []) a.push({ kind: 'text-leak', severity: 'error', detail: `"${l.match}" in …${l.context}…` });
  for (const l of t.dockerCopy ?? []) a.push({ kind: 'docker-copy', severity: 'warn', detail: `"${l.match}" in …${l.context}…` });
  if ((t.overflowPx ?? 0) > 1) a.push({ kind: 'overflow', severity: 'error', detail: `horizontal overflow ${t.overflowPx}px (scrollWidth > clientWidth)` });
  if (t.reloadLoop?.loop) a.push({ kind: 'reload-loop', severity: 'error', detail: `navigations=${t.navigations} worst=${JSON.stringify(t.reloadLoop.worst)}` });
  if ((t.idleReqPerSec ?? 0) > idleMaxRps) a.push({ kind: 'idle-chatter', severity: 'warn', detail: `${t.idleReqPerSec} req/s while idle (> ${idleMaxRps})` });
  for (const r of asserts) if (!r.ok) a.push({ kind: 'assert', severity: 'error', detail: `${r.name}: ${r.detail}${r.why ? ` — ${r.why}` : ''}` });
  for (const x of a) if (x.severity !== 'env' && ENV_LIMIT_RE.test(String(x.detail))) x.severity = 'env';
  const failed = a.some((x) => x.severity === 'error');
  const env = a.some((x) => x.severity === 'env');
  return { status: failed ? (env ? 'BLOCKED' : 'FAIL') : env && asserts.some((r) => !r.ok) ? 'BLOCKED' : 'PASS', anomalies: a };
}

export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// ---------------------------------------------------------------- environment: chromium, ports, playwright

// Playwright's browser cache: ~/.cache/ms-playwright (Linux), ~/Library/Caches/ms-playwright (macOS, NAT-QA3),
// %LOCALAPPDATA%\ms-playwright (Windows); PLAYWRIGHT_BROWSERS_PATH first when set.
const PW_RELS = [
  'chrome-linux/headless_shell', 'chrome-headless-shell-linux64/chrome-headless-shell', 'chrome-headless-shell-linux-arm64/chrome-headless-shell',
  'chrome-linux64/chrome', 'chrome-linux-arm64/chrome', 'chrome-linux/chrome',
  'chrome-headless-shell-mac-arm64/chrome-headless-shell', 'chrome-headless-shell-mac-x64/chrome-headless-shell',
  'chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
  'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  'chrome-win/chrome.exe', 'chrome-win64/chrome.exe',
];
export function resolveChromium(explicit = '', { home = os.homedir(), env = process.env, system = ['/usr/local/bin/chromium-headless-shell'] } = {}) {
  // headless-shell first: full chromium aborts in sandboxed containers (process_singleton socket() EPERM).
  const cands = [explicit, env.KRIYA_QA_CHROMIUM, ...system, env.CHROMIUM_PATH];
  for (const c of cands) if (c && fs.existsSync(c)) return c;
  const caches = [env.PLAYWRIGHT_BROWSERS_PATH, path.join(home, '.cache', 'ms-playwright'), path.join(home, 'Library', 'Caches', 'ms-playwright'), env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'ms-playwright')].filter(Boolean);
  for (const cacheDir of caches) {
    try {
      for (const d of fs.readdirSync(cacheDir).filter((d) => /^chromium(_headless_shell)?-\d+$/.test(d)).sort().reverse()) {
        for (const rel of PW_RELS) {
          const p = path.join(cacheDir, d, rel);
          if (fs.existsSync(p)) return p;
        }
      }
    } catch {}
  }
  return '';
}

function loadPlaywright(repo) {
  const req = createRequire(path.join(repo, 'package.json'));
  for (const name of ['playwright-core', 'playwright']) {
    try {
      return req(name);
    } catch {}
  }
  throw new Error(`playwright-core not found in ${repo}/node_modules (run npm ci there)`);
}

function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}

/**
 * A free port pair (port, port+1) from `from` (NAT-QA3): like scripts/package-check.mjs freePortPair, never the
 * OS's ephemeral range (macOS hands out 49152+, where a port can be taken again by an outgoing connection mid-run).
 */
export async function portPairFrom(from = 19700, free = portFree) {
  for (let p = from + Math.floor(Math.random() * 200); p < from + 2000; p += 2) if ((await free(p)) && (await free(p + 1))) return p;
  throw new Error(`no free port pair from ${from}`);
}

// ---------------------------------------------------------------- the mock Claude 2.1.345 and the OS-Spy shims

/** Mock Claude CLI (from scripts/native-e2e-harness.mjs) + `auth login` that prints an https OAuth URL. */
const mockClaudeJs = (logFile, credFile) => `import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const args = process.argv.slice(2);
const logFile = ${JSON.stringify(logFile)};
const record = (ev) => { try { fs.appendFileSync(logFile, JSON.stringify({ ts: new Date().toISOString(), ...ev }) + '\\n'); } catch {} };
if (args.includes('--version') || args.includes('-v')) { process.stdout.write('2.1.345 (Claude Code)\\n'); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'login') {
  record({ event: 'auth-login', args });
  process.stdout.write('Opening browser to sign in…\\nIf the browser didn\\'t open, visit:\\nhttps://claude.ai/oauth/authorize?code=true&client_id=nat-qa2-mock&response_type=code&state=qa2\\n\\nPaste code here if prompted > ');
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (c) => { if (c.trim() === 'QA2_VALID_CODE') { fs.writeFileSync(${JSON.stringify(credFile)}, JSON.stringify({ claudeAiOauth: { accessToken: 'mock' } })); process.exit(0); } });
  setTimeout(() => process.exit(1), 600000);
} else {
  const argOf = (f) => { const i = args.indexOf(f); return i >= 0 && i + 1 < args.length ? args[i + 1] : ''; };
  const sessionId = argOf('--session-id') || argOf('--resume') || 'mock-session';
  const settingsFile = argOf('--settings');
  const settingSources = argOf('--setting-sources');
  const cwd = process.cwd();
  const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const claudeMdPath = path.join(cwd, 'CLAUDE.md');
  const loadedClaudeMd = settingSources !== 'user' && fs.existsSync(claudeMdPath);
  const hasSayRule = loadedClaudeMd && /SAY:/i.test(fs.readFileSync(claudeMdPath, 'utf8'));
  record({ event: 'start', cwd, args, sessionId, settingSources: settingSources || null, loadedClaudeMd, hasSayRule });
  const transcript = path.join(configDir, 'projects', path.resolve(cwd).replace(/[^a-zA-Z0-9]/g, '-'), sessionId + '.jsonl');
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  let stopCmd = '';
  try { stopCmd = JSON.parse(fs.readFileSync(settingsFile, 'utf8'))?.hooks?.Stop?.[0]?.hooks?.[0]?.command || ''; } catch {}
  const prompt = () => process.stdout.write('\\n────────────────────────────────────\\n❯ \\n────────────────────────────────────\\n⏵⏵ don\\'t ask on (shift+tab to cycle)\\n');
  prompt();
  let pending = '', timer = null, turn = 0;
  const handle = (raw) => {
    const text = raw.replace(/\\x1b\\[[0-9;?]*[ -/]*[@-~]/g, '').trim();
    if (!text) return;
    turn++;
    const spoken = /\\[you \\(spoken\\)/i.test(text);
    const reply = loadedClaudeMd && hasSayRule && spoken
      ? 'SAY: Hello! Everything is set up and ready to help.\\n\\nAll checks passed: master loaded CLAUDE.md, saw your spoken message, and fired the Stop hook.'
      : loadedClaudeMd ? 'Hello! Master loaded CLAUDE.md and received your message.' : 'ERROR: CLAUDE.md was not loaded because --setting-sources user was passed.';
    fs.appendFileSync(transcript, JSON.stringify({ type: 'assistant', uuid: 'mock-msg-' + turn, sessionId, timestamp: new Date().toISOString(), message: { id: 'msg_' + turn, role: 'assistant', content: [{ type: 'text', text: reply }] } }) + '\\n');
    let stopHookFired = false;
    if (stopCmd) { try { execSync(stopCmd, { input: JSON.stringify({ session_id: sessionId, transcript_path: transcript, last_assistant_message: reply }), env: process.env, stdio: ['pipe', 'pipe', 'pipe'], timeout: 5000 }); stopHookFired = true; } catch (e) { record({ event: 'stop_hook_error', error: String(e?.message || e) }); } }
    record({ event: 'turn', turn, prompt: text.slice(0, 400), spoken, loadedClaudeMd, hasSayRule, stopHookFired });
    process.stdout.write('\\n● ' + reply.replace(/\\n/g, '\\n  ') + '\\n');
    prompt();
  };
  // Like Claude Code (Ink): on a terminal (the direct host's pseudo-terminal since NAT-NOTMUX1) stdin is in raw mode, so
  // a pasted multi-line prompt arrives whole; canonical mode would split "[you (spoken) · hh:mm]" from the question.
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (c) => { pending += c; clearTimeout(timer); timer = setTimeout(() => { const t = pending; pending = ''; handle(t); }, 120); });
  process.stdin.on('end', () => process.exit(0));
}
`;

/** OS-boundary launcher shim: records {kind, file, args} to the spy JSONL; the folder pickers print a QA folder. */
const spyShimJs = (spyFile, pickedDir) => `import fs from 'node:fs';
import path from 'node:path';
const file = path.basename(process.argv[2] || 'unknown');
const args = process.argv.slice(3);
const picker = /^(zenity|kdialog|osascript)$/.test(file) || (file === 'powershell.exe' && args.join(' ').includes('FolderBrowserDialog'));
const kind = picker ? 'pickFolder' : 'openExternal';
const url = kind === 'openExternal' ? args.find((a) => /^[a-z]+:\\/\\//i.test(a)) || args[args.length - 1] || '' : undefined;
fs.appendFileSync(${JSON.stringify(spyFile)}, JSON.stringify({ ts: new Date().toISOString(), source: 'path-shim', kind, file, args, url, pid: process.ppid }) + '\\n');
if (picker) { fs.mkdirSync(${JSON.stringify(pickedDir)}, { recursive: true }); process.stdout.write(${JSON.stringify(pickedDir)}); }
process.exit(0);
`;

export function installWorld(root, { signedIn, spyFile }) {
  const homeDir = path.join(root, 'home');
  const agentDir = path.join(root, 'agent');
  const claudeDir = path.join(homeDir, '.claude');
  const localBin = path.join(homeDir, '.local', 'bin');
  const versionsDir = path.join(homeDir, '.local', 'share', 'claude', 'versions');
  const spyBin = path.join(root, 'os-spy-bin');
  const mockLog = path.join(root, 'mock-claude.jsonl');
  for (const d of [homeDir, agentDir, claudeDir, localBin, versionsDir, spyBin]) fs.mkdirSync(d, { recursive: true });
  const credFile = path.join(claudeDir, '.credentials.json');
  const impl = path.join(versionsDir, 'mock-claude-impl.mjs');
  fs.writeFileSync(path.join(versionsDir, 'package.json'), '{"type":"module"}\n');
  fs.writeFileSync(impl, mockClaudeJs(mockLog, credFile));
  let claudeBin;
  if (process.platform === 'win32') {
    claudeBin = path.join(localBin, 'claude.cmd');
    fs.writeFileSync(claudeBin, `@echo off\r\n"${process.execPath}" "${impl}" %*\r\n`);
  } else {
    const ver = path.join(versionsDir, '2.1.345');
    fs.writeFileSync(ver, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(impl)} "$@"\n`, { mode: 0o755 });
    claudeBin = path.join(localBin, 'claude');
    fs.symlinkSync(ver, claudeBin);
  }
  if (signedIn) fs.writeFileSync(credFile, JSON.stringify({ claudeAiOauth: { accessToken: 'mock-e2e-oauth-token' } }) + '\n', { mode: 0o600 });
  const agy = path.join(localBin, process.platform === 'win32' ? 'agy.cmd' : 'agy');
  fs.writeFileSync(agy, process.platform === 'win32' ? '@echo off\r\nexit /b 1\r\n' : '#!/bin/sh\necho "not signed in"\nexit 1\n', { mode: 0o755 });
  const shim = path.join(spyBin, 'os-spy-shim.mjs');
  fs.writeFileSync(shim, spyShimJs(spyFile, path.join(root, 'qa-picked-folder')));
  for (const name of ['xdg-open', 'open', 'zenity', 'kdialog', 'osascript']) {
    if (process.platform === 'win32') fs.writeFileSync(path.join(spyBin, `${name}.cmd`), `@echo off\r\n"${process.execPath}" "${shim}" ${name} %*\r\n`);
    else fs.writeFileSync(path.join(spyBin, name), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(shim)} ${name} "$@"\n`, { mode: 0o755 });
  }
  return { homeDir, agentDir, claudeDir, localBin, spyBin, claudeBin, agy, mockLog };
}

async function bootServer(repo, root, w, port, spyFile) {
  const socket = `upa-nat-qa2-${port}`;
  const env = {
    ...process.env,
    HOME: w.homeDir,
    ...(process.platform === 'win32' ? { USERPROFILE: w.homeDir } : {}),
    KRIYA_MODE: 'one',
    KRIYA_RUNTIME: 'native',
    KRIYA_SESSION_HOST: 'direct',
    KRIYA_NATIVE_GUARD: 'unguarded',
    KRIYA_VOICE_AUTO_SETUP: '0',
    KRIYA_QA_OS_SPY: spyFile,
    UPA_HOME: w.agentDir,
    UPA_PORT: String(port),
    UPA_CANVAS_PORT: String(port + 1),
    KRIYA_ONE_PORT: String(port),
    UPA_CLAUDE_BIN: w.claudeBin,
    UPA_TOOLS: 'none',
    UPA_TMUX_SOCKET: socket,
    KRIYA_ONE_HEALTH_MS: '0',
    KRIYA_ONE_CLI: '0',
    UPA_ENGINE_INSTALL: '0',
    CLAUDE_CONFIG_DIR: w.claudeDir,
    UPA_AGY_BIN: w.agy,
    UPA_AGY_HOME: path.join(root, 'agyhome'),
    CODEX_HOME: path.join(root, 'codexhome'),
    PATH: [w.spyBin, w.localBin, path.dirname(process.execPath), process.env.PATH || '/usr/bin:/bin'].join(path.delimiter),
  };
  for (const k of ['UPA_NO_AGENTS', 'UPA_STUB_MASTER', 'UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'KRIYA_ONE_MODEL_URL', 'KRIYA_ONE_MODEL', 'KRIYA_ONE_CONTAINER', 'KRIYA_ONE_BIND', 'UPA_BRAND']) delete env[k];
  const t0 = Date.now();
  const child = spawn(process.execPath, [path.join(repo, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stderr.on('data', (d) => (out += d));
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`server boot timed out:\n${out.slice(-3000)}`)), 45_000);
    child.stdout.on('data', (d) => {
      out += d;
      if (out.includes('upa: http')) clearTimeout(t), resolve();
    });
    child.once('exit', (c) => (clearTimeout(t), reject(new Error(`server exited early (${c}):\n${out.slice(-3000)}`))));
  });
  return { child, socket, bootMs: Date.now() - t0, log: () => out };
}

async function stopServer(srv) {
  if (!srv) return;
  if (srv.child.exitCode === null) {
    await new Promise((r) => {
      const t = setTimeout(() => {
        try {
          srv.child.kill('SIGKILL');
        } catch {}
        r();
      }, 4000);
      srv.child.once('exit', () => (clearTimeout(t), r()));
      srv.child.kill('SIGTERM');
    });
  }
  // The sessions' tmux and the sign-in one (claudelogin.ts: kriya-signin-<socket>, left running by `auth login`).
  if (process.platform !== 'win32') for (const s of [srv.socket, `kriya-signin-${srv.socket}`]) spawnSync('tmux', ['-L', s, 'kill-server'], { stdio: 'ignore' });
}

const readJsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : []);

// ---------------------------------------------------------------- in-page probes

/** Runs in the page: visible text, overflow, structural DOM hash input, theme. */
function pageProbe() {
  const skel = [];
  const walk = (el, d) => {
    if (d > 40 || skel.length > 6000) return;
    const cs = el.getClientRects?.().length;
    if (!cs && el !== document.body) return;
    const cls = [...(el.classList ?? [])].filter((c) => !/\d{3,}/.test(c)).sort().join('.');
    const data = [...el.attributes].map((a) => a.name).filter((n) => n.startsWith('data-') || n === 'role' || n === 'aria-label').sort().join(',');
    skel.push(`${d}:${el.tagName}${cls ? '.' + cls : ''}${data ? '[' + data + ']' : ''}`);
    for (const c of el.children) walk(c, d + 1);
  };
  walk(document.body, 0);
  const de = document.documentElement;
  return {
    text: document.body?.innerText ?? '',
    overflowPx: Math.max(de.scrollWidth - de.clientWidth, (document.body?.scrollWidth ?? 0) - de.clientWidth),
    skeleton: skel.join('\n'),
    theme: de.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark(os)' : 'light(os)'),
    bg: getComputedStyle(document.body).backgroundColor,
    title: document.title,
  };
}

/** Runs in the page: engine/model pickers in the chat header and duplicates among them. */
function topbarProbe() {
  const root = document.querySelector('header, .topbar, #top, .lp-top, [role="banner"]') ?? document.body;
  const vis = (el) => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
  const label = (el) => `${el.getAttribute('aria-label') ?? ''} ${el.getAttribute('title') ?? ''} ${el.id} ${el.className} ${el.textContent ?? ''}`.toLowerCase();
  const controls = [...root.querySelectorAll('select, button, [role="combobox"], [aria-haspopup]')].filter(vis);
  const pick = (re) => controls.filter((el) => re.test(label(el))).map((el) => ({ tag: el.tagName, id: el.id, cls: String(el.className).slice(0, 60), text: (el.textContent ?? '').trim().slice(0, 50), aria: el.getAttribute('aria-label') }));
  const engine = pick(/engine|claude|antigravity|codex|chatgpt|gemini/);
  const model = pick(/\bmodel|sonnet|opus|haiku|hydrogen|neon|effort/);
  const ids = new Set([...engine, ...model].map((x) => `${x.tag}#${x.id}.${x.cls}`));
  const selects = controls.filter((el) => el.tagName === 'SELECT').length;
  return { root: root.tagName + (root.id ? '#' + root.id : ''), engine, model, distinctPickers: ids.size, selects, controls: controls.length };
}

// ---------------------------------------------------------------- the runner

const FIXTURES = {
  'voice-ready': { nativeAvailable: true, bootstrap: { state: 'ready', engineSummary: 'Using local background voice (runs privately on this computer)', label: 'Everything is ready!', pct: 100 }, autoSetup: { state: 'ready' } },
};

export async function runWalkthrough(opts) {
  const repo = path.resolve(opts.repo);
  const out = path.resolve(opts.out);
  if (!fs.existsSync(path.join(repo, 'server', 'main.ts'))) throw new Error(`not a kriya-one checkout: ${repo}`);
  const chrome = resolveChromium(opts.chromium);
  if (!chrome) throw new Error('Chromium not found (--chromium, CHROMIUM_PATH or Playwright cache)');
  const { chromium } = loadPlaywright(repo);
  const shotsDir = path.join(out, 'screenshots');
  fs.mkdirSync(shotsDir, { recursive: true });
  const spyFile = path.join(out, 'os-spy.jsonl');
  fs.rmSync(spyFile, { force: true });
  fs.writeFileSync(spyFile, '');

  const report = {
    tool: 'nat-qa2-walkthrough',
    version: 1,
    startedAt: new Date().toISOString(),
    repo,
    commit: commitOf(repo),
    kriyaVersion: readSafe(path.join(repo, 'VERSION')).trim() || null,
    themes: opts.themes,
    viewport: VIEWPORT,
    chromium: chrome,
    osSpyFile: 'os-spy.jsonl',
    worlds: [],
    checkpoints: [],
  };
  const portBase = opts.port || Number(process.env.KRIYA_PORT_BASE || process.env.PORT || 0);
  let worldN = 0;
  const browser = await chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
  try {
    for (const leg of plan({ themes: opts.themes, filter: opts.filter })) {
      const port = portBase ? portBase + 2 * worldN : await portPairFrom();
      worldN++;
      const root = fs.mkdtempSync(path.join(os.tmpdir(), `nat-qa2-${leg.world}-${leg.theme}-`));
      const w = installWorld(root, { signedIn: leg.world === 'signedin', spyFile });
      const worldRec = { world: leg.world, theme: leg.theme, port, root: opts.keepTmp ? root : '(removed)', bootMs: 0, error: null, mockClaude: null };
      report.worlds.push(worldRec);
      let srv = null;
      log(`▶ world ${leg.world}/${leg.theme} on :${port} (${leg.journeys.length} journeys)`);
      try {
        srv = await bootServer(repo, root, w, port, spyFile);
        worldRec.bootMs = srv.bootMs;
        if (opts.bridge === undefined || opts.bridge === 'auto') {
          opts.bridge = !(await browserCanConnect(browser, `http://127.0.0.1:${port}`));
          report.netBridge = opts.bridge;
          log(`  network: ${opts.bridge ? 'browser sockets denied → Node bridge on' : 'direct'}`);
        }
        await runLeg({ browser, leg, base: `http://127.0.0.1:${port}`, w, out, shotsDir, spyFile, report, opts });
      } catch (e) {
        worldRec.error = String(e?.stack || e).slice(0, 4000);
        log(`  ✗ world error: ${String(e?.message || e).split('\n')[0]}`);
        for (const j of leg.journeys) {
          if (!report.checkpoints.some((c) => c.key === keyOf(j.id, leg.theme))) report.checkpoints.push(blankCheckpoint(j, leg, `world failed: ${String(e?.message || e).split('\n')[0]}`));
        }
      } finally {
        const ev = readJsonl(w.mockLog);
        worldRec.mockClaude = { starts: ev.filter((e) => e.event === 'start').length, turns: ev.filter((e) => e.event === 'turn').length, authLogins: ev.filter((e) => e.event === 'auth-login').length, settingSources: ev.find((e) => e.event === 'start')?.settingSources ?? null };
        await stopServer(srv);
        if (srv) fs.writeFileSync(path.join(out, `server-${leg.world}-${leg.theme}.log`), srv.log().slice(-200_000));
        if (!opts.keepTmp) fs.rmSync(root, { recursive: true, force: true });
      }
    }
  } finally {
    await browser.close().catch(() => {});
  }
  const spy = readJsonl(spyFile);
  report.osSpy = { entries: spy.length, openExternal: spy.filter((e) => e.kind === 'openExternal').length, pickFolder: spy.filter((e) => e.kind === 'pickFolder').length, sources: [...new Set(spy.map((e) => e.source))] };
  report.finishedAt = new Date().toISOString();
  report.summary = summarize(report);
  fs.writeFileSync(path.join(out, 'run-report.json'), JSON.stringify(report, null, 2));
  return report;
}

export function summarize(report) {
  const cps = report.checkpoints;
  const proofs = cps.flatMap((c) => c.asserts.filter((a) => a.name.startsWith('osSpy') && a.ok));
  return {
    journeys: new Set(cps.map((c) => c.journey)).size,
    checkpoints: cps.length,
    pass: cps.filter((c) => c.status === 'PASS').length,
    fail: cps.filter((c) => c.status === 'FAIL').length,
    blocked: cps.filter((c) => c.status === 'BLOCKED').length,
    osSpyProofs: proofs.length,
    anomalies: cps.reduce((n, c) => n + c.anomalies.length, 0),
    byKind: cps.flatMap((c) => c.anomalies).reduce((m, a) => ((m[a.kind] = (m[a.kind] ?? 0) + 1), m), {}),
  };
}

function blankCheckpoint(j, leg, error) {
  return { key: keyOf(j.id, leg.theme), journey: j.id, title: j.title, area: j.area, intent: j.intent, theme: leg.theme, world: leg.world, status: 'FAIL', error, screenshot: null, telemetry: {}, asserts: [], anomalies: [{ kind: 'error', severity: 'error', detail: error }], domHash: null, textHash: null };
}

// ---------------------------------------------------------------- the Node network bridge (sandboxed containers)

/**
 * Can this Chromium open sockets? In jailed agent containers (seccomp/landlock) socket() is denied to the browser
 * (net::ERR_NETWORK_ACCESS_DENIED) while Node may still connect. Then every request to the Kriya server is carried by
 * Node: HTTP via node:http (cookies of the context, redirects left to the browser), the /api/events SSE stream as a
 * short window (EventSource reconnects by itself), and WebSockets (the devterm) piped through a Node WebSocket.
 */
export async function browserCanConnect(browser, base) {
  const ctx = await browser.newContext();
  try {
    const p = await ctx.newPage();
    await p.goto(base + '/favicon.ico', { timeout: 8000 });
    return true;
  } catch (e) {
    if (/ERR_NETWORK_ACCESS_DENIED|ERR_ACCESS_DENIED|ERR_CONNECTION_REFUSED.*denied/i.test(String(e?.message))) return false;
    return true; // a 404 or similar still proves a connection
  } finally {
    await ctx.close().catch(() => {});
  }
}

/** One HTTP request from Node; windowMs > 0: read a streaming body (SSE) for that long, then cut it. */
export function nodeRequest(url, { method = 'GET', headers = {}, body = null, windowMs = 0, timeoutMs = 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    const rq = http.request(url, { method, headers, timeout: timeoutMs }, (res) => {
      const chunks = [];
      let timer = null;
      const done = () => {
        clearTimeout(timer);
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) });
      };
      res.on('data', (c) => chunks.push(c));
      res.on('end', done);
      res.on('error', done);
      if (windowMs) timer = setTimeout(() => (res.removeListener('end', done), rq.destroy(), done()), windowMs);
    });
    rq.on('timeout', () => rq.destroy(new Error('timeout')));
    rq.on('error', (e) => (e.code === 'ECONNRESET' && windowMs ? null : reject(e)));
    if (body) rq.write(body);
    rq.end();
  });
}

/** The Sec-Fetch-* headers Chromium would send for a same-origin request of this resource type. */
export function secFetchFor(req) {
  const type = req.resourceType();
  const nav = req.isNavigationRequest();
  if (nav) return { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': req.frame()?.parentFrame() ? 'iframe' : 'document', 'sec-fetch-site': 'same-origin', 'sec-fetch-user': '?1' };
  const dest = { script: 'script', stylesheet: 'style', image: 'image', font: 'font', media: 'audio', manifest: 'manifest' }[type] ?? 'empty';
  const mode = type === 'stylesheet' || type === 'image' || type === 'media' ? 'no-cors' : 'cors';
  return { 'sec-fetch-mode': mode, 'sec-fetch-dest': dest, 'sec-fetch-site': 'same-origin' };
}

export async function installNetBridge(ctx, bases, stats = { http: 0, sse: 0, ws: 0 }) {
  const list = [bases].flat();
  const base = list[0];
  const ours = (href) => list.some((b) => href.startsWith(b + '/') || href === b);
  const cookieHeader = async (u) => (await ctx.cookies(u)).map((c) => `${c.name}=${c.value}`).join('; ');
  await ctx.route((u) => ours(u.href), async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    try {
      // node:http, not fetch: undici rewrites Sec-Fetch-* (and Playwright's route.fetch is denied: connect EACCES).
      const headers = { ...(await req.allHeaders()) };
      for (const k of Object.keys(headers)) if (k.startsWith(':') || ['accept-encoding', 'host', 'connection', 'content-length'].includes(k)) delete headers[k];
      const ck = await cookieHeader(req.url());
      if (ck) headers.cookie = ck;
      // Chromium adds Sec-Fetch-* after interception; Kriya issues its panel key only to a real top-level navigation
      // (server/panelauth.ts mayIssue), so put back what the browser would have sent.
      if (!headers['sec-fetch-mode'] || req.isNavigationRequest()) Object.assign(headers, secFetchFor(req));
      const method = req.method();
      const sse = u.pathname === '/api/events';
      if (sse) stats.sse++;
      else stats.http++;
      const r = await nodeRequest(req.url(), { method, headers, body: method === 'GET' || method === 'HEAD' ? null : req.postDataBuffer(), windowMs: sse ? 1200 : 0 });
      const out = {};
      for (const [k, v] of Object.entries(r.headers)) {
        if (['content-length', 'transfer-encoding', 'connection', 'keep-alive'].includes(k)) continue;
        out[k] = Array.isArray(v) ? v.join('\n') : String(v);
      }
      const body = sse ? Buffer.concat([Buffer.from('retry: 800\n\n'), r.body]) : r.body;
      if (r.status >= 400) (stats.errors ??= []).push(`${method} ${u.pathname} → ${r.status} ${body.toString('utf8', 0, 200)}`);
      return route.fulfill({ status: r.status, headers: out, body });
    } catch (e) {
      (stats.errors ??= []).push(`${req.method()} ${u.pathname}: ${String(e?.message || e).slice(0, 160)}`);
      return route.abort('failed').catch(() => {});
    }
  });
  await ctx.routeWebSocket((u) => ours(u.href.replace(/^ws/, 'http')), async (ws) => {
    stats.ws++;
    const url = ws.url();
    const server = new WebSocket(url, { headers: { cookie: await cookieHeader(url.replace(/^ws/, 'http')), origin: base } });
    server.binaryType = 'arraybuffer';
    const queue = [];
    server.onopen = () => queue.splice(0).forEach((m) => server.send(m));
    server.onmessage = (ev) => ws.send(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data));
    server.onclose = (ev) => ws.close({ code: ev.code === 1005 ? 1000 : ev.code, reason: ev.reason }).catch(() => {});
    server.onerror = () => ws.close({ code: 1011, reason: 'bridge error' }).catch(() => {});
    ws.onMessage((m) => (server.readyState === 1 ? server.send(m) : queue.push(m)));
    ws.onClose(() => server.close());
  });
  return stats;
}

async function runLeg({ browser, leg, base, w, out, shotsDir, spyFile, report, opts }) {
  // Under the bridge the PWA service worker is blocked: its own fetches would bypass the bridge (and 503 offline).
  const ctx = await browser.newContext({ viewport: VIEWPORT, colorScheme: leg.theme, deviceScaleFactor: 1, reducedMotion: 'reduce', serviceWorkers: opts.bridge ? 'block' : 'allow' });
  if (opts.bridge) {
    const worldRec = report.worlds.find((x) => x.world === leg.world && x.theme === leg.theme);
    const p = Number(new URL(base).port);
    worldRec.netBridge = await installNetBridge(ctx, [base, `http://127.0.0.1:${p + 1}`]); // + the canvas origin
  }
  const page = await ctx.newPage();
  // Telemetry buffers, sliced per checkpoint.
  const ev = { http: [], console: [], pageErrors: [], requestFailed: [], navs: [], requests: [], popups: [] };
  page.on('response', (r) => r.status() >= 400 && ev.http.push({ status: r.status(), method: r.request().method(), url: r.url().replace(base, ''), at: Date.now() }));
  page.on('requestfailed', (r) => r.failure()?.errorText !== 'net::ERR_ABORTED' && ev.requestFailed.push(`${r.method()} ${r.url().replace(base, '')}: ${r.failure()?.errorText}`));
  page.on('console', (m) => m.type() === 'error' && ev.console.push(m.text().slice(0, 500)));
  page.on('pageerror', (e) => ev.pageErrors.push(String(e?.message || e).slice(0, 500)));
  page.on('framenavigated', (f) => f === page.mainFrame() && ev.navs.push(f.url().replace(base, '')));
  page.on('request', (r) => ev.requests.push(r.url()));
  ctx.on('page', (p) => ev.popups.push(p.url()));
  const mark = () => Object.fromEntries(Object.entries(ev).map(([k, v]) => [k, v.length]));
  const since = (m, k) => ev[k].slice(m[k]);
  const state = { base, w, spyFile, theme: leg.theme, out };

  for (const j of leg.journeys) {
    const key = keyOf(j.id, leg.theme);
    const t0 = Date.now();
    const m = mark();
    const spyMark = readJsonl(spyFile).length;
    const bridgeMark = report.worlds.at(-1)?.netBridge?.errors?.length ?? 0;
    const asserts = [];
    const extra = {};
    let error = null;
    const jctx = { page, ctx, ev, m, since, asserts, extra, spyMark, state, journey: j, themeAtStart: null };
    log(`  · ${key}`);
    try {
      if (j.viewport) await page.setViewportSize(j.viewport);
      jctx.themeAtStart = await page.evaluate(() => document.documentElement.dataset.theme || '').catch(() => '');
      for (const s of j.steps) await runStep(s, jctx);
    } catch (e) {
      error = String(e?.message || e).split('\n').slice(0, 3).join(' ');
    }
    // Screenshot + probes (also on error: the founder wants to see what broke).
    const shotRel = `screenshots/${key}.png`;
    let png = null;
    try {
      png = await page.screenshot({ path: path.join(out, shotRel), fullPage: !!opts.fullPage, animations: 'disabled', caret: 'hide' });
    } catch (e) {
      error = error ?? `screenshot failed: ${e.message}`;
    }
    let probe = { text: '', overflowPx: 0, skeleton: '', theme: '', bg: '', title: '' };
    try {
      probe = await page.evaluate(pageProbe);
    } catch {}
    if (!error && j.shotThen) {
      try {
        for (const s of j.shotThen) await runStep(s, jctx);
      } catch (e) {
        error = String(e?.message || e).split('\n')[0];
      }
    }
    // Idle request rate: what the page does on its own once settled.
    // (/api/events is the SSE stream: under the Node bridge it reconnects every ~2 s by design, so it is not counted.)
    const idleStart = ev.requests.length;
    await page.waitForTimeout(opts.idleMs ?? 1500);
    const idleReqs = ev.requests.slice(idleStart).filter((u) => !u.includes('/api/events'));
    const idleReqPerSec = +((idleReqs.length * 1000) / (opts.idleMs ?? 1500)).toFixed(2);
    const gotos = j.steps.filter((s) => s.do === 'goto').length;
    const navUrls = since(m, 'navs');
    const scan = scanText(probe.text);
    const telemetry = {
      url: page.url().replace(base, ''),
      http: since(m, 'http').map(({ at, ...r }) => r),
      requestFailed: since(m, 'requestFailed'),
      console: since(m, 'console'),
      pageErrors: since(m, 'pageErrors'),
      textLeaks: scan.leaks,
      dockerCopy: scan.docker,
      overflowPx: probe.overflowPx,
      navigations: navUrls.length,
      navUrls,
      reloadLoop: detectReloadLoop(navUrls, gotos),
      idleReqPerSec,
      osSpy: readJsonl(spyFile).slice(spyMark),
      popups: since(m, 'popups'),
      theme: probe.theme,
      bg: probe.bg,
      title: probe.title,
      ...extra,
    };
    if (error) asserts.push({ name: 'steps', ok: false, detail: error });
    // Server-side errors the bridge saw during this checkpoint (e.g. a tmux socket the sandbox refuses).
    const envNotes = (report.worlds.at(-1)?.netBridge?.errors ?? []).slice(bridgeMark).filter((e) => ENV_LIMIT_RE.test(e));
    const verdict = evaluateCheckpoint(telemetry, asserts, { allowHttp: j.allowHttp ?? [], envNotes });
    const cp = {
      key,
      journey: j.id,
      title: j.title,
      area: j.area,
      intent: j.intent,
      theme: leg.theme,
      world: leg.world,
      viewport: j.viewport ?? VIEWPORT,
      status: verdict.status,
      error,
      durationMs: Date.now() - t0,
      screenshot: png ? shotRel : null,
      pngSha256: png ? sha256(png) : null,
      domHash: sha256(probe.skeleton).slice(0, 16),
      textHash: sha256(probe.text.replace(/\d+/g, '#').replace(/\s+/g, ' ')).slice(0, 16),
      telemetry,
      asserts,
      anomalies: verdict.anomalies,
    };
    report.checkpoints.push(cp);
    log(`    ${cp.status === 'PASS' ? '✓' : cp.status === 'BLOCKED' ? '⊘' : '✗'} ${cp.status} ${verdict.anomalies.map((a) => a.kind).join(',')}`);
    // Clean-up steps (not judged).
    for (const s of j.after ?? []) await runStep({ ...s, optional: true }, jctx).catch(() => {});
    if (j.viewport) await page.setViewportSize(VIEWPORT);
  }
  await ctx.close();
}

const expand = (v) => (v === '$PASSWORD' ? PASSWORD : v);

export async function runStep(s, jc) {
  const { page, state } = jc;
  const to = s.timeout ?? 12_000;
  try {
    switch (s.do) {
      case 'goto':
        await page.goto(state.base + s.path, { waitUntil: s.waitUntil ?? 'networkidle', timeout: 30_000 }).catch(async (e) => {
          // networkidle never comes on a page that polls: fall back to "load".
          if (!/Timeout/.test(e.message)) throw e;
        });
        return;
      case 'waitFor':
        await page.waitForSelector(s.sel, { state: s.state ?? 'visible', timeout: to });
        return;
      case 'click':
        await page.locator(s.sel).first().click({ timeout: to });
        return;
      case 'fill':
        await page.locator(s.sel).first().fill(expand(s.value), { timeout: to });
        return;
      case 'type':
        await page.locator(s.sel).first().pressSequentially(s.text, { delay: 30, timeout: to });
        return;
      case 'press':
        await page.keyboard.press(s.key);
        return;
      case 'sleep':
        await page.waitForTimeout(s.ms);
        return;
      case 'waitUrl':
        await page.waitForURL((u) => new URL(u).pathname === s.path, { timeout: to });
        return;
      case 'waitText':
        await page.waitForFunction((t) => (document.body.innerText || '').includes(t), s.text, { timeout: to });
        return;
      case 'viewport':
        await page.setViewportSize({ width: s.width, height: s.height });
        return;
      case 'mode':
        await page.locator(`[data-mode-switch] label:has(input[value="${s.to}"])`).first().click({ timeout: to });
        await page.waitForFunction((m) => document.documentElement.dataset.settingsMode === m, s.to, { timeout: to });
        return;
      case 'route': {
        const body = JSON.stringify(FIXTURES[s.fixture]);
        state.routes ??= {};
        state.routes[s.url] = (route) => route.fulfill({ status: 200, contentType: 'application/json', body });
        await page.route(s.url, state.routes[s.url]);
        return;
      }
      case 'unroute':
        await page.unroute(s.url, state.routes?.[s.url]);
        return;
      case 'action':
        if (!ACTIONS[s.name]) throw new Error(`unknown action ${s.name}`);
        await ACTIONS[s.name](jc, s);
        return;
      case 'assert':
        await doAssert(s, jc);
        return;
      default:
        throw new Error(`unknown op ${s.do}`);
    }
  } catch (e) {
    if (s.optional) return;
    throw new Error(`${s.do}${s.sel ? ` ${s.sel}` : s.name ? ` ${s.name}` : s.path ? ` ${s.path}` : ''}: ${String(e?.message || e).split('\n')[0]}`);
  }
}

async function doAssert(s, jc) {
  const { page, asserts, since, m, ev } = jc;
  const push = (name, ok, detail) => asserts.push({ name, ok, detail, why: s.why });
  switch (s.kind) {
    case 'maxNavigations': {
      const n = since(m, 'navs').length;
      return push(`maxNavigations≤${s.max}`, n <= s.max, `${n} main-frame navigations ${JSON.stringify(since(m, 'navs'))}`);
    }
    case 'noStatus': {
      const bad = since(m, 'http').filter((r) => r.status === s.status);
      return push(`no HTTP ${s.status}`, bad.length === 0, bad.length ? bad.map((r) => `${r.method} ${r.url}`).join(', ') : '0 seen');
    }
    case 'interactive': {
      const loc = page.locator(s.sel).first();
      let ok = false;
      let detail = '';
      try {
        await loc.fill('typing-check', { timeout: 3000 });
        ok = (await loc.inputValue()) === 'typing-check';
        await loc.fill('');
        detail = ok ? 'typed and read back' : 'value did not stick';
      } catch (e) {
        detail = e.message.split('\n')[0];
      }
      return push(`interactive ${s.sel}`, ok, detail);
    }
    case 'visible': {
      const ok = await page.locator(s.sel).first().isVisible().catch(() => false);
      return push(`visible ${s.sel}`, ok, ok ? 'visible' : 'not visible');
    }
    case 'count': {
      const n = await page.locator(s.sel).count();
      return push(`count ${s.sel} == ${s.eq}`, n === s.eq, `count=${n}`);
    }
    case 'text': {
      const t = await page.evaluate(() => document.body.innerText || '');
      return push(`text "${s.text}"`, t.includes(s.text), t.includes(s.text) ? 'present' : 'missing');
    }
    case 'settingsMode': {
      const mode = await page.evaluate(() => document.documentElement.dataset.settingsMode || '');
      return push(`settingsMode=${s.mode}`, mode === s.mode, `mode=${mode}`);
    }
    case 'themeFlipped': {
      const now = await page.evaluate(() => document.documentElement.dataset.theme || '');
      const before = jc.themeAtStart ?? '';
      return push('themeFlipped', now !== before && !!now, `data-theme ${before || '(os)'} → ${now || '(os)'}`);
    }
    case 'noPopup': {
      await page.waitForTimeout(500);
      const p = since(m, 'popups');
      return push('noPopup', p.length === 0, p.length ? `popup(s): ${p.join(', ')}` : '0 popup windows');
    }
    case 'osSpy': {
      const re = s.match ? new RegExp(s.match) : null;
      const deadline = Date.now() + (s.within ?? 5000);
      let hit = null;
      while (Date.now() < deadline && !hit) {
        hit = readJsonl(jc.state.spyFile).slice(jc.spyMark).find((e) => e.kind === s.op && (!re || re.test(e.url ?? '')));
        if (!hit) await page.waitForTimeout(200);
      }
      return push(`osSpy:${s.op}`, !!hit, hit ? `${hit.source}: ${hit.file} ${(hit.url ?? hit.args?.join(' ') ?? '').slice(0, 160)}` : `no ${s.op} recorded in os-spy.jsonl`);
    }
    default:
      throw new Error(`unknown assert ${s.kind}`);
  }
  void ev;
}

const ACTIONS = {
  /**
   * The OS bridge exactly as web/one/ui.js authLink calls it (POST /api/one/open-external from the panel), with an
   * allowed OAuth URL (must reach the OS launcher) and a hostile one (must be refused with 400 and never launched).
   */
  async openExternalProbe(jc) {
    const r = await jc.page.evaluate(async () => {
      const { api } = await import('/ui/one/core.js');
      const good = await api('/api/one/open-external', { url: 'https://claude.ai/oauth/authorize?code=true&client_id=nat-qa2-probe&state=qa2' }).then((x) => ({ ok: true, x }), (e) => ({ ok: false, e: String(e?.message || e) }));
      const bad = await api('/api/one/open-external', { url: 'https://evil.example/phish' }).then((x) => ({ ok: true, x }), (e) => ({ ok: false, e: String(e?.message || e) }));
      return { good, bad };
    });
    jc.extra.openExternalProbe = r;
    jc.asserts.push({ name: 'open-external allowed URL accepted', ok: r.good.ok, detail: JSON.stringify(r.good).slice(0, 200) });
    jc.asserts.push({ name: 'open-external hostile URL refused', ok: !r.bad.ok, detail: JSON.stringify(r.bad).slice(0, 200), why: 'only allow-listed https sign-in hosts may reach the OS browser' });
    await jc.page.waitForTimeout(600);
    const spy = readJsonl(jc.state.spyFile).slice(jc.spyMark).filter((e) => e.kind === 'openExternal');
    jc.asserts.push({ name: 'hostile URL never launched', ok: !spy.some((e) => /evil\.example/.test(e.url ?? '')), detail: `${spy.length} launch(es): ${spy.map((e) => e.url).join(', ')}` });
  },
  /** Live GET of the voice bootstrap (the real server, not the preview): its state goes into the telemetry. */
  async voiceBootstrapLive(jc) {
    const r = await jc.page.evaluate(async () => {
      const { api } = await import('/ui/one/core.js').catch(() => import('/ui/app/api.js'));
      return api('/api/one/voice/native/status').catch((e) => ({ error: String(e) }));
    });
    jc.extra.voiceBootstrap = { state: r?.bootstrap?.state ?? null, label: r?.bootstrap?.label ?? null, nativeAvailable: r?.nativeAvailable ?? null, error: r?.error };
    jc.asserts.push({ name: 'voiceBootstrapLive', ok: !r?.error && !!r?.bootstrap?.state, detail: JSON.stringify(jc.extra.voiceBootstrap) });
  },
  async topbarAudit(jc) {
    const t = await jc.page.evaluate(topbarProbe);
    jc.extra.topbar = t;
    const dupEngine = t.engine.length > 1;
    const dupModel = t.model.filter((x) => !t.engine.some((e) => e.id === x.id && e.cls === x.cls)).length > 1;
    jc.asserts.push({ name: 'one engine/model control in header', ok: !dupEngine && !dupModel && t.selects <= 1, detail: `engine=${t.engine.length} model=${t.model.length} selects=${t.selects} distinct=${t.distinctPickers}`, why: 'duplicate model/engine dropdowns confuse the user' });
  },
  async spokenTurn(jc) {
    const { page, state } = jc;
    await page.goto(state.base + '/', { waitUntil: 'load' });
    await page.waitForSelector('#input');
    await page.evaluate(async () => {
      const { api } = await import('/ui/app/api.js');
      await api('/api/chat', { text: 'Check my setup', voice: true });
    });
    const chatFile = path.join(state.w.agentDir, 'state', 'chat.jsonl');
    let msg = null;
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline && !msg) {
      msg = readJsonl(chatFile).find((m) => m.role === 'assistant') ?? null;
      if (!msg) await page.waitForTimeout(250);
    }
    jc.extra.spoken = { reply: !!msg, say: msg?.meta?.say ?? null };
    jc.asserts.push({ name: 'chat.jsonl meta.say', ok: !!msg?.meta?.say && /Everything is set up/.test(msg.meta.say), detail: msg ? `meta.say=${JSON.stringify(msg.meta?.say ?? null)}` : 'no assistant reply in 30 s' });
    const shown = await page.waitForFunction(() => /All checks passed/.test(document.body.innerText || ''), null, { timeout: 12_000 }).then(() => true, () => false);
    jc.asserts.push({ name: 'reply rendered', ok: shown, detail: shown ? 'reply text visible' : 'reply text not on screen' });
    const badge = await page.evaluate(() => /spoken reply/i.test(document.body.innerText || ''));
    jc.asserts.push({ name: 'spoken reply badge', ok: badge, detail: badge ? '"spoken reply" label shown' : 'no "spoken reply" label' });
    await page.waitForTimeout(400);
  },
  async devtermOpen(jc) {
    const { page } = jc;
    await page.click('#btn-more');
    await page.locator('.lp-menu [data-view="devterm"]').click();
    // First open: a warning with "Open terminal"; a session still alive skips straight to the terminal.
    const first = await Promise.race([page.waitForSelector('.devterm-warn', { timeout: 12_000 }).then(() => 'warn'), page.waitForSelector('.devterm-screen', { state: 'attached', timeout: 12_000 }).then(() => 'terminal')]);
    jc.extra.devtermFirstScreen = first;
    if (first === 'warn') {
      await page.click('[data-devterm="open"]');
      await page.waitForSelector('.devterm-screen', { state: 'attached', timeout: 12_000 });
    }
    const ok = await page.waitForFunction(() => (document.querySelector('.devterm-status')?.textContent || '').includes('Connected'), null, { timeout: 12_000 }).then(() => true, () => false);
    jc.asserts.push({ name: 'devterm Connected', ok, detail: ok ? 'status Connected' : 'never Connected' });
    await page.waitForTimeout(500);
  },
};

function commitOf(repo) {
  if (process.env.KRIYA_QA_COMMIT) return process.env.KRIYA_QA_COMMIT;
  const r = spawnSync('git', ['-C', repo, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' });
  if (r.status === 0) return r.stdout.trim();
  // A worktree whose .git points at a gitdir this machine can't run git in: read HEAD by hand.
  try {
    const gd = /gitdir:\s*(.+)/.exec(fs.readFileSync(path.join(repo, '.git'), 'utf8'))?.[1]?.trim();
    const head = fs.readFileSync(path.join(gd, 'HEAD'), 'utf8').trim();
    return /^[0-9a-f]{40}$/.test(head) ? head.slice(0, 7) : head;
  } catch {}
  return null;
}
function readSafe(f) {
  try {
    return fs.readFileSync(f, 'utf8');
  } catch {
    return '';
  }
}
function log(s) {
  if (!process.env.NAT_QA2_QUIET) process.stderr.write(s + '\n');
}

const HELP = `node run.mjs --repo <kriya-one> --out <dir> [--baselines <dir>] [--theme light|dark|both] [--filter <re>] [--port <base>] [--chromium <path>] [--net-bridge auto|on|off] [--commit <sha>] [--keep-tmp] [--full-page]`;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(e.message + '\n' + HELP);
    process.exit(2);
  }
  if (o.help || !o.repo || !o.out) {
    console.error(HELP);
    process.exit(o.help ? 0 : 2);
  }
  runWalkthrough(o).then(
    (r) => {
      console.log(JSON.stringify(r.summary, null, 2));
      if (o.baselines) console.error(`next: node ${path.join(HERE, 'shard.mjs')} --report ${path.join(o.out, 'run-report.json')} --baselines ${o.baselines}`);
      process.exit(r.summary.fail ? 1 : 0);
    },
    (e) => {
      console.error(e);
      process.exit(3);
    },
  );
}

export { JOURNEYS };
