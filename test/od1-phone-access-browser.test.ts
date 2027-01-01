import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

// OD1: Settings → Devices → Open Kriya from other devices: "Turn on phone access" via Kriya Host (no Terminal),
// guided Tailscale MagicDNS + HTTPS Certificates switch with direct link, active state with HTTPS address + QR code,
// Turn off, and no-host fallback with the instance's own name (never repo paths).
// KRIYA_OD1_SHOTS=<dir> writes light + dark screenshots for each key state.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const ROOT = tmpDir('kriya-od1-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-od1-${PORT}`;
const PASSWORD = 'kriya od1 phone password';
const SHOTS = process.env.KRIYA_OD1_SHOTS;

let server: ChildProcess;
let out = '';
let browser: Browser;
let cookie = '';
let panelToken = '';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 15_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  let last: unknown;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v as NonNullable<T>;
    } catch (e) {
      last = e;
    }
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${(last as Error).message}` : ''}\n--- server ---\n${out.slice(-2000)}`);
}
const api = async (p: string, body?: unknown) => {
  const r = await fetch(BASE + p, { method: body === undefined ? 'GET' : 'POST', headers: { cookie, 'x-upa-panel': panelToken, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, set: r.headers.get('set-cookie'), body: (await r.json().catch(() => null)) as any };
};

async function openSettings(scheme: 'light' | 'dark'): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 }, colorScheme: scheme });
  const [name, value] = [cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1)];
  await ctx.addCookies([{ name, value, url: BASE }]);
  const page = await ctx.newPage();
  await page.goto(`${BASE}/setup#settings/devices`);
  await page.waitForSelector('#app[data-view=devices] [data-setting=https] h2');
  return { ctx, page };
}

async function shotCard(page: Page, filename: string) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  const card = page.locator('[data-setting=https]');
  await card.scrollIntoViewIfNeeded();
  await card.screenshot({ path: path.join(SHOTS, filename) });
}

before(async () => {
  if (skip) return;
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_') && !k.startsWith('LP_') && k !== 'KRIYA_DATA'));
  Object.assign(env, {
    KRIYA_MODE: 'one',
    KRIYA_ONE_NAME: 'assistant',
    KRIYA_ONE_URL: `http://localhost:${PORT}`,
    UPA_HOME: HOME, ...ownHome(HOME),
    UPA_PORT: String(PORT),
    UPA_CANVAS_PORT: String(PORT + 1),
    UPA_NO_AGENTS: '1',
    UPA_TOOLS: 'none',
    UPA_TMUX_SOCKET: SOCKET,
    UPA_ASR_URL: 'http://127.0.0.1:1',
    UPA_TTS_URL: 'http://127.0.0.1:1',
    UPA_SHARED_DIR: path.join(ROOT, 'shared'),
    KRIYA_HOST_DIST: path.join(ROOT, 'dist'),
  });
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => {
      out += d;
      if (String(d).includes('upa: http')) resolve();
    });
    server.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([A-Z0-9-]+)/)?.[1] ?? '';
  const html = await new Promise<string>((resolve, reject) =>
    http.get(`${BASE}/setup`, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' } }, (res) => {
      let t = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (t += c));
      res.on('end', () => resolve(t));
    }).on('error', reject));
  panelToken = html.match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await api('/api/one/setup/password', { code, password: PASSWORD });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  cookie = r.set!.split(';')[0]!;
  // Display name "GIN" while instance name is "assistant" (OD1 scenario).
  assert.equal((await api('/api/one/brand', { name: 'GIN', org: '' })).status, 200);
  assert.equal((await api('/api/one/setup/finish', {})).status, 200);
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
});

