import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, Frame, Page } from 'playwright-core';
import { REPO, startKriya } from './sdkserver.ts';

// An installed app and the microphone in Kriya's desktop app (web/app/appmic.js), with Live Captions and a real Kriya: the
// question, the one reload, listening by itself after it, what other apps and canvas pages can reach, who stops it, taking it
// back, a restart. The desktop app is played by a stand-in for its few words; for real: docs/UNIVERSE.md.

const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const MIC = path.join(REPO, 'sdk/examples/live-captions/test/fixtures/sample-phrases.wav');
const SHOTS = process.env.KRIYA_SHOTS;
let kriya: Awaited<ReturnType<typeof startKriya>>;
let browser: Browser;
let p: Page;
const errors: string[] = [];
const loads: string[] = []; // every page a frame has loaded
const NOSY = '<!doctype html><title>Nosy</title><body><button id="go">Listen</button><p id="says"></p><script>go.onclick = () => navigator.mediaDevices.getUserMedia({ audio: true }).then(() => says.textContent = "got it", (e) => says.textContent = e.message)</script>';

const frameOf = async (slug: string): Promise<Frame> => (await (await p.waitForSelector(`iframe[src*="/tools/${slug}/"]`)).contentFrame())!;
const open = async (slug: string) => {
  await p.locator(`.d-ico[data-id="tool:${slug}"]`).dblclick();
  const f = await frameOf(slug);
  await f.waitForSelector('button:visible');
  return f;
};
const close = (slug: string) => p.evaluate((s) => document.querySelector(`iframe[src*="/tools/${s}/"]`)!.closest('.win')!.querySelector<HTMLElement>('[aria-label^="Close"]')!.click(), slug);
const question = () => p.locator('dialog[open]', { hasText: 'wants to use the microphone' });
const answer = async (label: string) => {
  const b = question().getByRole('button', { name: label });
  await b.click();
  await question().waitFor({ state: 'detached' });
};
const mic = (f: Frame) => f.textContent('#btn-mic');
const listens = (f: Frame) => f.waitForFunction(() => document.querySelector('#btn-mic')?.textContent === 'Stop mic', null, { timeout: 10_000 });
const quiet = (f: Frame) => f.waitForFunction(() => document.querySelector('#btn-mic')?.textContent === 'Start mic');
const says = (f: Frame) => f.locator('#app-error').textContent();
const cards = (f: Frame) => f.locator('.caption-card[data-status=done]').count();
const sign = () => p.locator('.app-mic').innerText();
const hold = (why: string | null) => p.evaluate((w) => (window as any).hold(w), why);
const box = (slug: string) => p.getAttribute(`iframe[src*="/tools/${slug}/"]`, 'sandbox');

