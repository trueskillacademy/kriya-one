import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser } from 'playwright-core';
import { launchChromium, needsChromium } from './fixtures.ts';
import { freePort, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

// "Hide from screen sharing" in the Meeting Coach window, in a real Chromium with a stand-in for the desktop app's
// window.kriyaDesktop: the switch and its words per system, during a meeting setup and in one, and "Check it" (a local
// preview that ends when closed). SCREENSHOT_DIR: pictures, light and dark.

const SHOTS = process.env.SCREENSHOT_DIR ?? '';

/** The start screen takes no click on a button that has only just appeared (web/shared/kriya-start.js). */
async function pressStart(p: any) {
  await p.waitForSelector('[data-act=start]');
  await p.waitForTimeout(450);
  await p.click('[data-act=start]');
}

describe('the coach window’s “Hide from screen sharing”', { skip: needsChromium }, () => {
  const ROOT = tmpDir('kriya-coachhide-');
  const PASSWORD = 'coach hide password';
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
    const PORT = await freePort(2);
    BASE = `http://127.0.0.1:${PORT}`;
    SOCKET = `upa-test-coachhide-${PORT}`;
    const FAKE = path.join(ROOT, 'fake-claude.mjs');
    const CLAUDE_DIR = path.join(ROOT, 'claude');
    fs.writeFileSync(FAKE, `#!/usr/bin/env node\nif (process.argv[2] === '--version') { console.log('2.1.302 (Claude Code)'); process.exit(0); }\nsetInterval(() => {}, 1000);\n`, { mode: 0o755 });
    fs.mkdirSync(CLAUDE_DIR, { recursive: true });
    const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: path.join(ROOT, 'agent'), ...ownHome(path.join(ROOT, 'agent')), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_CLAUDE_BIN: FAKE, CLAUDE_CONFIG_DIR: CLAUDE_DIR, UPA_TMUX_SOCKET: SOCKET };
    for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN']) delete env[k];
    server = spawn('node', [path.join(import.meta.dirname, '..', 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'], detached: true }); // its own process group: all of it ends in after()
    server.stderr!.on('data', (d) => (out += d));
    await new Promise<void>((resolve, reject) => {
      server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
      server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
    });
    await post('/api/one/setup/password', { code: out.match(/setup code: ([\w-]+)/)?.[1], password: PASSWORD });
    await post('/api/one/brand', { name: 'Mangala', org: 'Practice' });
    await post('/api/one/setup/finish', {});
    browser = await launchChromium({ mic: true });
  });
  after(async () => {
    await browser?.close().catch(() => {});
    // A server that already ended sends no 'exit' again: waiting for one would never return.
    if (server && server.exitCode === null && server.signalCode === null) await new Promise<void>((r) => (server!.once('exit', () => r()), process.kill(-server!.pid!)));
    try {
      if (server?.pid) process.kill(-server.pid, 'SIGKILL'); // whatever it started and left behind
    } catch {}
    spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
    fs.rmSync(ROOT, { recursive: true, force: true });
  });

  /** A coach page in the desktop app on `platform` (null: a plain browser; 'old': a shell without the call). */
  async function open(platform: string | null, o: { scheme?: 'light' | 'dark'; refuse?: boolean; noStart?: boolean; size?: { width: number; height: number } } = {}) {
    const ctx = await browser.newContext({ viewport: o.size ?? { width: 420, height: 860 }, colorScheme: o.scheme ?? 'light', permissions: ['microphone'] });
    const p = await ctx.newPage();
    const errors: string[] = [];
    p.on('pageerror', (e) => errors.push(e.message));
    await p.goto(`${BASE}/login`);
    await p.fill('input[type=password]', PASSWORD);
    await p.press('input[type=password]', 'Enter');
    await p.waitForURL((u) => !u.pathname.startsWith('/login'));
    await ctx.addInitScript(({ platform, refuse }) => {
      const w = window as any;
      w.asked = [];
      w.tracks = [];
      w.wanted = null;
      // A drawn picture stands in for the screen: the real capture needs a desktop.
      navigator.mediaDevices.getDisplayMedia = async (c: any) => {
        w.wanted = c;
        if (refuse) throw new DOMException('Permission denied', 'NotAllowedError');
        const canvas = document.createElement('canvas');
        canvas.width = 640;
        canvas.height = 400;
        const g = canvas.getContext('2d')!;
        const draw = () => ((g.fillStyle = '#5b6b8c'), g.fillRect(0, 0, 640, 400), (g.fillStyle = '#fff'), (g.font = '28px sans-serif'), g.fillText('(a picture of your screen)', 130, 205));
        draw();
        setInterval(draw, 100);
        const s = canvas.captureStream(10);
        w.tracks.push(...s.getTracks());
        return s;
      };
      if (!platform) return;
      let on = true;
      const supported = platform !== 'linux';
      w.kriyaDesktop = {
        isElectron: true,
        platform: platform === 'old' ? 'darwin' : platform,
        mode: 'local',
        ...(platform === 'old' ? {} : { coachHide: async (v?: boolean) => (w.asked.push(v ?? null), typeof v === 'boolean' && (on = v), { ok: true, supported, on: supported && on }) }),
      };
    }, { platform, refuse: !!o.refuse });
    // The meeting API's socket, faked: a session starts, or is refused. No AI engine is here.
    await ctx.routeWebSocket(/\/api\/coach\/ws/, (sock) => {
      sock.send(JSON.stringify({ type: 'auth.ok', deviceId: 'mlocal', local: true }));
      sock.onMessage((raw) => {
        const m = JSON.parse(String(raw));
        if (m.type !== 'session.start') return;
        const say = (x: object) => sock.send(JSON.stringify({ sessionId: m.sessionId, ...x }));
        if (o.noStart) return say({ type: 'error', message: 'Kriya could not start the meeting.' });
        say({ type: 'session.ready', workerId: 'w1' });
        say({ type: 'status', state: 'idle' });
      });
    });
    await p.goto(`${BASE}/coach`);
    await p.waitForSelector('[data-coach-setup] [name=pack]');
    return { ctx, p, errors };
  }
  const shot = async (p: any, name: string) => {
    if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${name}.png`), animations: 'disabled' });
  };
  const words = async (p: any) => ((await p.textContent('[data-coach-share]')) ?? '').replace(/\s+/g, ' ');
  const sw = '[data-coach-share] [role=switch]';

  test('Mac: on, honest words, off at once and on again; kept through a meeting', { timeout: 60_000 }, async () => {
    for (const scheme of ['light', 'dark'] as const) {
      const { ctx, p, errors } = await open('darwin', { scheme });
      await p.waitForSelector(sw);
      assert.equal(await p.getAttribute(sw, 'aria-checked'), 'true');
      assert.match(await words(p), /Hide from screen sharing.*newer macOS \(15 and later\) may still show it.*test call/);
      await p.locator('[data-coach-share]').scrollIntoViewIfNeeded();
      await shot(p, `coach-hide-mac-${scheme}`);
      await p.focus(sw);
      await p.keyboard.press('Space');
      await p.waitForFunction(() => (window as any).asked.at(-1) === false);
      assert.match(await words(p), /Off: /);
      await shot(p, `coach-hide-mac-off-${scheme}`);
      await p.click(sw);
      await p.waitForFunction(() => (window as any).asked.at(-1) === true);
      // In a meeting the switch is still there.
      await pressStart(p);
      await p.waitForSelector(`[data-coach-live] ${sw}`);
      assert.equal(await p.locator(sw).count(), 1);
      await p.locator('[data-coach-share]').scrollIntoViewIfNeeded();
      await shot(p, `coach-hide-mac-meeting-${scheme}`);
      assert.deepEqual(errors, []);
      await ctx.close();
    }
  });

  test('a meeting that could not start: the form has the switch again', { timeout: 40_000 }, async () => {
    const { ctx, p, errors } = await open('darwin', { noStart: true });
    await p.waitForSelector(sw);
    await pressStart(p);
    await p.waitForSelector('.coach-err:has-text("could not start")');
    await p.waitForSelector(`[data-coach-setup] ${sw}`);
    assert.equal(await p.locator(sw).count(), 1);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('“Check it”: a video-only preview that stops when closed; what it does not check is said', { timeout: 60_000 }, async () => {
    for (const scheme of ['light', 'dark'] as const) {
      const { ctx, p, errors } = await open('darwin', { scheme });
      await p.click('[data-act=share-check]');
      await p.waitForSelector('dialog[open] video');
      assert.deepEqual(await p.evaluate(() => (window as any).wanted), { video: true, audio: false });
      await p.waitForFunction(() => document.querySelector('dialog video') && (document.querySelector('dialog video') as HTMLVideoElement).videoWidth > 0);
      const said = ((await p.textContent('dialog')) ?? '').replace(/\s+/g, ' ');
      assert.match(said, /If you can see this Meeting Coach window in the picture, it is not hidden/);
      assert.match(said, /not Zoom, Meet or Teams/);
      assert.match(said, /not saved or sent/);
      await shot(p, `coach-hide-check-${scheme}`);
      if (scheme === 'light') await p.click('dialog[open] button:has-text("Close")');
      else await p.keyboard.press('Escape');
      await p.waitForSelector('dialog', { state: 'detached' });
      assert.deepEqual(await p.evaluate(() => (window as any).tracks.map((t: any) => t.readyState)), ['ended']);
      assert.deepEqual(errors, []);
      await ctx.close();
    }
  });

  test('a refused capture says where to allow it; no preview opens', { timeout: 30_000 }, async () => {
    const { ctx, p, errors } = await open('darwin', { refuse: true });
    await p.click('[data-act=share-check]');
    await p.waitForSelector('[data-coach-share] [role=alert]:not([hidden])');
    assert.match(await words(p), /Screen & System Audio Recording/);
    assert.equal(await p.locator('dialog').count(), 0);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('Windows says what older versions show; a wide strip has the switch too', { timeout: 30_000 }, async () => {
    const { ctx, p } = await open('win32', { size: { width: 1248, height: 380 } });
    await p.waitForSelector(sw);
    assert.match(await words(p), /older Windows.*black box/);
    assert.doesNotMatch(await words(p), /macOS/);
    await ctx.close();
  });

  test('Linux: one line, no switch, no check; a browser or an older desktop app: nothing', { timeout: 60_000 }, async () => {
    const linux = await open('linux');
    await linux.p.waitForSelector('[data-coach-share]:not([hidden])');
    assert.match(await words(linux.p), /isn’t possible on Linux/);
    assert.equal(await linux.p.locator(`${sw}, [data-act=share-check]`).count(), 0);
    await linux.p.locator('[data-coach-share]').scrollIntoViewIfNeeded();
    await shot(linux.p, 'coach-hide-linux-light');
    await linux.ctx.close();
    for (const platform of [null, 'old']) {
      const { ctx, p, errors } = await open(platform);
      assert.equal(await p.locator('[data-coach-share]:not([hidden])').count(), 0, String(platform));
      assert.deepEqual(errors, []);
      await ctx.close();
    }
  });
});
