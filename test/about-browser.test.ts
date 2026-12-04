import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser } from 'playwright-core';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// Settings → About (item 82, web/settings.js, server/about.ts): the agent's Kriya version and the Claude Code it runs
// (UPA_CLAUDE_BIN, a fake here), next to the version Kriya is tested with. Light and dark, desktop and phone;
// screenshots to KRIYA_SHOTS when set. Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-about-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SHOTS = process.env.KRIYA_SHOTS ?? '';
const FAKE = path.join(HOME, 'fake-claude');
fs.writeFileSync(FAKE, '#!/bin/sh\n[ "$1" = --version ] && echo "2.1.302 (Claude Code)"\n', { mode: 0o755 });

let server: ChildProcess;
let browser: Browser;

before(async () => {
  if (skip) return;
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_STUB_MASTER: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-abouttest-${PORT}`, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none', UPA_CLAUDE_BIN: FAKE, UPA_VERSION: '0.3.0+test' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.kill();
  spawnSync('tmux', ['-L', `upa-abouttest-${PORT}`, 'kill-server']);
});

describe('panel: Settings → About', { skip, concurrency: false }, () => {
  test('GET /api/about: Kriya, the Claude Code it runs, the pinned version and a note when older', async () => {
    const { CLAUDE_CODE_VERSION } = await import('../server/claudecode.ts');
    const a = await (await fetch(`${BASE}/api/about`)).json();
    assert.equal(a.kriya, '0.3.0+test');
    assert.equal(a.claudeCode.version, '2.1.302');
    assert.equal(a.claudeCode.pinned, CLAUDE_CODE_VERSION);
    assert.match(a.claudeCode.note, /^older than /);
  });

  for (const scheme of ['light', 'dark'] as const) {
    for (const phone of [false, true]) {
      const tag = `${phone ? 'phone' : 'desktop'}-${scheme}`;
      test(`${tag}: the About section`, { timeout: 60_000 }, async () => {
        const ctx = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 800 }, colorScheme: scheme });
        const page = await ctx.newPage();
        const errors: string[] = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await page.goto(BASE);
        await page.evaluate(async () => (await import('/ui/settings.js' as any)).openSettings({ tv: () => false, setTv() {}, toast() {} }));
        const about = page.locator('dialog.settings section[data-sec="about"]');
        await about.locator('[data-about="claude-code"]').waitFor();
        assert.match(await about.locator('[data-about="kriya"]').innerText(), /^Kriya\s+Your AI team, run from one desk\.\s+0\.3\.0\+test$/);
        const cc = await about.locator('[data-about="claude-code"]').innerText();
        assert.match(cc, /Claude Code[\s\S]*older than \d+\.\d+\.\d+[\s\S]*2\.1\.302/);
        // Text in the theme's text colours (never --ts-ink).
        const ok = await about.evaluate((el) => {
          const v = (n: string) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
          const probe = document.createElement('span');
          probe.style.color = v('--ts-text');
          document.body.append(probe);
          const want = getComputedStyle(probe).color;
          probe.remove();
          return getComputedStyle(el.querySelector('b')!).color === want;
        });
        assert.ok(ok, 'the titles in --ts-text');
        const sideways = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
        assert.equal(sideways, false, 'no sideways scroll');
        await about.scrollIntoViewIfNeeded();
        if (SHOTS) await about.screenshot({ path: path.join(SHOTS, `82-about-${tag}.png`) });
        assert.deepEqual(errors, []);
        await ctx.close();
      });
    }
  }
});