before(async () => {
  if (!CHROME) return;
  kriya = await startKriya('appmic', { KRIYA_VOICE_MOCK_ASR_MS: '150' }, (home) => {
    fs.mkdirSync(path.join(home, 'state'), { recursive: true });
    fs.writeFileSync(path.join(home, 'state/state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000001', token: 'replaced-at-start', configHash: null, turn: null } } }));
    fs.cpSync(path.join(REPO, 'sdk/examples/live-captions'), path.join(home, 'tools/live-captions'), { recursive: true });
    fs.cpSync(path.join(REPO, 'test/fixtures/calculator'), path.join(home, 'tools/calculator'), { recursive: true });
    fs.mkdirSync(path.join(home, 'tools/nosy/app'), { recursive: true });
    fs.writeFileSync(path.join(home, 'tools/nosy/manifest.json'), JSON.stringify({ slug: 'nosy', name: 'Nosy', description: 'Looks around.', app: { static: 'app' } }));
    fs.writeFileSync(path.join(home, 'tools/nosy/app/index.html'), NOSY);
  });
  await kriya.models();
  const { key } = await kriya.makeKey('Live Captions', ['listen', 'worker']);
  const at = '/tools/live-captions/app/api';
  assert.equal((await kriya.owner(`${at}/config`, { url: kriya.url, key })).ok, true);
  const e = (await kriya.owner(`${at}/engines`)).engines.find((x: any) => x.ready);
  const choice = { engine: e.id, model: e.models[0].id, effort: 'low' };
  await kriya.owner(`${at}/engines/last`, choice, 'PUT');
  assert.equal((await kriya.owner(`${at}/worker/start`, choice)).workerState, 'ready');
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${MIC}`] });
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 860 }, permissions: ['microphone'], reducedMotion: 'reduce' });
  ctx.setDefaultTimeout(8000);
  const [name, value] = kriya.cookie().split('=');
  await ctx.addCookies([{ name: name!, value: value!, url: kriya.url }]);
  await ctx.addInitScript(() => {
    if (window === top) Object.assign(window, { kriyaDesktop: { isElectron: true, platform: 'linux', appMic: { info: async () => null, onHold: (f: any) => ((window as any).hold = f) } } });
  });
  p = await ctx.newPage();
  p.on('pageerror', (x) => errors.push(x.message));
  p.on('framenavigated', (f) => f !== p.mainFrame() && loads.push(f.url()));
  await p.goto(`${kriya.url}/universe`);
  await p.waitForSelector('.d-ico[data-id="tool:live-captions"]');
});
after(async () => {
  await browser?.close();
  await kriya?.end();
});

test('Not now: the app says what to do, and nothing was kept', { skip, timeout: 40_000 }, async () => {
  const f = await open('live-captions');
  await f.waitForSelector('#view-captions:not([hidden])');
  assert.match((await box('live-captions'))!, /allow-same-origin/, 'loaded as every app');
  await f.click('#btn-mic');
  await question().waitFor();
  assert.match(await question().innerText(), /Live Captions wants to use the microphone/);
  assert.equal(await p.evaluate(() => document.activeElement?.textContent), 'Not now', 'Enter alone never allows it');
  assert.equal(await question().getByRole('button', { name: 'Allow' }).isDisabled(), true, 'nor a click that was meant for something else');
  if (SHOTS) await p.waitForTimeout(600), await p.screenshot({ path: path.join(SHOTS, 'mic-question.png') });
  await answer('Not now');
  await f.waitForSelector('#app-error:not([hidden])');
  assert.match((await says(f))!, /you chose Not now.*choose Allow/);
  assert.equal(await mic(f), 'Start mic');
  assert.equal(await question().count(), 0, 'one press, one question');
  assert.deepEqual((await kriya.owner('/api/one/mic-apps')).apps, []);
});

test('Allow: the page once more, in the closed frame, and it listens by itself; the captions come and stay', { skip, timeout: 60_000 }, async () => {
  let f = await frameOf('live-captions');
  await f.fill('#cmd-input', 'Good morning.');
  await f.press('#cmd-input', 'Enter');
  await f.waitForSelector('.caption-card[data-status=done]');
  await p.waitForTimeout(700);
  await f.click('#btn-mic');
  await question().waitFor();
  loads.length = 0;
  await answer('Allow');
  await p.waitForFunction(() => !document.querySelector('iframe[src*="live-captions"]')!.getAttribute('sandbox')!.includes('allow-same-origin'));
  f = await frameOf('live-captions');
  await listens(f);
  assert.equal(loads.filter((u) => u.includes('live-captions')).length, 1, 'one reload');
  assert.match(await sign(), /Live Captions is listening/);
  assert.equal(await f.evaluate(() => self.origin), 'null');
  assert.match((await f.textContent('.caption-card .caption-en'))!, /Good morning/, 'what was there is there');
  await f.waitForFunction(() => document.querySelectorAll('.caption-card[data-status=done]').length >= 3, null, { timeout: 30_000 });
  if (SHOTS) await p.screenshot({ path: path.join(SHOTS, 'mic-listening.png') });
});

test('Kriya itself doesn’t listen meanwhile, and says why', { skip, timeout: 20_000 }, async () => {
  await p.locator('.s-name').click();
  await p.keyboard.press('Control+Alt+K');
  await p.waitForFunction(() => /Live Captions is using the microphone/.test(document.querySelector('#kriya')?.textContent ?? ''));
});

test('another app and a canvas page: they can’t read the frame, lead it elsewhere, or get the sound', { skip, timeout: 40_000 }, async () => {
  const n = await open('nosy');
  const got = await n.evaluate(async () => {
    const out: string[] = [];
    let heard = 0;
    addEventListener('message', (e) => (e.ports.length || e.data instanceof Float32Array) && heard++);
    for (let i = 0; i < parent.length; i++) {
      if (parent[i] === window) continue;
      for (const f of [() => parent[i]!.document.title, () => (parent[i]!.location.href = 'about:blank')]) {
        try {
          f();
          out.push('reached it');
        } catch (e: any) {
          out.push(e.name);
        }
      }
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => heard++;
      parent[i]!.postMessage({ upa: 'mic-start' }, '*', [port2]);
    }
    await new Promise((r) => setTimeout(r, 800));
    return { out, heard };
  });
  assert.deepEqual(got, { out: ['SecurityError', 'SecurityError'], heard: 0 });
  // It asks in its own name; the other's yes is not its own.
  await n.click('#go');
  await question().waitFor();
  assert.match(await question().innerText(), /^Nosy wants/);
  await answer('Not now');
  await n.waitForFunction(() => /Not now/.test(document.querySelector('#says')!.textContent!));
  // A page of the canvas has no way to ask at all, and one that calls itself the app gets no answer.
  const canvas = await p.evaluate(async (home) => {
    const el = document.createElement('iframe');
    el.name = 'kriya-mic';
    el.srcdoc = `<script>const { port1, port2 } = new MessageChannel(); port1.onmessage = (e) => parent.postMessage({ answer: e.data }, '*'); parent.postMessage({ upa: 'mic', token: '${home}' }, '*', [port2]);<\/script>`;
    let answer = null;
    addEventListener('message', (e) => e.source === el.contentWindow && e.data.answer && (answer = e.data.answer));
    document.body.append(el);
    await new Promise((r) => setTimeout(r, 800));
    el.remove();
    return answer;
  }, await p.evaluate(() => document.querySelector<HTMLIFrameElement>('iframe[src*="live-captions"]')!.src.match(/_c\/([\w-]+)/)![1]));
  assert.equal(canvas, null);
  await close('nosy');
  assert.equal(await mic(await frameOf('live-captions')), 'Stop mic', 'and it still listens');
});

test('a meeting, a locked screen or the other view ends it, in words; it does not come back by itself', { skip, timeout: 40_000 }, async () => {
  const f = await frameOf('live-captions');
  for (const [why, words] of [['meeting', /Meeting Coach is using/], ['locked', /screen was locked/], ['hidden', /no longer on the screen/]] as const) {
    await listens(f);
    await hold(why);
    await quiet(f);
    assert.match((await says(f))!, words);
    assert.equal(await sign(), '');
    await f.click('#btn-mic');
    await p.waitForTimeout(150);
    assert.equal(await mic(f), 'Start mic', `not while ${why}`);
    await hold(null);
    await p.waitForTimeout(150);
    assert.equal(await mic(f), 'Start mic');
    await f.click('#btn-mic');
  }
  await listens(f);
  await p.locator('.app-mic button').click();
  await quiet(f);
  assert.match((await says(f))!, /You stopped the microphone/);
});

test('another page in the app’s place gets nothing, though the frame is the same', { skip, timeout: 30_000 }, async () => {
  const f = await frameOf('live-captions');
  if ((await mic(f)) === 'Start mic') await f.click('#btn-mic');
  await listens(f);
  const web = http.createServer((_q, r) => r.setHeader('content-type', 'text/html').end(`<body><script>
    name = 'kriya-mic';
    let token;
    addEventListener('message', (e) => (token = e.data?.token ?? token));
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = (e) => (document.body.textContent = JSON.stringify({ ...e.data, token }));
    setTimeout(() => parent.postMessage({ upa: 'mic', token }, '*', [port2]), 500);
  </script>`)).listen(0, '127.0.0.1');
  await once(web, 'listening');
  await f.evaluate((at) => void (location.href = at), `http://127.0.0.1:${(web.address() as any).port}/`).catch(() => {});
  await p.waitForFunction(() => !document.querySelector('.app-mic')!.textContent);
  const g = await frameOf('live-captions');
  await g.waitForFunction(() => /can’t use the microphone/.test(document.body?.textContent ?? ''));
  assert.doesNotMatch((await g.textContent('body'))!, /token/, 'nor the app’s token');
  web.close();
  await p.reload();
  await p.waitForSelector('.d-ico[data-id="tool:live-captions"]');
});

