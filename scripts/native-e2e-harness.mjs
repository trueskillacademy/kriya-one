#!/usr/bin/env node
// NAT-QA1: 3-OS Instrumented E2E Harness for Kriya Native with a Realistic Mock/Replay Claude CLI.
// Simulates the full user journey with ZERO API burn:
//   clean data dir -> mock Claude versions/2.1.345 symlink -> boot Kriya Native (real master session!)
//   -> Password setup -> AI provider auto-detection -> "Setting things up…" voice setup screen
//   -> Chat spoken turn ([you (spoken)] -> mock Claude verifies master/CLAUDE.md & SAY: rule,
//      writes JSONL transcript, fires Stop hook -> Kriya extracts meta.say into chat.jsonl!)
//   -> Playwright walk of Express Settings, Advanced Settings, Chat view, and Native Developer Terminal
//      asserting 0 console/page/network errors, 0 stray null/undefined, 0 Docker/jail copy, 0 horizontal overflow.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const STRAY_NULL_RE = /\bnull\b|\bundefined\b|nullnull|onnull/i;
export const DOCKER_COPY_RE = /\b(docker|containers?|colima|kriya one image|command jail)\b/i;

export function resolveChromium() {
  if (process.env.CHROMIUM_PATH && fs.existsSync(process.env.CHROMIUM_PATH)) return process.env.CHROMIUM_PATH;
  const cacheDir = path.join(os.homedir(), '.cache', 'ms-playwright');
  try {
    const dirs = fs
      .readdirSync(cacheDir)
      .filter((d) => /^chromium-\d+$/.test(d))
      .sort()
      .reverse();
    for (const d of dirs) {
      for (const rel of [
        'chrome-linux64/chrome',
        'chrome-linux-arm64/chrome',
        'chrome-linux/chrome',
        'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
        'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
        'chrome-win/chrome.exe',
      ]) {
        const p = path.join(cacheDir, d, rel);
        if (fs.existsSync(p)) return p;
      }
    }
  } catch {}
  return '';
}

function freePortPair() {
  return new Promise((resolve, reject) => {
    const s1 = net.createServer();
    s1.once('error', reject);
    s1.listen(0, '127.0.0.1', () => {
      const p1 = s1.address().port;
      const s2 = net.createServer();
      s2.once('error', () => {
        s1.close(() => resolve(freePortPair()));
      });
      s2.listen(p1 + 1, '127.0.0.1', () => {
        s2.close(() => s1.close(() => resolve(p1)));
      });
    });
  });
}

/**
 * Realistic Mock/Replay Claude CLI source (pure Node ESM).
 * - Responds to `--version` with `2.1.345 (Claude Code)`.
 * - Simulates real Claude Code's `--setting-sources user` behavior: if `--setting-sources user` is passed,
 *   it skips reading `cwd/CLAUDE.md` (proving NAT-CLAUDE1 is actually fixed!).
 * - When `--setting-sources user` is absent, reads `cwd/CLAUDE.md`, checks for `SAY:` spoken reply rules,
 *   writes a realistic Claude Code transcript JSONL entry, fires the real `Stop` hook from `--settings`,
 *   and draws the realistic interactive prompt box.
 */
