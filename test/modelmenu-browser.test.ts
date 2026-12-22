import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// The model chip's menu (item 76, web/modelmenu.js): the chip shows the model the agent was switched to (kept in its
// state, so a server restart shows it too); the menu offers the models, the effort, what happens to the chat and phone
// mode, and a pick asks the server to switch (POST /api/master/model), which queues it. Light and dark, desktop and
// compact and full top bar; screenshots to KRIYA_SHOTS when set. Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-modelmenu-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SHOTS = process.env.KRIYA_SHOTS ?? '';
// The models come from Claude Code (server/claudemodels.ts): a fake one, whose list a test can change.
const LIST = path.join(HOME, 'models.json');
const REAL = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'claude-models-2.1.354.json'), 'utf8'));
const CLAUDE = path.join(HOME, 'claude.sh');

let server: ChildProcess;
let browser: Browser;

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(LIST, JSON.stringify(REAL));
  fs.writeFileSync(CLAUDE, `#!/bin/sh\nexec "${process.execPath}" "${path.join(import.meta.dirname, 'fixtures', 'fake-claude-models.mjs')}" "${LIST}" "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: 'modelmenu-token', configHash: null, turn: null } }, modelSwitch: { model: 'claude-sonnet-5-5', effort: 'low', envModel: 'claude-opus-5-5', envEffort: 'medium', at: new Date().toISOString() } }));
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_CLAUDE_BIN: CLAUDE, KRIYA_CLAUDE_MODELS_TTL_MS: '1000', UPA_NO_AGENTS: '1', UPA_STUB_MASTER: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-mmtest-${PORT}`, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none', UPA_MASTER_MODEL: undefined, UPA_MASTER_EFFORT: 'medium' },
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
  spawnSync('tmux', ['-L', `upa-mmtest-${PORT}`, 'kill-server']);
});

