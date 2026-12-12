// Wave 5 workstream A, the pure parts: NAT-UX6 (web/appinstall.js desktopShell: the Kriya One desktop app is told
// apart from a browser by its preload's window.kriyaDesktop or Electron's user agent) and the Agent console's banner
// naming the assistant's real engine (web/app/engine-name.js). In a real Chromium: test/nat-w5-ui-polish-browser.test.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktopShell } from '../web/appinstall.js';
import { consoleBanner, engineName } from '../web/app/engine-name.js';

const CHROME_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
const ELECTRON_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) KriyaOne/0.5.0 Chrome/142.0.7444.59 Electron/39.2.0 Safari/537.36';
const ELECTRON_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) KriyaOne/0.5.0 Chrome/142.0.7444.59 Electron/39.2.0 Safari/537.36';
const SAFARI_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';

test('NAT-UX6: the desktop app is recognised by its preload (Local and Remote mode) or by Electron\'s user agent', () => {
  const nav = (userAgent: string) => ({ navigator: { userAgent } });
  assert.equal(desktopShell({ ...nav(CHROME_MAC), kriyaDesktop: { isElectron: true, mode: 'local' } }), true, 'Local mode preload');
  assert.equal(desktopShell({ ...nav(CHROME_MAC), kriyaDesktop: { isElectron: true, mode: 'remote' } }), true, 'Remote mode preload');
  assert.equal(desktopShell(nav(ELECTRON_MAC)), true, 'macOS Electron user agent, no preload (another origin)');
  assert.equal(desktopShell(nav(ELECTRON_WIN)), true, 'Windows Electron user agent');
  assert.equal(desktopShell(nav(CHROME_MAC)), false, 'Chrome on a laptop: still a browser');
  assert.equal(desktopShell(nav(SAFARI_IPHONE)), false, 'Safari on a phone: still a browser');
  assert.equal(desktopShell({ ...nav(CHROME_MAC), kriyaDesktop: { isElectron: false } }), false, 'only isElectron: true counts');
  assert.equal(desktopShell({}), false, 'no navigator at all (a worker, a test): not the desktop app');
  const throwing = { get navigator(): never { throw new Error('blocked'); } };
  assert.equal(desktopShell(throwing), false, 'a guarded global never breaks the page');
});

test('the Agent console banner names the assistant\'s engine, "AI" when unknown', () => {
  assert.equal(engineName('claude'), 'Claude Code');
  assert.equal(engineName('agy'), 'Antigravity');
  assert.equal(engineName('codex'), 'Codex');
  assert.equal(engineName('local'), 'Local model');
  assert.equal(engineName('opencode'), 'OpenCode');
  assert.equal(engineName('qwen'), 'Qwen Code');
  assert.equal(engineName(undefined), 'AI');
  assert.equal(engineName(''), 'AI');
  assert.equal(engineName('toString'), 'AI', 'no prototype keys');
  assert.equal(engineName('martian'), 'AI');
  assert.equal(consoleBanner('agy'), "The assistant's Antigravity session (read-only mirror). To type into it: ");
  assert.equal(consoleBanner('claude'), "The assistant's Claude Code session (read-only mirror). To type into it: ");
  assert.equal(consoleBanner('codex'), "The assistant's Codex session (read-only mirror). To type into it: ");
  assert.equal(consoleBanner('local'), "The assistant's Local model session (read-only mirror). To type into it: ");
  assert.equal(consoleBanner(null), "The assistant's AI session (read-only mirror). To type into it: ");
});
