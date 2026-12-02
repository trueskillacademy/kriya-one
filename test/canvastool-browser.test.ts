import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser } from 'playwright-core';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// A tool item on the canvas has one live version: a new state (canvas_open_tool) updates it in place, and the panel
// shows no version picker or version number for it; a page with two versions still has its picker. Light and dark
// (screenshots to $SCREENSHOT_DIR when set). Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-canvastool-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'canvastool-test-token';
const SHOTS = process.env.SCREENSHOT_DIR ?? '';

let server: ChildProcess;
let browser: Browser;

const agent = async (verb: string, args: unknown) => {
  const r = await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return (await r.json()) as any;
};

// A small tool app that renders its state, readable in light and dark.
const APP = `<!doctype html><html><head><meta charset="utf-8"><style>
:root{color-scheme:light dark;--fg:#17171a;--bg:#f7f7fa;--card:#fff;--mute:#52525b}
@media (prefers-color-scheme:dark){:root{--fg:#ededf0;--bg:#121216;--card:#1c1c22;--mute:#a1a1aa}}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,sans-serif;padding:32px}
.card{background:var(--card);border-radius:12px;padding:20px 24px;max-width:520px}h1{margin:0 0 6px;font-size:22px}p{margin:0;color:var(--mute)}
</style></head><body><div class="card"><h1 id="t">Weekly plan</h1><p id="s"></p></div>
<script src="/_upa/bridge.js"></script><script>UPA.onState((s)=>{document.getElementById('s').textContent='Step '+(s.step??'?')+' of 3 · '+(s.note??'');});</script></body></html>`;

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  const tool = path.join(HOME, 'tools', 'week-planner');
  fs.mkdirSync(path.join(tool, 'app'), { recursive: true });
  fs.writeFileSync(path.join(tool, 'manifest.json'), JSON.stringify({ slug: 'week-planner', name: 'Week planner', description: 'plans a week', app: { static: 'app' } }));
  fs.writeFileSync(path.join(tool, 'app', 'index.html'), APP);
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-ctest-${PORT}`, UPA_TOOLS: 'none' },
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
  spawnSync('tmux', ['-L', `upa-ctest-${PORT}`, 'kill-server']);
});

describe('a tool item in the panel', { skip }, () => {
  test('one live version: no version picker, in light and dark', { timeout: 60_000 }, async () => {
    const page1 = await agent('canvas_show', { title: 'Draft', html: '<p>one</p>' });
    await agent('canvas_show', { title: 'Draft', item_id: page1.item_id, html: '<p>two</p>' });
    const t = await agent('canvas_open_tool', { tool: 'week-planner', state: { step: 1, note: 'outline' } });
    const t2 = await agent('canvas_open_tool', { tool: 'week-planner', item_id: t.item_id, state: { step: 2, note: 'first draft' } });
    assert.equal(t2.version, 1);
    const t3 = await agent('canvas_open_tool', { tool: 'week-planner', item_id: t.item_id, state: { step: 3, note: 'final' } });
    assert.equal(t3.version, 1);
    const listed = (await agent('canvas_list', {})).items.find((i: any) => i.id === t.item_id);
    assert.equal(listed.versions.length, 1);

    for (const scheme of ['light', 'dark'] as const) {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 760 }, colorScheme: scheme });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(BASE);
      await page.locator('.item-bar').waitFor();
      // The page item still has its picker.
      await page.locator('#item-tabs button', { hasText: 'Draft' }).click();
      await page.locator('.item-bar select[name="version"]').waitFor();
      assert.equal(await page.locator('#item-tabs button', { hasText: 'Draft' }).locator('.v').count(), 1);
      // The tool item: none, and no version number in its tab or bar.
      await page.locator('#item-tabs button', { hasText: 'Week planner' }).click();
      await page.locator('.item-bar .kind', { hasText: 'tool' }).waitFor();
      assert.equal(await page.locator('.item-bar select').count(), 0);
      assert.equal(await page.locator('.item-bar').getByText(/^v\d+$/).count(), 0);
      assert.equal(await page.locator('#item-tabs button', { hasText: 'Week planner' }).locator('.v').count(), 0);
      // The previous item's frame covers until the new one has loaded: wait for the swap.
      await page.waitForFunction(() => document.querySelectorAll('iframe.frame').length === 1 && !document.querySelector('iframe.frame.loading'));
      await page.frameLocator('iframe.frame').locator('#s', { hasText: 'Step 3 of 3' }).waitFor();
      await page.waitForTimeout(400);
      // Readable bar text in this scheme: the title in the brand's text colour.
      const c = await page.locator('.item-bar .t').evaluate((el) => {
        const probe = document.createElement('span');
        probe.style.color = 'var(--ts-text)';
        document.body.append(probe);
        const want = getComputedStyle(probe).color;
        probe.remove();
        return { got: getComputedStyle(el).color, want };
      });
      assert.equal(c.got, c.want);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `canvas-tool-item-${scheme}.png`) });
      assert.deepEqual(errors, []);
      await ctx.close();
    }
  });
});
