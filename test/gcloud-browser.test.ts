import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { launchChromium, needsChromium } from './fixtures.ts';
import { fakePython } from './gcloud-archives.ts';
import { GCLOUD_PINS } from '../server/gcloudtool.ts';
import { freePort, killTracked, panelToken, spawnTracked, tmpDir } from './harness.ts';
import { chooseClassic } from './welcome.ts';

// Settings → Sign-ins → Google Cloud → Google Cloud CLI in a real browser with the real server: not installed, a
// download that runs and then fails, installed, the link and the code, the account and project, update, sign out, remove.
// gcloud itself and Google's token endpoint are stand-ins. SCREENSHOT_DIR: each state, light and dark, computer and phone.

const skip = needsChromium || (process.platform !== 'linux' && 'a Linux stand-in for gcloud');
const SHOTS = process.env.SCREENSHOT_DIR ?? '';
const REPO = path.resolve(import.meta.dirname, '..');

describe('Google Cloud CLI card', { skip }, () => {
  const ROOT = tmpDir('gcloud-ui-');
  const HOME = path.join(ROOT, 'agent');
  const KDIR = path.join(ROOT, 'Kriya');
  const DIR = path.join(KDIR, 'tools', 'gcloud');
  const PASSWORD = 'gcloud card password';
  let BASE = '';
  let server: ChildProcess | undefined;
  let files: http.Server;
  let hold: http.ServerResponse | null = null;
  let browser: Browser;
  let p: Page;
  let post: (url: string, body: unknown) => Promise<void>;
  const errors: string[] = [];
  const act = (n: string) => p.locator(`#gcloud [data-act="gcloud-${n}"]`);
  const says = (re: RegExp) => p.waitForFunction((s) => new RegExp(s).test(document.querySelector('#gcloud')?.textContent ?? ''), re.source, { timeout: 15_000 });
  const ok = (label: string) => p.locator(`dialog button:has-text("${label}"), .kit-dialog button:has-text("${label}")`).last().click();

  /** An installed copy, as an install leaves it. */
  function place(version: string) {
    const py = path.join(DIR, 'platform/bundledpythonunix/bin/python3');
    fs.mkdirSync(path.dirname(py), { recursive: true });
    fs.writeFileSync(py, fakePython(version), { mode: 0o755 });
    fs.writeFileSync(path.join(DIR, '.kriya-install.json'), JSON.stringify({ version }));
    fs.mkdirSync(path.join(KDIR, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(KDIR, 'bin', 'gcloud'), '#!/bin/sh\n', { mode: 0o755 });
  }

  async function shot(name: string) {
    await p.waitForFunction(() => !document.querySelector('.toast, [data-toast]'), null, { timeout: 15_000 }).catch(() => {});
    for (const [size, width] of [['computer', 1280], ['phone', 390]] as const) {
      await p.setViewportSize({ width, height: 1500 });
      for (const colorScheme of ['light', 'dark'] as const) {
        await p.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await p.waitForTimeout(150);
        const wide = await p.evaluate(() => [...document.querySelectorAll('#gcloud, #gcloud *')].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).map((e) => e.outerHTML.slice(0, 80)));
        assert.deepEqual(wide, [], `${name} ${size}: nothing wider than the screen`);
        if (SHOTS) await p.locator('#gcloud').screenshot({ path: path.join(SHOTS, `${name}-${size}-${colorScheme}.png`) });
      }
    }
    await p.setViewportSize({ width: 1280, height: 900 });
  }

  before(async () => {
    if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
    files = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-length': String(GCLOUD_PINS[`linux-${process.arch}`]!.size) });
      res.write(Buffer.alloc(30_000_000));
      hold = res;
    });
    await new Promise<void>((r) => files.listen(0, '127.0.0.1', () => r()));
    chooseClassic(HOME);
    // Google's token endpoint, in the server's own process.
    const google = path.join(ROOT, 'google.mjs');
    fs.writeFileSync(google, `const real = globalThis.fetch;
globalThis.fetch = (u, o) => String(u).startsWith('https://oauth2.googleapis.com/') ? Promise.resolve(Response.json({ access_token: 'ya29.stand-in', expires_in: 3600 })) : real(u, o);\n`);
    const port = await freePort(2);
    BASE = `http://127.0.0.1:${port}`;
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH, LANG: 'C.UTF-8', HOME: path.join(ROOT, 'home'), KRIYA_DIR: KDIR, TMUX_TMPDIR: path.join(ROOT, 'tmux'), KRIYA_MODE: 'one', KRIYA_RUNTIME: 'native', KRIYA_NATIVE_GUARD: 'unguarded',
      UPA_HOME: HOME, UPA_PORT: String(port), UPA_CANVAS_PORT: String(port + 1), UPA_NO_AGENTS: '1', UPA_STUB_MASTER: '1', UPA_TOOLS: 'none', UPA_NO_INSTANCE_LOCK: '1', KRIYA_ONE_CLI: '0',
      KRIYA_GCLOUD_RELEASE_URL: `http://127.0.0.1:${(files.address() as { port: number }).port}`,
    };
    for (const d of [env.HOME!, env.TMUX_TMPDIR!]) fs.mkdirSync(d, { recursive: true });
    server = spawnTracked(process.execPath, ['--import', google, path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    server.stderr!.on('data', (d) => (out += d));
    await new Promise<void>((resolve, reject) => {
      server!.stdout!.on('data', (d) => ((out += d), out.includes('upa: http') && resolve()));
      server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
    });
    const code = out.match(/setup code: ([\w-]+)/)?.[1];
    browser = await launchChromium();
    p = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    p.on('pageerror', (e) => errors.push(e.message));
    let cookie = '';
    post = async (url: string, body: unknown) => {
      const r = await fetch(BASE + url, { method: 'POST', headers: { ...(cookie ? { cookie } : {}), 'content-type': 'application/json', 'x-upa-panel': await panelToken(`${BASE}/setup?at=`, cookie) }, body: JSON.stringify(body) });
      cookie = r.headers.get('set-cookie')?.split(';')[0] ?? cookie;
      assert.ok(r.ok, `${url}: ${r.status} ${await r.text()}`);
    };
    await post('/api/one/setup/password', { code, password: PASSWORD });
    await post('/api/one/brand', { name: 'Asha', org: 'Kriya Demo' });
    await post('/api/one/setup/finish', {});
    await post('/api/one/prefs', { settingsMode: 'advanced' });
    const [name, ...value] = cookie.split('=');
    await p.context().addCookies([{ name: name!, value: value.join('='), url: BASE }]);
    await p.goto(`${BASE}/setup#settings/signins/firebase`);
    await p.waitForSelector('#gcloud');
  });

  after(async () => {
    await browser?.close().catch(() => {});
    await killTracked(server);
    files?.closeAllConnections();
    files?.close();
  });

  test('not installed → a download with progress → it stops half-way: why, and Try again', { timeout: 60_000 }, async () => {
    assert.ok(await p.locator('#firebase').isVisible(), 'beside the Firebase card');
    await says(/Not installed/);
    await shot('1-not-installed');
    await act('install').click();
    await p.waitForFunction(() => /\b(3|4)\d\s?%|\b\d\d(\.\d)? ?MB/.test(document.querySelector('#gcloud')?.textContent ?? ''), null, { timeout: 15_000 });
    await shot('2-installing');
    hold!.destroy();
    await says(/stopped half-way/);
    await shot('3-failed');
    assert.ok(!fs.existsSync(DIR));
  });

  test('installed → sign in with the link and the code → account and project → sign out → remove', { timeout: 90_000 }, async () => {
    place('595.0.0');
    await post('/api/one/downloads/dismiss', { id: 'tool:gcloud' }); // the download that failed above
    await p.reload();
    await says(/Version 595\.0\.0/);
    assert.match(await act('update').innerText(), /^Update to \d/);
    await shot('4-update-available');
    place(JSON.parse(await p.evaluate(async () => JSON.stringify(await (await fetch('/api/one/accounts/gcloud')).json()))).install.latest);
    await p.reload();
    await says(/Not signed in/);
    assert.equal(await act('update').count(), 0);
    await shot('5-installed');

    await act('signin').click();
    await p.waitForSelector('#gcloud [data-gcloud-open]');
    assert.match((await p.locator('#gcloud a[data-gcloud-open], #gcloud [data-gcloud-open] a').first().getAttribute('href'))!, /^https:\/\/accounts\.google\.com\/o\/oauth2\/auth\?/);
    await shot('6-waiting-for-code');
    const code = p.getByLabel('Code from Google');
    assert.equal(await code.getAttribute('autocomplete'), 'one-time-code');
    await code.fill('4/0Half');
    await p.waitForTimeout(5_500); // the card looks again every 5 seconds
    assert.equal(await code.inputValue(), '4/0Half', 'a refresh keeps what was typed');
    await code.fill('4/0WrongCode');
    await code.press('Enter');
    await says(/didn’t accept the code/);
    await shot('7-wrong-code');
    await act('signin').click();
    await p.getByLabel('Code from Google').fill('4/0GoodCode');
    await act('finish').click();
    await p.waitForSelector('#gcloud [data-gcloud-account]');
    assert.equal(await p.locator('#gcloud [data-gcloud-account]').innerText(), 'maker@example.test');
    await shot('8-signed-in');

    await p.waitForSelector('#gcloud-projects option[value="demo-shop-1"]', { state: 'attached' });
    const project = p.getByLabel('Project ID to use');
    await project.fill('My Project');
    await act('project-save').click();
    await says(/A project ID has/);
    await project.fill('demo-shop-1');
    await act('project-save').click();
    await says(/Commands now use demo-shop-1/);
    await p.reload();
    await p.waitForSelector('#gcloud [data-gcloud-project] code');
    assert.equal(await p.getByLabel('Project ID to use').inputValue(), 'demo-shop-1');
    await shot('9-project-chosen');
    assert.ok(!(await p.content()).includes('ya29.'), 'no token in the page');

    await act('signout').click();
    await ok('Sign out');
    await says(/Signed out\./);
    await act('remove').click();
    await ok('Remove');
    await says(/Not installed/);
    assert.ok(!fs.existsSync(DIR) && !fs.existsSync(path.join(KDIR, 'bin', 'gcloud')));
    assert.deepEqual(errors, []);
  });
});
