import assert from 'node:assert/strict';
import { useClassic } from './welcome.ts';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

// Kriya One's first run, two instances on this machine in ONE browser (0.4.8-rc.4), at http://localhost:<port> as the
// installer opens them: no setup code on this machine; a tab that remembers step "5. Done" still shows the password
// step while there is no password; "Open the chat" opens the chat; each instance keeps its own sign-in cookie
// (kriya_one_auth_<port>: browsers don't tell ports apart, so before rc.4 setting up the second signed the first out);
// and a restart keeps the setup (on a Mac the restart lost it: ROOT-CAUSE in docs/kriya-one/ and server/ownfile.ts).

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-onesetup-');
const PASSWORD = 'two instances here';

type One = { port: number; home: string; socket: string; proc: ChildProcess | null; out: string; base: string };
const ones: One[] = [];
let browser: Browser;
let ctx: BrowserContext;

async function startOne(o: One) {
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: o.home, ...ownHome(o.home), UPA_PORT: String(o.port), UPA_CANVAS_PORT: String(o.port + 1), KRIYA_ONE_PORT: String(o.port), UPA_COOKIE_NAME: 'kriya_one_auth', UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', CLAUDE_CONFIG_DIR: path.join(o.home, '..', `claude-${o.port}`), UPA_TMUX_SOCKET: o.socket, KRIYA_ONE_HEALTH_MS: '0', KRIYA_ONE_CLI: '0' };
  for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'KRIYA_ONE_MODEL_URL', 'KRIYA_ONE_MODEL', 'KRIYA_ONE_CONTAINER', 'KRIYA_ONE_BIND']) delete env[k];
  o.out = '';
  o.proc = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  o.proc.stderr!.on('data', (d) => (o.out += d));
  await new Promise<void>((resolve, reject) => {
    o.proc!.stdout!.on('data', (d) => ((o.out += d), o.out.includes('upa: http') && resolve()));
    o.proc!.on('exit', (c) => reject(new Error(`server exited ${c}: ${o.out}`)));
  });
}
async function stopOne(o: One) {
  if (!o.proc) return;
  const p = o.proc;
  o.proc = null;
  await new Promise<void>((r) => (p.once('exit', () => r()), p.kill()));
}

before(async () => {
  if (skip) return;
  for (let i = 0; i < 2; i++) {
    const port = await freePort(2); // after the first one listens: never the same pair
    const o: One = { port, home: path.join(ROOT, `agent-${port}`), socket: `upa-test-onesetup-${port}`, proc: null, out: '', base: `http://localhost:${port}` };
    ones.push(o);
    await startOne(o);
  }
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
  ctx = await browser.newContext({ viewport: { width: 1100, height: 900 } });
});

after(async () => {
  await browser?.close().catch(() => {});
  for (const o of ones) {
    await stopOne(o);
    spawnSync('tmux', ['-L', o.socket, 'kill-server']);
  }
  fs.rmSync(ROOT, { recursive: true, force: true });
});

/** The whole first run in this browser, from localhost: password (no code) → name → engine (sign-in skipped) → voice off → Open the chat. */
async function setUp(o: One, name: string): Promise<Page> {
  const p = await ctx.newPage();
  await p.goto(`${o.base}/setup`);
  await p.waitForSelector('input[name=password]');
  assert.equal(await p.locator('input[name=code]').count(), 0, 'no setup code on this machine');
  await p.fill('input[name=password]', PASSWORD);
  await p.fill('input[name=password2]', PASSWORD);
  await p.click('button:has-text("Set password")');
  await p.waitForSelector('input[name=name]');
  await p.fill('input[name=name]', name);
  await p.click('button:has-text("Save and continue")');
  await p.waitForSelector('text=Choose your agent engine');
  await p.click('[data-act=engine-skip]');
  await p.waitForSelector('input[name=voice-mode]');
  await p.check('input[name=voice-mode][value=off]');
  await p.click('button:has-text("Save and continue")');
  await p.waitForSelector('h2:has-text("is ready")');
  await p.click('button:has-text("Open the chat")');
  await useClassic(p);
  await p.waitForSelector('#input');
  return p;
}

test('a tab that remembers "5. Done" shows the password step, never a later step, while there is no password', { skip, timeout: 60_000 }, async () => {
  const [a] = ones;
  const p = await ctx.newPage();
  await p.addInitScript(() => sessionStorage.setItem('kriya-one-step', '4'));
  await p.goto(`${a!.base}/setup`);
  await p.waitForSelector('input[name=password]');
  assert.equal((await p.textContent('ol.steps li.on'))?.trim(), '1. Password');
  assert.notEqual(await p.evaluate(() => sessionStorage.getItem('kriya-one-step')), '4', 'the remembered step is forgotten');
  await p.close();
});

test('two instances on localhost in one browser: each set up from this machine, each keeps its own sign-in', { skip, timeout: 120_000 }, async () => {
  const [a, b] = ones;
  const pb = await setUp(b!, 'Second');
  const pa = await setUp(a!, 'First');
  // The second one (set up first) is still signed in after the other set its cookie.
  await pb.goto(`${b!.base}/`);
  await pb.waitForSelector('#input');
  assert.equal(new URL(pb.url()).pathname, '/');
  await pa.goto(`${a!.base}/`);
  await pa.waitForSelector('#input');
  const names = (await ctx.cookies()).map((c) => c.name).sort();
  assert.deepEqual(names, [`kriya_one_auth_${a!.port}`, `kriya_one_auth_${b!.port}`].sort());
  // Each cookie signs in only its own instance.
  const own = await fetch(`${a!.base}/api/one/state`, { headers: { cookie: (await ctx.cookies(a!.base)).map((c) => `${c.name}=${c.value}`).join('; ') } });
  assert.equal(own.status, 200);
  const bCookie = (await ctx.cookies()).find((c) => c.name === `kriya_one_auth_${b!.port}`)!;
  assert.equal((await fetch(`${a!.base}/api/one/state`, { headers: { cookie: `kriya_one_auth_${a!.port}=${bCookie.value}` } })).status, 401);
});

test('the cookie name before 0.4.8 (kriya_one_auth) still signs in its own instance after the update', { skip, timeout: 30_000 }, async () => {
  const [a] = ones;
  const mine = (await ctx.cookies()).find((c) => c.name === `kriya_one_auth_${a!.port}`)!;
  assert.equal((await fetch(`${a!.base}/api/one/state`, { headers: { cookie: `kriya_one_auth=${mine.value}` } })).status, 200);
  assert.equal((await fetch(`${a!.base}/api/one/state`, { headers: { cookie: 'kriya_one_auth=' + 'f'.repeat(64) } })).status, 401);
});

test('a restart keeps the setup: the root URL opens the chat, not the setup page', { skip, timeout: 60_000 }, async () => {
  const [a] = ones;
  await stopOne(a!);
  await startOne(a!);
  assert.doesNotMatch(a!.out, /setup code:|not this server's own/);
  const p = await ctx.newPage();
  await p.goto(`${a!.base}/`);
  await p.waitForSelector('#input');
  assert.equal(new URL(p.url()).pathname, '/');
});