const makeMockClaudeJs = (logFile) => `import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
if (args.includes('--version') || args.includes('-v')) {
  process.stdout.write('2.1.345 (Claude Code)\\n');
  process.exit(0);
}

const argOf = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : '';
};

const sessionId = argOf('--session-id') || argOf('--resume') || 'mock-session';
const settingsFile = argOf('--settings');
const settingSources = argOf('--setting-sources');
const logFile = ${JSON.stringify(logFile || '')};
const cwd = process.cwd();
const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');

const record = (ev) => {
  if (!logFile) return;
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.appendFileSync(logFile, JSON.stringify({ ts: new Date().toISOString(), ...ev }) + '\\n');
  } catch {}
};

// Kriya asks which models there are (server/claudemodels.ts): a control request, not a session, so no 'start' is logged.
if (args.includes('-p') && argOf('--input-format') === 'stream-json' && args.includes('--no-session-persistence')) {
  record({ event: 'models' });
  const models = [{ value: 'opus', resolvedModel: 'claude-opus-5-6', displayName: 'Opus 5.6' }, { value: 'sonnet', resolvedModel: 'claude-sonnet-5-6', displayName: 'Sonnet 5.6' }];
  process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', response: { models } } }) + '\\n', () => process.exit(0));
  await new Promise(() => {});
}

// Mirror real Claude Code: --setting-sources user skips project CLAUDE.md!
const restrictedSources = settingSources === 'user';
const claudeMdPath = path.join(cwd, 'CLAUDE.md');
let claudeMd = '';
let loadedClaudeMd = false;
let hasSayRule = false;
if (!restrictedSources && fs.existsSync(claudeMdPath)) {
  claudeMd = fs.readFileSync(claudeMdPath, 'utf8');
  loadedClaudeMd = true;
  hasSayRule = /SAY:/i.test(claudeMd);
}

record({
  event: 'start',
  cwd,
  args,
  sessionId,
  settingSources: settingSources || null,
  loadedClaudeMd,
  hasSayRule,
});

const transcriptFile = path.join(
  configDir,
  'projects',
  path.resolve(cwd).replace(/[^a-zA-Z0-9]/g, '-'),
  sessionId + '.jsonl',
);
fs.mkdirSync(path.dirname(transcriptFile), { recursive: true });

let stopCmd = '';
if (settingsFile && fs.existsSync(settingsFile)) {
  try {
    const cfg = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    stopCmd = cfg?.hooks?.Stop?.[0]?.hooks?.[0]?.command || '';
  } catch {}
}

const drawPrompt = () => {
  process.stdout.write('\\n────────────────────────────────────\\n❯ \\n────────────────────────────────────\\n⏵⏵ don\\'t ask on (shift+tab to cycle)\\n');
};

drawPrompt();

let pending = '';
let flushTimer = null;
let turnIndex = 0;

const handlePrompt = (raw) => {
  const prompt = raw.replace(/\\x1b\\[[0-9;?]*[ -/]*[@-~]/g, '').trim();
  if (!prompt) return;
  turnIndex++;
  const spoken = /\\[you \\(spoken\\)/i.test(prompt);
  const replyText =
    loadedClaudeMd && hasSayRule && spoken
      ? 'SAY: Hello! Everything is set up and ready to help.\\n\\nAll checks passed: master loaded CLAUDE.md, saw your spoken message, and fired the Stop hook.'
      : loadedClaudeMd
        ? 'Hello! Master loaded CLAUDE.md and received your message.'
        : 'ERROR: CLAUDE.md was not loaded because --setting-sources user was passed.';

  const entry = {
    type: 'assistant',
    uuid: 'mock-msg-' + turnIndex,
    sessionId,
    timestamp: new Date().toISOString(),
    message: {
      id: 'msg_' + turnIndex,
      role: 'assistant',
      content: [{ type: 'text', text: replyText }],
    },
  };
  fs.appendFileSync(transcriptFile, JSON.stringify(entry) + '\\n', 'utf8');

  let stopHookFired = false;
  if (stopCmd) {
    try {
      const payload = JSON.stringify({
        session_id: sessionId,
        transcript_path: transcriptFile,
        last_assistant_message: replyText,
      });
      execSync(stopCmd, { input: payload, env: process.env, stdio: ['pipe', 'pipe', 'pipe'], timeout: 5000 });
      stopHookFired = true;
    } catch (e) {
      record({ event: 'stop_hook_error', error: String(e?.message || e) });
    }
  }

  record({
    event: 'turn',
    turn: turnIndex,
    prompt,
    spoken,
    loadedClaudeMd,
    hasSayRule,
    stopHookFired,
    replyText,
  });

  process.stdout.write('\\n● ' + replyText.replace(/\\n/g, '\\n  ') + '\\n');
  drawPrompt();
};

// Like real Claude Code: on a terminal (the direct host's pseudo-terminal, NAT-NOTMUX1) stdin is in raw mode, so a
// pasted multi-line prompt arrives whole instead of line by line (canonical mode would end the turn at its first line).
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  pending += chunk;
  if (flushTimer) clearTimeout(flushTimer);
  // Wait briefly for multi-line pastes + Enter to settle before replying.
  flushTimer = setTimeout(() => {
    const text = pending;
    pending = '';
    if (text.includes('\\n') || text.includes('\\r')) {
      handlePrompt(text);
    } else if (text.trim()) {
      handlePrompt(text);
    }
  }, 120);
});
process.stdin.on('end', () => process.exit(0));
`;

