import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser } from 'playwright-core';
import { freePort, tmpDir } from '../harness.ts';
import { ownHome } from '../ownhome.ts';

// Red team, 0.4.11 (redteam-0411, finding M6, the residual of F1): a TOP-LEVEL page on another port of the host
// (any localhost or LAN service, another instance's page in a tab of its own) could frame the panel one level deep,
// with a panel token, unless UPA_FRAME_ANCESTORS was set. Kriya One has no launchpad framing it (the Kriya apps load
// it top level), so it now defaults to frame-ancestors 'self'; UPA_FRAME_ANCESTORS still widens it (a launchpad's
// origins), and the multi-agent panel (the launchpad frames it from an origin this server doesn't know) is unchanged.
// Two Kriya One servers from source: one with defaults (framing refused), one with UPA_FRAME_ANCESTORS naming the
// framing origin (framing works). Skips the browser part when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..', '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const [P1, P2, PE] = [await freePort(2), await freePort(2), await freePort(1)];
const EVIL = `http://127.0.0.1:${PE}`;
const nav = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' };

const servers: ChildProcess[] = [];
let browser: Browser | undefined;
let evil: http.Server;

async function start(port: number, extra: Record<string, string>) {
  const home = tmpDir('upa-fa-');
  fs.mkdirSync(path.join(home, 'state'), { recursive: true });
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: home, ...ownHome(home), UPA_PORT: String(port), UPA_CANVAS_PORT: String(port + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_TMUX_SOCKET: `upa-fa-${port}`, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', ...extra };
  for (const k of ['UPA_PASSWORD', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', ...(extra.UPA_FRAME_ANCESTORS ? [] : ['UPA_FRAME_ANCESTORS'])]) delete env[k];
  const s = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  servers.push(s);
  let out = '';
  s.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    s.stdout!.on('data', (d) => ((out += d), out.includes('upa: http') && resolve()));
    s.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
}
const cspOf = async (port: number, p: string) => (await fetch(`http://127.0.0.1:${port}${p}`, { headers: nav, redirect: 'manual' })).headers.get('content-security-policy') ?? '';

before(async () => {
  await start(P1, {});
  await start(P2, { UPA_FRAME_ANCESTORS: `'self' ${EVIL}` });
  evil = http.createServer((req, res) => {
    const port = req.url === '/a' ? P1 : P2;
    res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><iframe id="f" src="http://127.0.0.1:${port}/setup" style="width:900px;height:600px"></iframe>`);
  });
  await new Promise<void>((r) => evil.listen(PE, '127.0.0.1', () => r()));
  if (skip) return;
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
});

after(async () => {
  await browser?.close().catch(() => {});
  for (const s of servers) s.kill();
  evil?.close();
  for (const p of [P1, P2]) spawnSync('tmux', ['-L', `upa-fa-${p}`, 'kill-server']);
});

describe("M6: Kriya One's panel pages carry frame-ancestors 'self' by default", () => {
  test('frameAncestors(): Kriya One without a launchpad: \'self\'; UPA_FRAME_ANCESTORS widens it; multi-agent unchanged', async () => {
    const { frameAncestors } = await import('../../server/panelauth.ts');
    assert.equal(frameAncestors({ KRIYA_MODE: 'one' }), "; frame-ancestors 'self'");
    assert.equal(frameAncestors({ KRIYA_MODE: 'one', UPA_FRAME_ANCESTORS: "'self' https://lp.example:18800" }), "; frame-ancestors 'self' https://lp.example:18800");
    assert.equal(frameAncestors({ KRIYA_MODE: 'one', UPA_FRAME_ANCESTORS: '*' }), "; frame-ancestors 'self'", 'an unusable value falls back to the default');
    assert.equal(frameAncestors({}), '', 'multi-agent: the launchpad frames the panel (web/panelauth.js guards it)');
  });

  test("the panel pages of a default Kriya One say so (its setup page here; /login goes there until set up)", async () => {
    assert.match(await cspOf(P1, '/setup'), /frame-ancestors 'self'(;|$)/);
    assert.match(await cspOf(P2, '/setup'), new RegExp(`frame-ancestors 'self' ${EVIL.replace(/[.]/g, '\\.')}`));
  });

  test('in Chromium: another port of the host cannot frame a default Kriya One; with UPA_FRAME_ANCESTORS (the launchpad) it can', { skip }, async () => {
    const framed = async (which: string) => {
      const page = await browser!.newPage();
      await page.goto(`${EVIL}/${which}`);
      await page.waitForTimeout(1500);
      const f = page.frames().find((x) => x !== page.mainFrame());
      const ok = f ? await f.evaluate(() => document.querySelectorAll('input, button').length > 0).catch(() => false) : false;
      await page.close();
      return ok;
    };
    assert.equal(await framed('a'), false, 'a default Kriya One was framed by another origin');
    assert.equal(await framed('b'), true, 'the configured launchpad origin could not frame it');
  });
});