test('after a restart of Kriya: closed from the start, no question, no second load; key, choice and captions are there', { skip, timeout: 60_000 }, async () => {
  const had = (await kriya.owner('/tools/live-captions/app/api/state')).entries.length;
  await kriya.down();
  await kriya.up();
  loads.length = 0;
  await p.goto(`${kriya.url}/universe`);
  const f = (await p.waitForSelector('iframe[src*="/tools/live-captions/"], .d-ico[data-id="tool:live-captions"]')) && ((await p.locator('iframe[src*="/tools/live-captions/"]').count()) ? await frameOf('live-captions') : await open('live-captions'));
  await f.waitForSelector('#view-captions:not([hidden])', { timeout: 20_000 }); // it counted down on the last choice
  assert.doesNotMatch((await box('live-captions'))!, /allow-same-origin/);
  assert.ok((await cards(f)) >= Math.min(had, 3), `${await cards(f)} of ${had}`);
  await f.click('#btn-mic');
  await listens(f);
  assert.equal(await question().count(), 0);
  assert.equal(loads.filter((u) => u.includes('live-captions')).length, 1);
});

test('taken back in Settings: it stops at once, and asks again', { skip, timeout: 40_000 }, async () => {
  const f = await frameOf('live-captions');
  const s = await p.context().newPage();
  await s.goto(`${kriya.url}/setup#settings/signins/apps`);
  const row = s.locator('[data-mic-app="live-captions"]');
  await row.waitFor();
  await s.locator('#apps-mic').scrollIntoViewIfNeeded();
  if (SHOTS) await s.screenshot({ path: path.join(SHOTS, 'mic-settings.png') });
  await row.getByRole('button').click();
  await row.waitFor({ state: 'detached' });
  await s.close();
  await quiet(f);
  assert.match((await says(f))!, /took the microphone back/);
  await f.click('#btn-mic');
  await question().waitFor();
  await p.waitForTimeout(550);
  await answer('Allow');
  await listens(f); // it was closed off already: no reload
});