/**
 * Install the realistic mock Claude CLI with OS-specific versions/2.1.345 symlink (POSIX) or .cmd shim (Windows).
 */
export function installMockClaude({ homeDir, claudeDir, logFile }) {
  const localBin = path.join(homeDir, '.local', 'bin');
  const versionsDir = path.join(homeDir, '.local', 'share', 'claude', 'versions');
  fs.mkdirSync(localBin, { recursive: true });
  fs.mkdirSync(versionsDir, { recursive: true });
  fs.mkdirSync(claudeDir, { recursive: true });

  const implPath = path.join(versionsDir, 'mock-claude-impl.mjs');
  fs.writeFileSync(path.join(versionsDir, 'package.json'), '{"type":"module"}\n', 'utf8');
  fs.writeFileSync(implPath, makeMockClaudeJs(logFile), 'utf8');

  let claudeBin;
  if (process.platform === 'win32') {
    const verCmd = path.join(versionsDir, '2.1.345.cmd');
    const body = `@echo off\r\n"${process.execPath}" "${implPath}" %*\r\n`;
    fs.writeFileSync(verCmd, body, 'utf8');
    claudeBin = path.join(localBin, 'claude.cmd');
    fs.writeFileSync(claudeBin, `@echo off\r\ncall "${verCmd}" %*\r\n`, 'utf8');
  } else {
    const versionBin = path.join(versionsDir, '2.1.345');
    fs.writeFileSync(versionBin, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(implPath)} "$@"\n`, { mode: 0o755 });
    claudeBin = path.join(localBin, 'claude');
    fs.rmSync(claudeBin, { force: true });
    fs.symlinkSync(versionBin, claudeBin);
  }

  fs.writeFileSync(
    path.join(claudeDir, '.credentials.json'),
    JSON.stringify({ claudeAiOauth: { accessToken: 'mock-e2e-oauth-token' } }) + '\n',
    { mode: 0o600 },
  );

  return { claudeBin, localBin, logFile };
}

/**
 * Run the full instrumented Kriya Native E2E journey.
 * Returns a detailed report object; throws on any assertion failure.
 */
export async function runNativeE2E(opts = {}) {
  const chrome = opts.chromiumPath || resolveChromium();
  if (!chrome) throw new Error('Chromium not found (set CHROMIUM_PATH or install Playwright chromium)');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-native-e2e-'));
  const homeDir = path.join(root, 'home');
  const agentDir = path.join(root, 'agent');
  const claudeDir = path.join(homeDir, '.claude');
  const mockLog = path.join(root, 'mock-claude.jsonl');
  const port = await freePortPair();
  const base = `http://127.0.0.1:${port}`;
  const socket = `upa-nat-e2e-${port}`;
  const password = 'native-e2e-password-123';
  const shotsDir = opts.screenshotsDir || '';
  if (shotsDir) fs.mkdirSync(shotsDir, { recursive: true });

  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });

  const { claudeBin, localBin } = installMockClaude({ homeDir, claudeDir, logFile: mockLog });

  // Fake agy CLI (not signed in) so auto-detect picks our mock Claude cleanly
  const fakeAgy = path.join(localBin, process.platform === 'win32' ? 'agy.cmd' : 'agy');
  fs.writeFileSync(fakeAgy, process.platform === 'win32' ? '@echo off\r\nexit /b 1\r\n' : '#!/bin/sh\nexit 1\n', { mode: 0o755 });

  const env = {
    ...process.env,
    HOME: homeDir,
    ...(process.platform === 'win32' ? { USERPROFILE: homeDir } : {}),
    KRIYA_MODE: 'one',
    KRIYA_RUNTIME: 'native',
    KRIYA_SESSION_HOST: 'direct',
    KRIYA_NATIVE_GUARD: 'unguarded',
    KRIYA_VOICE_AUTO_SETUP: '0',
    KRIYA_MOCK_CLAUDE_LOG: mockLog,
    UPA_HOME: agentDir,
    UPA_PORT: String(port),
    UPA_CANVAS_PORT: String(port + 1),
    KRIYA_ONE_PORT: String(port),
    UPA_CLAUDE_BIN: claudeBin,
    UPA_TOOLS: 'none',
    UPA_TMUX_SOCKET: socket,
    KRIYA_ONE_HEALTH_MS: '0',
    KRIYA_ONE_CLI: '0',
    UPA_ENGINE_INSTALL: '0',
    CLAUDE_CONFIG_DIR: claudeDir,
    UPA_AGY_BIN: fakeAgy,
    UPA_AGY_HOME: path.join(root, 'agyhome'),
    CODEX_HOME: path.join(root, 'codexhome'),
    PATH: `${localBin}${path.delimiter}${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH || '/usr/bin:/bin'}`,
  };
  for (const k of [
    'UPA_NO_AGENTS',
    'UPA_STUB_MASTER',
    'UPA_MASTER_HARNESS',
    'UPA_MASTER_HARNESS_MODEL',
    'UPA_MASTER_MODEL',
    'UPA_PASSWORD',
    'UPA_SECRETS_FILE',
    'UPA_SERVICES_FILE',
    'UPA_AGENT_NAME',
    'UPA_ASR_URL',
    'UPA_TTS_URL',
    'UPA_LAUNCHPAD_URL',
    'UPA_LAUNCHPAD_TOKEN',
    'KRIYA_ONE_MODEL_URL',
    'KRIYA_ONE_MODEL',
    'KRIYA_ONE_CONTAINER',
    'KRIYA_ONE_BIND',
    'UPA_BRAND',
  ]) {
    delete env[k];
  }

  let serverOut = '';
  const server = spawn(process.execPath, [path.join(REPO, 'server', 'main.ts')], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr.on('data', (d) => (serverOut += d.toString()));

  let browser = null;
  try {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`Server boot timed out:\n${serverOut}`)), 30_000);
      server.stdout.on('data', (d) => {
        serverOut += d.toString();
        if (serverOut.includes('upa: http')) {
          clearTimeout(t);
          resolve();
        }
      });
      server.once('exit', (c) => {
        clearTimeout(t);
        reject(new Error(`Server exited early (${c}):\n${serverOut}`));
      });
    });

    const { chromium } = await import('playwright-core');
    browser = await chromium.launch({ executablePath: chrome });
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 860 }, colorScheme: 'light' });
    const page = await ctx.newPage();

    const consoleErrors = [];
    const pageErrors = [];
    const networkErrors = [];
    const overflowIssues = [];
    const nullLeaks = [];
    const copyLeaks = [];

    page.on('pageerror', (e) => pageErrors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') consoleErrors.push(m.text());
    });
    page.on('requestfailed', (r) => {
      // Ignore cancelled requests during intentional page navigations
      if (r.failure()?.errorText === 'net::ERR_ABORTED') return;
      networkErrors.push(`FAILED ${r.method()} ${r.url()}: ${r.failure()?.errorText}`);
    });
    page.on('response', (r) => {
      if (r.status() >= 400) networkErrors.push(`HTTP ${r.status()} ${r.url()}`);
    });

    const auditPage = async (label) => {
      await page.waitForTimeout(150);
      const res = await page.evaluate(() => ({
        text: document.body.innerText || '',
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      }));
      if (res.overflow > 1) overflowIssues.push(`${label}: overflow ${res.overflow}px`);
      const nm = res.text.match(STRAY_NULL_RE);
      if (nm) {
        const at = nm.index ?? 0;
        nullLeaks.push(`${label}: "${nm[0]}" in …${res.text.slice(Math.max(0, at - 60), at + 60)}…`);
      }
      const dm = res.text.match(DOCKER_COPY_RE);
      if (dm) {
        const at = dm.index ?? 0;
        copyLeaks.push(`${label}: "${dm[0]}" in …${res.text.slice(Math.max(0, at - 60), at + 60)}…`);
      }
    };

    // 1. Password setup
    await page.goto(`${base}/setup`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-native-setup="password"]');
    await auditPage('setup-password');
    await page.fill('input[name="password"]', password);
    await page.fill('input[name="password2"]', password);
    await page.click('button[type="submit"]');

    // 2. AI Provider auto-detection
    await page.waitForSelector('[data-native-detected]');
    await auditPage('setup-provider');

    // 3. "Setting things up…" post-sign-in voice setup screen (intercept status transitions for deterministic QA)
    let voicePolls = 0;
    const voiceRoute = async (route) => {
      voicePolls++;
      const bootstrap =
        voicePolls <= 1
          ? {
              state: 'downloading_engine',
              engineSummary: 'Using local background voice (runs privately on this computer)',
              label: 'Downloading voice engine…',
              pct: 48,
              downloadedMb: 21.6,
              totalMb: 45.0,
            }
          : voicePolls === 2
            ? {
                state: 'testing',
                engineSummary: 'Using local background voice (runs privately on this computer)',
                label: 'Testing voice readiness…',
                pct: 95,
              }
            : {
                state: 'ready',
                engineSummary: 'Using local background voice (runs privately on this computer)',
                label: 'Everything is ready!',
                pct: 100,
              };
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ nativeAvailable: true, bootstrap, autoSetup: { state: bootstrap.state === 'ready' ? 'ready' : 'installing' } }),
      });
    };
    await page.route('**/api/one/voice/native/status', voiceRoute);
    await page.click('[data-act="native-finish"]');
    await page.waitForSelector('[data-native-finishing]');
    await auditPage('setup-finishing');
    if (shotsDir) {
      await page.screenshot({ path: path.join(shotsDir, 'setup-finishing-light.png'), fullPage: true });
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.waitForTimeout(100);
      await page.screenshot({ path: path.join(shotsDir, 'setup-finishing-dark.png'), fullPage: true });
      await page.emulateMedia({ colorScheme: 'light' });
    }
    // NAT-UX4: ready shows the "Ready to experience the future →" button instead of jumping to Chat mid-read.
    await page.locator('[data-act="native-enter-chat"]').click({ timeout: 20_000 });
    // A new installation asks Classic or OS view once; this journey goes on in Classic.
    await page.waitForURL((u) => u.pathname === '/welcome', { timeout: 20_000 });
    await page.waitForSelector('[data-pick="classic"]');
    await auditPage('welcome');
    await page.click('[data-pick="classic"]');
    await page.waitForURL((u) => u.pathname === '/', { timeout: 20_000 });
    await page.unroute('**/api/one/voice/native/status', voiceRoute);
    await page.waitForSelector('#input');
    await auditPage('chat-initial');

    // 4. Send a real spoken chat turn via the panel's authenticated API -> mock Claude verifies master/CLAUDE.md & SAY:, fires Stop hook -> chat.jsonl has meta.say!
    await page.evaluate(async () => {
      const mod = '/ui/app/api.js';
      const { api } = await import(mod);
      await api('/api/chat', { text: 'Check my setup', voice: true });
    });

    // Wait for assistant reply to land in chat.jsonl with meta.say!
    const chatFile = path.join(agentDir, 'state', 'chat.jsonl');
    let assistantMsg = null;
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      if (fs.existsSync(chatFile)) {
        const rows = fs
          .readFileSync(chatFile, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l));
        assistantMsg = rows.find((m) => m.role === 'assistant');
        if (assistantMsg) break;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    if (!assistantMsg) {
      const mlog = fs.existsSync(mockLog) ? fs.readFileSync(mockLog, 'utf8') : '(no mock log)';
      throw new Error(`Timed out waiting for mock Claude assistant reply in ${chatFile}\n--- mockLog ---\n${mlog}\n--- serverOut ---\n${serverOut.slice(-2000)}`);
    }

    // Verify mock Claude event log
    const mockEvents = fs
      .readFileSync(mockLog, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    const startEv = mockEvents.find((e) => e.event === 'start');
    const turnEv = mockEvents.find((e) => e.event === 'turn');
    if (!startEv) throw new Error('Mock Claude never started');
    if (startEv.settingSources === 'user') throw new Error(`NAT-CLAUDE1 REGRESSION: master received --setting-sources user (${JSON.stringify(startEv.args)})`);
    if (!startEv.loadedClaudeMd || !startEv.hasSayRule) throw new Error(`Master failed to load CLAUDE.md with SAY: rule (${JSON.stringify(startEv)})`);
    if (!turnEv || !turnEv.spoken || !turnEv.stopHookFired) throw new Error(`Mock Claude turn failed (${JSON.stringify(turnEv)})`);
    if (!assistantMsg.meta?.say || !assistantMsg.meta.say.includes('Everything is set up')) {
      throw new Error(`Expected meta.say extracted in chat.jsonl, got: ${JSON.stringify(assistantMsg)}`);
    }

    // Verify assistant reply rendered in Chat UI
    await page.waitForFunction(() => (document.body.innerText || '').includes('All checks passed: master loaded CLAUDE.md'), { timeout: 10_000 });
    await auditPage('chat-after-reply');

    // 5. Open Native Developer Terminal (⋯ -> Terminal -> Open terminal -> verify built-in native terminal renders!)
    await page.click('#btn-more');
    await page.locator('.lp-menu [data-view="devterm"]').click();
    await page.waitForSelector('.devterm-warn');
    await auditPage('devterm-warning');
    await page.click('[data-devterm="open"]');
    await page.waitForSelector('.devterm-native');
    await page.waitForFunction(() => (document.querySelector('.devterm-status')?.textContent || '').includes('Connected'), { timeout: 10_000 });
    await auditPage('devterm-open');
    if (shotsDir) {
      await page.screenshot({ path: path.join(shotsDir, 'devterm-native-light.png'), fullPage: true });
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.waitForTimeout(100);
      await page.screenshot({ path: path.join(shotsDir, 'devterm-native-dark.png'), fullPage: true });
      await page.emulateMedia({ colorScheme: 'light' });
    }
    await page.click('[data-devterm="end"]');

    // 6. Walk Express & Advanced Settings screens
    const expressHashes = [
      '#settings',
      '#settings/assistant/brand',
      '#settings/signins/accounts',
      '#settings/look/theme',
      '#settings/voice/basics',
      '#settings/files/shares',
      '#settings/safety/shield',
      '#settings/updates/version',
    ];
    for (const h of expressHashes) {
      await page.goto(`${base}/setup${h}`, { waitUntil: 'networkidle' });
      await page.waitForSelector('#app > [data-setting]');
      await auditPage(`express:${h}`);
      if (shotsDir && h === '#settings/signins/accounts') {
        await page.screenshot({ path: path.join(shotsDir, 'express-signins-light.png'), fullPage: true });
        await page.emulateMedia({ colorScheme: 'dark' });
        await page.waitForTimeout(100);
        await page.screenshot({ path: path.join(shotsDir, 'express-signins-dark.png'), fullPage: true });
        await page.emulateMedia({ colorScheme: 'light' });
      }
    }

    // Switch to Advanced and walk key Advanced screens
    await page.click('[data-mode-switch] label:has(input[value="advanced"])');
    await page.waitForFunction(() => document.documentElement.dataset.settingsMode === 'advanced');
    const advHashes = [
      '#settings/engines/engines',
      '#settings/signins/accounts',
      '#settings/voice/how',
      '#settings/shield/overview',
      '#settings/code/devterm',
      '#settings/system/diagnostics',
      '#settings/system/shares',
    ];
    for (const h of advHashes) {
      await page.goto(`${base}/setup${h}`, { waitUntil: 'networkidle' });
      await page.waitForSelector('#app > [data-setting]');
      await auditPage(`advanced:${h}`);
    }

    const summary = {
      ok:
        consoleErrors.length === 0 &&
        pageErrors.length === 0 &&
        networkErrors.length === 0 &&
        nullLeaks.length === 0 &&
        copyLeaks.length === 0 &&
        overflowIssues.length === 0,
      masterLoadedClaudeMd: startEv.loadedClaudeMd,
      masterHasSayRule: startEv.hasSayRule,
      masterSettingSources: startEv.settingSources,
      stopHookFired: turnEv.stopHookFired,
      extractedSay: assistantMsg.meta.say,
      consoleErrors,
      pageErrors,
      networkErrors,
      nullLeaks,
      copyLeaks,
      overflowIssues,
    };
    if (!summary.ok) {
      throw new Error(`NAT-QA1 E2E audit failed:\n${JSON.stringify(summary, null, 2)}`);
    }
    return summary;
  } finally {
    await browser?.close().catch(() => {});
    if (server.exitCode === null) {
      await new Promise((r) => {
        server.once('exit', () => r());
        server.kill('SIGTERM');
        setTimeout(() => {
          try {
            server.kill('SIGKILL');
          } catch {}
          r();
        }, 4000);
      });
    }
    if (process.platform !== 'win32') {
      spawnSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' });
    }
    if (!opts.keepTmp) fs.rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const sIdx = args.indexOf('--screenshots');
  const screenshotsDir = sIdx >= 0 ? args[sIdx + 1] : '';
  runNativeE2E({ screenshotsDir })
    .then((res) => {
      console.log(JSON.stringify(res, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
