import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser } from 'playwright-core';
import { agentPorts, freePort, tmpDir } from './harness.ts';
import { makePdf } from './pdf-fixture.ts';

// Canvas content just works inside an outer page → panel nesting: the panel's canvas iframe (web/app.js) allows a
// broad list (a child gets only what its parent has), so a canvas page can read the clipboard and use the microphone
// and camera, and a PDF item draws, with the panel on another origin than the page around it. Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-framepolicy-');
const PORT = await freePort(2);
const PANEL = `http://127.0.0.1:${PORT}`;
const TOKEN = 'framepolicy-test-token';
const NEEDED = ['clipboard-read', 'clipboard-write', 'fullscreen', 'autoplay', 'microphone', 'camera', 'display-capture', 'geolocation', 'encrypted-media', 'picture-in-picture', 'web-share', 'screen-wake-lock'];
const allowOf = (file: string) => fs.readFileSync(path.join(REPO, file), 'utf8').match(/const FRAME_ALLOW = '([^']+)'/)?.[1] ?? '';

let server: ChildProcess;
let outer: http.Server;
let OUTER = '';
let browser: Browser;

const agent = async (verb: string, args: unknown) => {
  const r = await fetch(`${PANEL}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return (await r.json()) as any;
};

// A canvas page that tries what canvas content asks for, and reports.
const PROBE = `<!doctype html><meta charset="utf-8"><title>Probe</title><body><h1>probe</h1><script>
window.probe = async () => {
  const out = { policy: {}, clipboard: null, media: null };
  const known = document.featurePolicy.features();
  for (const f of ${JSON.stringify(NEEDED)}) out.policy[f] = known.includes(f) ? document.featurePolicy.allowsFeature(f) : 'unknown';
  try { await navigator.clipboard.writeText('from the canvas'); out.clipboard = await navigator.clipboard.readText(); } catch (e) { out.clipboard = 'error: ' + e.name; }
  try { const s = await navigator.mediaDevices.getUserMedia({ audio: true, video: true }); out.media = s.getTracks().map((t) => t.kind).sort().join(','); s.getTracks().forEach((t) => t.stop()); } catch (e) { out.media = 'error: ' + e.name; }
  return out;
};
</script></body>`;

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  fs.writeFileSync(path.join(HOME, 'brief.pdf'), makePdf(['Nested PDF']));
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-fptest-${PORT}`, UPA_TOOLS: 'none' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  // A page around the panel (as an app shell would embed it): the panel in an iframe that delegates the canvas's list, on another origin.
  outer = http.createServer((q, r) => r.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><title>Outer</title><style>body{margin:0}iframe{border:0;width:100vw;height:100vh}</style><iframe id="agent" src="${PANEL}/" allow="${allowOf('web/app/canvas.js')}; gamepad"></iframe>`));
  await new Promise<void>((r) => outer.listen(0, 'localhost', r));
  OUTER = `http://localhost:${(outer.address() as { port: number }).port}`;
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.kill();
  outer?.close();
  spawnSync('tmux', ['-L', `upa-fptest-${PORT}`, 'kill-server']);
});

describe('frame permissions', { skip }, () => {
  test('the panel canvas iframe allows the broad list', () => {
    const panel = allowOf('web/app/canvas.js');
    for (const f of NEEDED) assert.ok(panel.split(/;\s*/).includes(f), `panel canvas: ${f}`);
    // Plus gamepad (item 98): the panel reads the game controller itself (web/gamepad.js) and doesn't hand it on.
    assert.ok(!panel.split(/;\s*/).includes('gamepad'), 'canvas pages never get the gamepad');
    // Canvas pages run on their own origin (item 56, web/canvasframe.js): sandboxed only against top navigation, with
    // allow-same-origin (the canvas origin's own), so the microphone, camera and storage still work there.
    const frames = fs.readFileSync(path.join(REPO, 'web', 'canvasframe.js'), 'utf8');
    assert.match(frames, /SANDBOX_CANVAS = `\$\{SANDBOX\} allow-same-origin allow-popups-to-escape-sandbox`/);
    assert.doesNotMatch(frames, /allow-top-navigation/);
  });

  test('a canvas page reads the clipboard and gets the microphone and camera inside an outer page → panel', { timeout: 90_000 }, async () => {
    await agent('canvas_show', { title: 'Probe', html: PROBE });
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write', 'microphone', 'camera'], { origin: OUTER });
    const page = await ctx.newPage();
    await page.goto(OUTER);
    const panel = (await (await page.locator('#agent').elementHandle())!.contentFrame())!;
    await panel.locator('.item-bar').waitFor();
    const canvas = (await (await panel.locator('iframe.frame').elementHandle())!.contentFrame())!;
    await canvas.waitForFunction(() => typeof (window as any).probe === 'function');
    await canvas.locator('h1').click(); // a user gesture for the clipboard
    const r = await canvas.evaluate(() => (window as any).probe());
    // Every feature this browser knows is allowed (web-share is unknown to Chromium on Linux, say).
    for (const f of NEEDED) assert.ok(r.policy[f] === true || r.policy[f] === 'unknown', `allowed in the canvas: ${f} (${r.policy[f]})`);
    for (const f of ['clipboard-read', 'clipboard-write', 'microphone', 'camera', 'fullscreen', 'autoplay', 'display-capture', 'geolocation']) assert.equal(r.policy[f], true, f);
    assert.equal(r.clipboard, 'from the canvas');
    assert.equal(r.media, 'audio,video');
    await ctx.close();
  });

  test('a PDF item draws inside an outer page → panel', { timeout: 60_000 }, async () => {
    await agent('canvas_show', { title: 'Brief', file: path.join(HOME, 'brief.pdf') });
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(OUTER);
    const panel = (await (await page.locator('#agent').elementHandle())!.contentFrame())!;
    await panel.locator('#item-tabs button', { hasText: 'Brief' }).click();
    await panel.waitForFunction(() => /pdfview/.test(document.querySelector('iframe.frame')?.getAttribute('src') ?? ''));
    const viewer = (await (await panel.locator('iframe.frame').elementHandle())!.contentFrame())!;
    await viewer.waitForSelector('.page[data-n="1"][data-drawn="true"]', { timeout: 20_000 });
    assert.match(await viewer.locator('.textLayer').first().innerText(), /Nested PDF/);
    await ctx.close();
  });
});