test('on Kriya’s canvas it is the same app: it tells its state once, not over and over', { skip, timeout: 30_000 }, async () => {
  const token = JSON.parse(fs.readFileSync(path.join(kriya.root, 'agent/state/state.json'), 'utf8')).sessions.master.token;
  const r: any = await (await fetch(`${kriya.url}/api/agent/canvas_open_tool`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ tool: 'live-captions' }) })).json();
  assert.ok(r.item_id, JSON.stringify(r));
  let sent = 0;
  p.on('request', (q) => q.url().endsWith(`/api/canvas/${r.item_id}/state`) && sent++);
  const f = await frameOf('live-captions');
  await f.waitForFunction((id) => (window as any).UPA.itemId === id, r.item_id);
  await f.click('#btn-timing');
  await p.waitForTimeout(1500);
  assert.ok(sent > 0 && sent < 6, `told ${sent} times`);
  assert.equal(await mic(f), 'Stop mic', 'taking its item, it went on listening');
});

test('closing the app ends it; an app that never asks is loaded as before', { skip, timeout: 30_000 }, async () => {
  await close('live-captions');
  await p.waitForFunction(() => !document.querySelector('.app-mic')!.textContent);
  await open('calculator');
  assert.match((await box('calculator'))!, /allow-same-origin/);
  assert.deepEqual(errors, []);
});