after(async () => {
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server.once('exit', () => r()), server.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

describe('OD1 · Settings → Open Kriya from other devices', { skip }, () => {
  test('without Kriya Host: shows the real install command with instance name "assistant" (not display name "GIN", never deploy/one/reach.sh)', { timeout: 60_000 }, async () => {
    for (const scheme of ['light', 'dark'] as const) {
      const { ctx, page } = await openSettings(scheme);
      const card = page.locator('[data-setting=https]');
      await card.locator('button[data-act="turn-on-phone-access"]').click();
      const step = card.locator('[data-phone-step="no_host"]');
      await step.waitFor({ state: 'visible' });
      const text = await step.innerText();
      assert.match(text, /curl -fsSL https:\/\/getkriya\.in\/install\.sh \| sh -s -- --name assistant --https tailscale/);
      assert.doesNotMatch(text, /--name gin/i);
      assert.doesNotMatch(text, /deploy\/one\/reach\.sh/);
      assert.equal(await step.locator('a[href="https://login.tailscale.com/admin/dns"]').count(), 1);
      await shotCard(page, `od1-no-host-${scheme}.png`);
      await ctx.close();
    }
  });

  test('with Kriya Host: Turn on phone access → Tailscale DNS switch guide → active HTTPS address + QR code → Turn off', { timeout: 90_000 }, async () => {
    const jc = await api('/api/one/machines/join-code', { label: 'my-mac', base: BASE });
    assert.equal(jc.status, 201);
    const info = { hostname: 'my-mac', os: 'darwin', arch: 'arm64', version: '0.4.17', url: BASE, root: path.join(ROOT, 'host-root') };
    const joined = (await (await fetch(`${BASE}/host/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: jc.body.code, name: 'my-mac', info }) })).json()) as any;
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/host/connect`, { headers: { authorization: `Bearer ${joined.key}` } } as any);
    await new Promise<void>((resolve, reject) => ((ws.onopen = () => resolve()), (ws.onerror = () => reject(new Error('ws refused')))));
    ws.send(JSON.stringify({ t: 'hello', info, caps: { cpus: 8, docker: true, gpus: [], jobs: ['claude'], tmux: true } }));
    let hostMode: 'needs_https_certs' | 'ready' = 'needs_https_certs';
    ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.t !== 'call') return;
      let result: any = { ok: false, state: 'error' };
      if (m.op === 'tsserve') {
        if (m.args.action === 'phone_on') {
          result = hostMode === 'needs_https_certs'
            ? { ok: false, state: 'needs_https_certs', dnsName: 'my-mac.tail1234.ts.net', magicDns: false, certDomains: [], adminUrl: 'https://login.tailscale.com/admin/dns' }
            : { ok: true, state: 'on', dnsName: 'my-mac.tail1234.ts.net', httpsPort: PORT + 10000, canvasHttpsPort: PORT + 10100, url: `https://my-mac.tail1234.ts.net:${PORT + 10000}` };
        } else if (m.args.action === 'phone_off') {
          result = { ok: true, state: 'off' };
        }
      }
      ws.send(JSON.stringify({ t: 'result', id: m.id, ok: true, result }));
    };
    await until('host online', async () => (await api('/api/one/state')).body.https.canTurnOn);

    // 1. Tailscale DNS switch state (light + dark)
    for (const scheme of ['light', 'dark'] as const) {
      const { ctx, page } = await openSettings(scheme);
      const card = page.locator('[data-setting=https]');
      await card.locator('button[data-act="turn-on-phone-access"]').click();
      const guide = card.locator('[data-phone-step="needs_https_certs"]');
      await guide.waitFor({ state: 'visible' });
      const text = await guide.innerText();
      assert.match(text, /MagicDNS/);
      assert.match(text, /Enable HTTPS/);
      assert.ok((await guide.locator('a[href="https://login.tailscale.com/admin/dns"]').count()) >= 1);
      await shotCard(page, `od1-needs-dns-${scheme}.png`);
      await ctx.close();
    }

    // 2. User enables MagicDNS + HTTPS Certificates and clicks Turn on → active state with URL + QR code (light + dark)
    hostMode = 'ready';
    const { ctx: lightCtx, page: lightPage } = await openSettings('light');
    const lightCard = lightPage.locator('[data-setting=https]');
    await lightCard.locator('button[data-act="turn-on-phone-access"]').click();
    const qrBox = lightCard.locator('[data-phone-active] .qr svg');
    await qrBox.waitFor({ state: 'visible' });
    assert.match(await lightCard.locator('[data-phone-active]').innerText(), new RegExp(`https://my-mac\\.tail1234\\.ts\\.net:${PORT + 10000}`));
    await shotCard(lightPage, 'od1-active-qr-light.png');
    await lightCtx.close();

    // Dark theme shot of the active state (already persisted!)
    const { ctx: darkCtx, page: darkPage } = await openSettings('dark');
    const darkCard = darkPage.locator('[data-setting=https]');
    await darkCard.locator('[data-phone-active] .qr svg').waitFor({ state: 'visible' });
    await shotCard(darkPage, 'od1-active-qr-dark.png');

    // 3. Turn off phone access
    await darkCard.locator('button[data-act="turn-off-phone-access"]').click();
    await darkCard.locator('button[data-act="turn-on-phone-access"]').waitFor({ state: 'visible' });
    assert.equal(await darkCard.locator('[data-phone-active]').count(), 0);
    await darkCtx.close();
    ws.close();
  });
});
