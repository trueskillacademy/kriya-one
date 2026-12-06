import assert from 'node:assert/strict';
import { type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import type { Browser } from 'playwright-core';
import { freePort, killTracked, spawnTracked, tmpDir } from './harness.ts';

// JAIL2 (0.4.14), end to end: a real code-server started by tools/vscode/start.sh with the env the server gives it
// with the jail on (server/vscode.ts terminalJailEnv), a real kriya-jail under the real kernel, a terminal opened in
// VS Code in Chromium. What runs in that terminal is jailed: a key in ~/.ssh is refused, the home isn't writable,
// code-server's own key isn't in its environment, no_new_privs is on; the work folder is writable.
// Needs Chromium (CHROMIUM_PATH), a code-server release (KRIYA_TEST_CODE_SERVER, as test/vscode-browser.test.ts) and a
// kriya-jail built from jail/ (KRIYA_TEST_JAIL_BIN, with a link bin/bash → ../kriya-jail next to it); a kernel with
// Landlock. Skips without them. Screenshot to $SCREENSHOT_DIR when set.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const CS = process.env.KRIYA_TEST_CODE_SERVER ?? '';
const JAIL = process.env.KRIYA_TEST_JAIL_BIN ?? '';
const JAIL_SHELL = JAIL && path.join(path.dirname(JAIL), 'bin', 'bash');
const skip = !CHROME ? 'needs Chromium (CHROMIUM_PATH)' : !CS || !fs.existsSync(path.join(CS, 'out', 'node', 'entry.js')) ? 'needs a code-server release (KRIYA_TEST_CODE_SERVER)' : !JAIL_SHELL || !fs.existsSync(JAIL_SHELL) ? 'needs kriya-jail (KRIYA_TEST_JAIL_BIN, and bin/bash beside it)' : false;

const ROOT = tmpDir('kriya-jail2-vscode-');
const HOME = path.join(ROOT, 'home');
const UPA = path.join(ROOT, 'agent');
const WORK = path.join(UPA, 'workspaces', 'proj');
let cs: ChildProcess | undefined;
let browser: Browser | undefined;
after(async () => {
  await browser?.close();
  await killTracked(cs);
});

test('a terminal in VS Code runs in the command jail', { skip, timeout: 240_000 }, async () => {
  for (const d of [path.join(HOME, '.ssh'), WORK, path.join(UPA, 'state', 'logs')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(HOME, '.ssh', 'id_test'), 'SECRET-SSH-KEY\n');
  Object.assign(process.env, { UPA_HOME: UPA, KRIYA_MODE: 'one', KRIYA_JAIL_SHELL: JAIL_SHELL, KRIYA_JAIL_BIN: JAIL });
  const { terminalJailEnv } = await import('../server/vscode.ts');
  const jailEnv = terminalJailEnv({ wanted: true, on: true, abi: 7, network: true, reason: '' });
  assert.equal(jailEnv.SHELL, JAIL_SHELL);
  const port = await freePort();
  const data = path.join(ROOT, 'vscode-data');
  cs = spawnTracked('bash', [path.join(REPO, 'tools', 'vscode', 'start.sh')], {
    env: { PATH: process.env.PATH!, HOME, LANG: 'C.UTF-8', PORT: String(port), KRIYA_CODE_SERVER_DIR: CS, KRIYA_VSCODE_DATA: data, KRIYA_VSCODE_KEY: 'SECRET-VSCODE-KEY', KRIYA_JAIL_POLICY: path.join(REPO, 'docker', 'jail', 'policy.json'), ...jailEnv },
    stdio: 'ignore',
  });
  let up = false;
  for (let i = 0; i < 120 && !up; i++) {
    up = await fetch(`http://127.0.0.1:${port}/healthz`).then((r) => r.ok, () => false);
    if (!up) await new Promise((r) => setTimeout(r, 500));
  }
  assert.ok(up, 'code-server answers');
  const settings = JSON.parse(fs.readFileSync(path.join(data, 'User', 'settings.json'), 'utf8'));
  assert.equal(settings['terminal.integrated.profiles.linux'].bash.path, JAIL_SHELL, 'start.sh made the jailed shell the terminal');

  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(`http://127.0.0.1:${port}/?folder=${encodeURIComponent(WORK)}`);
  await page.waitForSelector('.monaco-workbench', { timeout: 60_000 });
  await page.waitForTimeout(3000);
  await page.keyboard.press('Control+Shift+Backquote');
  await page.waitForSelector('.xterm-helper-textarea', { timeout: 30_000 });
  await page.waitForTimeout(3000);
  await page.locator('.xterm-helper-textarea').first().focus();
  const out = path.join(WORK, 'out.txt');
  // The probe as a file in the work folder, sourced by the terminal's own shell (one short line to type).
  fs.writeFileSync(path.join(WORK, 'probe.sh'), `{ cat ~/.ssh/id_test 2>&1; echo "key=[$KRIYA_VSCODE_KEY]"; touch ~/escape 2>&1; grep NoNewPrivs /proc/self/status; echo work > ${WORK}/w.txt && echo wrote-work; echo done; } > ${out}\n`);
  for (let i = 0; i < 3 && !fs.existsSync(out); i++) {
    await page.keyboard.type('. ./probe.sh', { delay: 20 });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(3000);
  }
  let text = '';
  for (let i = 0; i < 40 && !text.includes('done'); i++) {
    await page.waitForTimeout(500);
    text = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : '';
  }
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, 'jail2-vscode-terminal.png') });
  console.log(text);
  assert.match(text, /done/, 'the terminal ran the line');
  assert.doesNotMatch(text, /SECRET-SSH-KEY/, '~/.ssh is hidden');
  assert.match(text, /Permission denied/);
  assert.match(text, /key=\[\]/, "code-server's key is not in the terminal's environment");
  assert.ok(!fs.existsSync(path.join(HOME, 'escape')), 'the home is not writable');
  assert.match(text, /NoNewPrivs:\s+1/);
  assert.match(text, /wrote-work/, 'the work folder is');
});