describe('panel: the model chip menu', { skip, concurrency: false }, () => {
  for (const scheme of ['light', 'dark'] as const) {
    // The chip shows from 1025 px (narrower screens leave it out of the bar; the spoken command works there).
    for (const full of [false, true]) {
      const tag = `${full ? 'full-bar' : 'compact-bar'}-${scheme}`;
      test(`${tag}: the chip shows the switched model; the menu switches`, { timeout: 60_000 }, async () => {
        const ctx = await browser.newContext({ viewport: full ? { width: 1440, height: 860 } : { width: 1280, height: 800 }, colorScheme: scheme });
        if (full) await ctx.addInitScript(() => localStorage.setItem('upa.compactBar', '0'));
        const page: Page = await ctx.newPage();
        const errors: string[] = [];
        page.on('pageerror', (e) => errors.push(e.message));
        const posted: unknown[] = [];
        page.on('request', (r) => r.url().endsWith('/api/master/model') && posted.push(r.postDataJSON()));
        await page.goto(BASE);
        const chip = page.locator('.chip.model-switch');
        await chip.waitFor();
        assert.equal((await chip.innerText()).replace(/\s+/g, ' ').trim().replace(/^model /, ''), 'Sonnet 5.5', 'the chip: the switch kept in the agent state');
        await chip.click();
        const menu = page.locator('.model-menu');
        await menu.waitFor();
        assert.match(await menu.innerText(), /now Sonnet 5\.5 \(low\)/i);
        // The first open asks Claude Code (only the aliases are known until it answers).
        await menu.locator('.mm-model[data-model="opus"]', { hasText: 'Opus 5.6' }).waitFor();
        assert.deepEqual(await menu.locator('.mm-models > .mm-model').evaluateAll((els) => els.map((e) => e.getAttribute('data-model'))), ['opus', 'fable', 'sonnet', 'haiku', 'claude-sonnet-5-5'], 'the newest, and the one in use');
        assert.equal(await menu.locator('.mm-model.current').getAttribute('data-model'), 'claude-sonnet-5-5');
        // The other earlier ones stay selectable, folded.
        assert.equal(await menu.locator('.mm-older .mm-model[data-model="claude-opus-5-5"]').isVisible(), false);
        await menu.locator('.mm-older summary').click();
        assert.ok(await menu.locator('.mm-older .mm-model[data-model="claude-opus-5-5"]').isVisible());
        assert.match(await menu.locator('.mm-phone').innerText(), /Sonnet 5\.6, low effort/);
        // Item 83: Fable next to Opus, each with its price per million tokens.
        assert.match(await menu.locator('.mm-model[data-model="fable"]').innerText(), /Fable 5\.2[\s\S]*\$8 \/ \$40 per MTok/);
        assert.match(await menu.locator('.mm-model[data-model="opus"]').innerText(), /Opus 5\.6[\s\S]*\$4 \/ \$20 per MTok/);
        assert.equal(await menu.locator('.mm-seg-b[aria-pressed="true"]').innerText(), 'low');
        // Text in the theme's text colour, on the raised surface.
        const colours = await menu.evaluate((el) => {
          const v = (n: string) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
          const probe = document.createElement('span');
          probe.style.color = v('--ts-text');
          document.body.append(probe);
          const want = getComputedStyle(probe).color;
          probe.remove();
          return { menu: getComputedStyle(el).color, want };
        });
        assert.equal(colours.menu, colours.want);
        if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `76-model-menu-${tag}.png`) });
        // Opus, medium, keep the chat.
        await menu.locator('.mm-seg-b[data-effort="medium"]').click();
        await menu.locator('.mm-opt[data-value="keep"]').click();
        assert.equal(await menu.locator('.mm-opt[data-value="keep"]').getAttribute('aria-checked'), 'true');
        await menu.locator('.mm-model[data-model="opus"]').click();
        await page.locator('#toast, .toast', { hasText: 'Switching to Opus 5.6 (medium)' }).first().waitFor();
        assert.deepEqual(posted, [{ model: 'opus', effort: 'medium', mode: 'keep' }]);
        // Fable, picked the same way (switch_model with fable): queued as Fable 5.2.
        await page.locator('.chip.model-switch').click();
        await page.locator('.model-menu .mm-seg-b[data-effort="medium"]').click();
        if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `83-model-menu-fable-${tag}.png`) });
        await page.locator('.model-menu .mm-model[data-model="fable"]').click();
        await page.locator('#toast, .toast', { hasText: 'Switching to Fable 5.2 (medium)' }).first().waitFor();
        assert.deepEqual(posted[1], { model: 'fable', effort: 'medium', mode: 'compact' });
        await page.locator('.chip.model-switch').click();
        await page.locator('.model-menu .mm-note', { hasText: 'Switching to Fable 5.2 (medium)' }).waitFor();
        await page.keyboard.press('Escape');
        await page.locator('.chip.model-switch').click();
        await menu.locator('.mm-seg-b[data-effort="medium"]').click();
        await menu.locator('.mm-model[data-model="opus"]').click();
        await page.locator('#toast, .toast', { hasText: 'Switching to Opus 5.6 (medium)' }).first().waitFor();
        // Agents are off in this test, so it stays queued: the chip says it is pending, the menu says to what.
        await page.locator('.chip.model-switch.pending').waitFor();
        await page.locator('.chip.model-switch').click();
        await page.locator('.model-menu .mm-note', { hasText: 'Switching to Opus 5.6 (medium)' }).waitFor();
        if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `76-model-menu-pending-${tag}.png`) });
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('.model-menu').count(), 0);
        assert.deepEqual(errors, []);
        await ctx.close();
      });
    }
  }

  test('a model released while Kriya runs shows when the menu opens: no update, no restart, no reload', { timeout: 30_000 }, async () => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 860 } });
    const page = await ctx.newPage();
    await page.goto(BASE);
    const chip = page.locator('.chip.model-switch');
    await chip.click();
    const menu = page.locator('.model-menu');
    await menu.locator('.mm-model', { hasText: 'Opus 5.6' }).first().waitFor();
    await page.keyboard.press('Escape');
    // In no code of Kriya: Opus 9.9, and a family it never heard of.
    fs.writeFileSync(LIST, JSON.stringify([{ value: 'opus', resolvedModel: 'claude-opus-9-9', displayName: 'Opus 9.9', description: 'Brand new' }, { value: 'claude-nova-1', resolvedModel: 'claude-nova-1', displayName: 'Nova 1', description: 'Another' }, ...REAL.slice(2)]));
    await page.waitForTimeout(1_100); // the last answer is kept a second here (a minute outside tests)
    await chip.click();
    await menu.locator('.mm-model[data-model="opus"]', { hasText: 'Opus 9.9' }).waitFor();
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'released-while-running.png') });
    await menu.locator('.mm-model[data-model="claude-nova-1"]').click();
    await page.locator('#toast, .toast', { hasText: 'Switching to Nova 1' }).first().waitFor();
    await page.locator('.chip.model-switch.pending').waitFor();
    await ctx.close();
  });

  test('no model chosen: the chip and the menu show the Opus that the default (`opus`) means now', { timeout: 60_000 }, async () => {
    const home = tmpDir('upa-modelmenu-default-');
    const port = await freePort(2);
    fs.writeFileSync(LIST, JSON.stringify(REAL));
    fs.mkdirSync(path.join(home, 'state'), { recursive: true });
    fs.writeFileSync(path.join(home, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: 'modelmenu-default', configHash: null, turn: null } } }));
    const s = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
      env: { ...process.env, UPA_HOME: home, ...agentPorts(port), UPA_CLAUDE_BIN: CLAUDE, UPA_NO_AGENTS: '1', UPA_STUB_MASTER: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-mmtest-${port}`, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none', UPA_MASTER_MODEL: undefined, UPA_MASTER_EFFORT: 'medium' },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    try {
      await new Promise<void>((resolve, reject) => (s.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve()), s.on('exit', (c) => reject(new Error(`server exited ${c}`)))));
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 860 } });
      const page = await ctx.newPage();
      await page.goto(`http://127.0.0.1:${port}`);
      // Opened before Claude Code was asked: the menu asks, and marks the model the alias means.
      await page.locator('.chip.model-switch', { hasText: 'Opus' }).click();
      const cur = page.locator('.model-menu .mm-model.current', { hasText: 'Opus 5.6' });
      await cur.waitFor();
      await page.keyboard.press('Escape');
      await page.reload();
      await page.locator('.chip.model-switch', { hasText: 'Opus 5.6' }).click();
      await cur.waitFor();
      assert.equal(await cur.count(), 1);
      assert.equal(await cur.getAttribute('data-model'), 'opus');
      assert.match(await cur.innerText(), /Opus 5\.6[\s\S]*now · effort medium · \$4 \/ \$20 per MTok/);
      // Picking it again changes nothing (no restart, no compaction).
      await cur.click();
      await page.locator('#toast, .toast', { hasText: 'Already on Opus 5.6 (medium)' }).first().waitFor();
      await ctx.close();
    } finally {
      s.kill();
      spawnSync('tmux', ['-L', `upa-mmtest-${port}`, 'kill-server']);
    }
  });

  test('an unknown model is refused by the server', { timeout: 20_000 }, async () => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto(BASE);
    const r = await page.evaluate(async () => {
      const { panelFetch } = await import('/ui/panelauth.js' as string);
      const res = await panelFetch('/api/master/model', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'gpt-5' }) });
      return { status: res.status, body: await res.json() };
    });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /isn't a model/);
    await ctx.close();
  });
});
