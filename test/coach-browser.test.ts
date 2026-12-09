import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { launchChromium, needsChromium } from './fixtures.ts';
import { freePort, tmpDir } from './harness.ts';

// MC1 in a real Chromium: Settings → Meeting Coach. Pair a Mac shows a 6-digit code and the address; a Mac that pairs
// with it shows up in Paired Macs by itself (the card polls) and the code box goes; Revoke asks first and removes it;
// Context packs: a new pack (name, techniques one per line), a Markdown document added, shown with its techniques.
// Light and dark (SCREENSHOT_DIR: the screenshots).

const skip = needsChromium;
const SHOTS = process.env.SCREENSHOT_DIR ?? '';
const shot = async (p: Page, name: string, sel: string) => {
  if (SHOTS) await p.locator(sel).first().screenshot({ path: path.join(SHOTS, name) });
};

describe('Settings → Meeting Coach', { skip }, () => {
  const ROOT = tmpDir('kriya-coach-ui-');
  const HOME = path.join(ROOT, 'agent');
  const PASSWORD = 'coach ui password';
  let PORT = 0;
  let BASE = '';
  let SOCKET = '';
  let server: ChildProcess | null = null;
  let out = '';
  let cookie = '';
  let browser: Browser;

  const navigate = (p: string): Promise<string> =>
    new Promise((resolve, reject) =>
      http.get(BASE + p, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(cookie ? { cookie } : {}) } }, (r) => {
        let s = '';
        r.setEncoding('utf8');
        r.on('data', (c) => (s += c));
        r.on('end', () => resolve(s));
      }).on('error', reject));
  async function post(p: string, body: unknown) {
    const token = (await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
    const r = await fetch(BASE + p, { method: 'POST', headers: { ...(cookie ? { cookie } : {}), 'x-upa-panel': token, 'content-type': 'application/json' }, body: JSON.stringify(body), redirect: 'manual' });
    const set = r.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0]!;
    assert.ok(r.status < 300, `${p}: ${r.status} ${await r.text()}`);
  }

  before(async () => {
    PORT = await freePort(2);
    BASE = `http://127.0.0.1:${PORT}`;
    SOCKET = `upa-test-coachui-${PORT}`;
    const FAKE = path.join(ROOT, 'fake-claude.mjs');
    const CLAUDE_DIR = path.join(ROOT, 'claude');
    fs.writeFileSync(FAKE, `#!/usr/bin/env node\nif (process.argv[2] === '--version') { console.log('2.1.302 (Claude Code)'); process.exit(0); }\nsetInterval(() => {}, 1000);\n`, { mode: 0o755 });
    fs.mkdirSync(CLAUDE_DIR, { recursive: true });
    const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_CLAUDE_BIN: FAKE, CLAUDE_CONFIG_DIR: CLAUDE_DIR, UPA_TMUX_SOCKET: SOCKET };
    for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN']) delete env[k];
    server = spawn('node', [path.join(import.meta.dirname, '..', 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    server.stderr!.on('data', (d) => (out += d));
    await new Promise<void>((resolve, reject) => {
      server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
      server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
    });
    const code = out.match(/setup code: ([\w-]+)/)?.[1];
    await post('/api/one/setup/password', { code, password: PASSWORD });
    await post('/api/one/brand', { name: 'Mangala', org: 'Practice' });
    await post('/api/one/setup/finish', {});
    browser = await launchChromium();
  });
  after(async () => {
    await browser?.close().catch(() => {});
    if (server) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
    spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
    fs.rmSync(ROOT, { recursive: true, force: true });
  });

  test('pair a Mac, see it listed, revoke it; make a context pack with a document (light and dark)', { timeout: 120_000 }, async () => {
    const errors: string[] = [];
    for (const scheme of ['light', 'dark'] as const) {
      const ctx = await browser.newContext({ viewport: { width: 1100, height: 1100 }, colorScheme: scheme });
      const p = await ctx.newPage();
      p.on('pageerror', (e) => errors.push(e.message));
      await p.goto(`${BASE}/login`);
      await p.fill('input[type=password]', PASSWORD);
      await p.press('input[type=password]', 'Enter');
      await p.waitForURL((u) => !u.pathname.startsWith('/login'));
      await p.goto(`${BASE}/setup#settings/coach`);
      await p.waitForSelector('#coach [data-act=pair]');
      await p.click('#coach [data-act=pair]');
      await p.waitForSelector('#coach .coach-code');
      const code = (await p.textContent('#coach .coach-code'))!.replace(/\D/g, '');
      assert.match(code, /^\d{6}$/);
      assert.equal(await p.textContent('#coach [data-coach-address]'), BASE);
      await shot(p, `MC1-coach-code-${scheme}.png`, '#coach');
      // The Mac pairs: the card shows it by itself.
      const r = await fetch(`${BASE}/api/coach/pair`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.1.0.${scheme === 'light' ? 1 : 2}` }, body: JSON.stringify({ code, device: `Mangala's MacBook (${scheme})` }) });
      assert.equal(r.status, 200);
      await p.waitForSelector(`#coach [data-coach-device] >> text=Mangala's MacBook (${scheme})`, { timeout: 10_000 });
      await p.waitForSelector('#coach .coach-code', { state: 'detached' });
      assert.match((await p.textContent('#coach .msg'))!, /is paired/);
      // A context pack.
      await p.waitForSelector('#coach-packs [data-act=new-pack]');
      await p.click('#coach-packs [data-act=new-pack]');
      await p.fill('#coach-packs [name=pack-name]', `Practice techniques ${scheme}`);
      await p.fill('#coach-packs [name=pack-techniques]', 'Socratic questioning\nReflective listening\nScaling questions\nException questions\nMotivational interviewing OARS');
      await p.click('#coach-packs .coach-packform button.primary');
      const row = p.locator(`#coach-packs [data-pack]`, { hasText: `Practice techniques ${scheme}` });
      await row.waitFor();
      const [chooser] = await Promise.all([p.waitForEvent('filechooser'), row.locator('[data-act=add-doc]').click()]);
      await chooser.setFiles({ name: 'techniques.md', mimeType: 'text/markdown', buffer: Buffer.from('# Techniques\n\nSocratic questioning: guided questions that help the client examine their own beliefs.\n') });
      await row.locator('.coach-docs >> text=techniques.md').waitFor();
      assert.equal(await row.locator('.coach-tags .pill').count(), 5);
      // 0.4.17-dev.3: the pack's id, small, with a Copy button (the Mac's "Context pack" box takes it).
      const packId = (await row.getAttribute('data-pack'))!;
      assert.match(packId, /^p[a-f0-9]{8}$/);
      assert.equal((await row.locator('[data-pack-id]').textContent())?.trim(), packId);
      assert.equal(await row.locator('[data-act=copy-pack-id]').count(), 1);
      // The whole page again, without the toasts.
      await p.reload();
      await p.waitForSelector('#coach [data-coach-device]');
      await p.waitForSelector('#coach-packs .coach-docs');
      if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `MC1-coach-settings-${scheme}.png`), fullPage: true });
      await shot(p, `MC1-coach-packs-${scheme}.png`, '#coach-packs');
      // Revoke: asks first, then the Mac is gone.
      await p.locator('#coach [data-coach-device] [data-act=revoke]').first().click();
      await p.locator('dialog button:has-text("Revoke"), .kit-dialog button:has-text("Revoke")').last().click();
      await p.waitForSelector('#coach [data-coach-device]', { state: 'detached', timeout: 10_000 });
      await ctx.close();
    }
    assert.deepEqual(errors, []);
  });
});
