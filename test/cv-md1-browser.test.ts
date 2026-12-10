import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser } from 'playwright-core';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// CV-MD1: canvas_show({ file: "*.md" }) renders Markdown HTML through the same pipeline as canvas_show({ markdown })
// instead of serving text/markdown (which Chromium downloads, leaving the canvas iframe blank).

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-cvmd1-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'cvmd1-test-token';

let server: ChildProcess;
let browser: Browser | undefined;

const agent = async (verb: string, args: unknown) => {
  const r = await fetch(`${BASE}/api/agent/${verb}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify(args),
  });
  return { status: r.status, body: (await r.json()) as any };
};

before(async () => {
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-cvmd1-${PORT}`, UPA_TOOLS: 'none' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  if (!skip) {
    const { chromium } = await import('playwright-core');
    browser = await chromium.launch({ executablePath: CHROME });
  }
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.kill();
  spawnSync('tmux', ['-L', `upa-cvmd1-${PORT}`, 'kill-server']);
});

test('CV-MD1 unit: canvas_show({ file: *.md / *.MARKDOWN }) renders Markdown HTML and preserves file checks', async () => {
  const srcDir = path.join(HOME, 'docs');
  fs.mkdirSync(srcDir, { recursive: true });
  const mdFile = path.join(srcDir, 'notes.md');
  fs.writeFileSync(mdFile, '# Release Notes\n\n- Item **alpha**\n- [Jump](#details)\n\n## Details\n\n`npm test` passed.\n', { mode: 0o600 });
  const r = await agent('canvas_show', { title: 'Notes', file: mdFile });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.url, /\/index\.html$/);
  const vDir = path.join(HOME, 'canvas', r.body.item_id, 'v1');
  assert.ok(fs.existsSync(path.join(vDir, 'notes.md')), 'original .md kept in version folder');
  const html = fs.readFileSync(path.join(vDir, 'index.html'), 'utf8');
  assert.match(html, /<h1>Release Notes<\/h1>/);
  assert.match(html, /<strong>alpha<\/strong>/);
  assert.match(html, /<a href="#details">Jump<\/a>/);
  assert.match(html, /prefers-color-scheme:dark/);

  // Case-insensitive .MARKDOWN extension
  const upperFile = path.join(srcDir, 'README.MARKDOWN');
  fs.writeFileSync(upperFile, '# Upper Markdown\n\nBody text here.\n');
  const r2 = await agent('canvas_show', { title: 'Upper', file: upperFile });
  assert.equal(r2.status, 200, JSON.stringify(r2.body));
  assert.match(r2.body.url, /\/index\.html$/);
  const html2 = fs.readFileSync(path.join(HOME, 'canvas', r2.body.item_id, 'v1', 'index.html'), 'utf8');
  assert.match(html2, /<h1>Upper Markdown<\/h1>/);

  // Plain text files keep their own entry (browsers render text/plain inline)
  const txtFile = path.join(srcDir, 'plain.txt');
  fs.writeFileSync(txtFile, 'hello plain text\n');
  const r3 = await agent('canvas_show', { title: 'Plain', file: txtFile });
  assert.equal(r3.status, 200);
  assert.match(r3.body.url, /\/plain\.txt$/);

  // Missing file still refused
  const missing = await agent('canvas_show', { title: 'Missing', file: path.join(srcDir, 'nope.md') });
  assert.equal(missing.status, 400);
  assert.match(missing.body.error, /no such file/);
});

describe('CV-MD1 browser: canvas_show({ file: *.md }) renders non-blank in light and dark modes', { skip }, () => {
  test('renders Markdown headings, lists, and code in the canvas iframe in both light and dark themes', { timeout: 60_000 }, async () => {
    const mdFile = path.join(HOME, 'field-report.md');
    fs.writeFileSync(mdFile, '# Field Report\n\nThis **Markdown file** renders directly on the canvas.\n\n- Light & dark styling\n- `code_snippet()`\n');
    const r = await agent('canvas_show', { title: 'Field Report', file: mdFile });
    assert.equal(r.status, 200);

    for (const scheme of ['light', 'dark'] as const) {
      const ctx = await browser!.newContext({ viewport: { width: 1280, height: 760 }, colorScheme: scheme });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(BASE);
      await page.locator('.item-bar').waitFor();
      await page.locator('#item-tabs button', { hasText: 'Field Report' }).click();
      await page.waitForFunction(() => document.querySelectorAll('iframe.frame').length === 1 && !document.querySelector('iframe.frame.loading'));
      const frame = page.frameLocator('iframe.frame');
      await frame.locator('h1', { hasText: 'Field Report' }).waitFor();
      const text = await frame.locator('main').innerText();
      assert.match(text, /Field Report/);
      assert.match(text, /Markdown file/);
      assert.match(text, /code_snippet\(\)/);
      const colors = await frame.locator('body').evaluate((el) => {
        const st = getComputedStyle(el);
        return { bg: st.backgroundColor, fg: st.color };
      });
      if (scheme === 'light') {
        assert.equal(colors.bg, 'rgb(255, 255, 255)', `light mode bg: ${colors.bg}`);
      } else {
        assert.equal(colors.bg, 'rgb(22, 22, 26)', `dark mode bg: ${colors.bg}`);
      }
      assert.deepEqual(errors, []);
      await ctx.close();
    }
  });
});
