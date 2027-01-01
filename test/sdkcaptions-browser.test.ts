import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
// @ts-ignore plain JS
import { createLiveCaptionsServer } from '../sdk/examples/live-captions/start.mjs';
import { REPO, startKriya } from './sdkserver.ts';

// Live Captions (sdk/examples/live-captions) against a real Kriya server, as its user has it: paste the key, choose the
// model, speak, save, and the key removed while the microphone is on. Stand-ins: the words the speech engine hears, the
// model's answers, and a recording as the microphone. KRIYA_SHOTS=<folder> keeps screenshots.

const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const SHOTS = process.env.KRIYA_SHOTS;
const MIC = path.join(REPO, 'sdk/examples/live-captions/test/fixtures/sample-phrases.wav');
let kriya: Awaited<ReturnType<typeof startKriya>>;
let app: any;
let state = '';
let browser: Browser;
let p: Page;
let key = '';
let id = '';
const errors: string[] = [];
const shot = async (name: string) => void (SHOTS && (await p.screenshot({ path: path.join(SHOTS, `${name}.png`) })));
const cards = () => p.$$eval('.caption-card', (l) => l.map((c) => ({ no: c.querySelector('.caption-seq')!.textContent, status: (c as HTMLElement).dataset.status, en: c.querySelector('.caption-en')!.textContent!, hi: c.querySelector('.caption-hi')!.textContent! })));
const type = async (text: string) => (await p.fill('#cmd-input', text), await p.press('#cmd-input', 'Enter'));
const toast = (re: RegExp) => p.waitForFunction((s) => new RegExp(s).test(document.querySelector('#app-toast:not([hidden])')?.textContent ?? ''), re.source);
const shown = (view: string) => p.waitForSelector(`#view-${view}:not([hidden])`);

before(async () => {
  if (!CHROME) return;
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  kriya = await startKriya('sdkcaptions', { KRIYA_VOICE_MOCK_ASR_MS: '150' }, (home) => {
    fs.cpSync(path.join(REPO, 'sdk/examples/live-captions'), path.join(home, 'tools/live-captions'), { recursive: true }); // as its README says
  });
  await kriya.models();
  ({ key, id } = await kriya.makeKey('Live Captions', ['listen', 'worker']));
  state = path.join(kriya.root, 'captions');
  app = await createLiveCaptionsServer({ port: 0, stateDir: state, toolToken: '', kriyaUrl: 'http://127.0.0.1:4321' });
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${MIC}`, '--autoplay-policy=no-user-gesture-required'] });
  p = await browser.newPage({ viewport: { width: 900, height: 680 }, colorScheme: 'light', permissions: ['microphone', 'clipboard-read', 'clipboard-write'] });
  p.on('pageerror', (e) => errors.push(e.message));
});
after(async () => {
  await browser?.close();
  await app?.close();
  await kriya?.end();
});

test('the key is pasted: a wrong one is refused in plain words, the right one opens the start screen', { skip, timeout: 30_000 }, async () => {
  await p.goto(`${app.url}/?pauseMs=450`);
  await shown('setup');
  assert.equal(await p.inputValue('#input-url'), 'http://127.0.0.1:4321');
  await shot('01-setup');
  const paste = async (k: string) => {
    await p.fill('#input-url', kriya.url);
    await p.evaluate((t) => navigator.clipboard.writeText(t), k);
    await p.focus('#input-key');
    await p.keyboard.press('Control+V');
    await p.keyboard.press('Enter');
  };
  await paste(`ksk_aaaaaaaaaa_${'A'.repeat(43)}`);
  await p.waitForFunction(() => /does not know this key/.test(document.querySelector('#setup-error:not([hidden])')?.textContent ?? ''));
  await paste(key);
  await shown('start');
  const start = p.locator('kriya-start');
  await start.locator('#b-engine').click();
  assert.match(await start.locator('li[aria-disabled=true]', { hasText: 'Codex' }).innerText(), /can’t be used for apps yet|not signed in/);
  await shot('02-start-choosing');
  await start.locator('li', { hasText: 'Claude' }).click();
  await shot('02-start');
  await p.waitForTimeout(450); // a button that has only just come takes no click
  await start.locator('[data-do=start]').click();
  await shown('captions');
});

test('phrases from the microphone: in order, each with its Hindi', { skip, timeout: 60_000 }, async () => {
  await p.click('#btn-mic');
  await p.waitForFunction(() => document.querySelector('#btn-mic')!.textContent === 'Stop mic');
  await p.waitForTimeout(400);
  // The pointer is still on it: its text must stay readable (it was white on almost white).
  const contrast = await p.evaluate(() => {
    const c = getComputedStyle(document.querySelector('#btn-mic')!);
    const lum = (x: string) => x.match(/[\d.]+/g)!.slice(0, 3).map((v) => +v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i]!, 0);
    const [a, b] = [lum(c.color), lum(c.backgroundColor)];
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
  assert.ok(contrast >= 4.5, `Stop mic: contrast ${contrast.toFixed(1)}`);
  await p.waitForFunction(() => document.querySelectorAll('.caption-card[data-status=done]').length >= 3, null, { timeout: 40_000 });
  await p.click('#btn-mic');
  await p.waitForFunction(() => [...document.querySelectorAll('.caption-card')].every((c) => (c as HTMLElement).dataset.status === 'done'));
  const l = await cards();
  assert.deepEqual(l.map((c) => c.no), l.map((_, i) => `#${i + 1}`));
  for (const c of l) assert.match(c.en, /^mock transcript/), assert.equal(c.hi, `हिंदी: ${c.en}`);
  await type('Good evening everyone.');
  await p.waitForFunction((n) => document.querySelectorAll('.caption-card[data-status=done]').length === n, l.length + 1);
  assert.equal((await cards()).at(-1)!.hi, 'हिंदी: Good evening everyone.');
});

test('save as notes: the green notice, the file, and no caption of it', { skip, timeout: 30_000 }, async () => {
  const before = await cards();
  for (const words of ['save as notes', 'could you save all that to my notes']) {
    await p.evaluate(() => ((document.getElementById('app-toast') as HTMLElement).hidden = true));
    await type(words);
    await toast(/Saved notes: .*\.md/);
  }
  await shot('03-saved-light');
  const lastInView = () => p.evaluate(() => [...document.querySelectorAll('.caption-card')].at(-1)!.getBoundingClientRect().bottom <= document.querySelector('.controls')!.getBoundingClientRect().top + 1);
  await p.waitForFunction((n) => document.querySelectorAll('.caption-card').length === n, before.length);
  assert.deepEqual(await cards(), before);
  const files = fs.readdirSync(path.join(state, 'notes'));
  assert.equal(files.length, 2);
  for (const f of files) {
    const md = fs.readFileSync(path.join(state, 'notes', f), 'utf8');
    assert.equal(md.match(/^## #/gm)!.length, before.length);
    assert.match(md, /\*\*Hindi:\*\* हिंदी: Good evening everyone\./);
    assert.doesNotMatch(md, /save|हो गया/);
  }
  for (const [name, width, height, colorScheme] of [['04-dark', 900, 680, 'dark'], ['05-phone-light', 375, 812, 'light'], ['06-phone-dark', 375, 812, 'dark']] as const) {
    await p.setViewportSize({ width, height });
    await p.emulateMedia({ colorScheme });
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name}: nothing sticks out`);
    await p.waitForTimeout(100);
    assert.ok(await lastInView(), `${name}: the newest caption is in view`);
    await shot(name);
  }
  await p.setViewportSize({ width: 900, height: 680 });
  await p.emulateMedia({ colorScheme: 'light' });
});

test('opened again: it counts down on the last choice and starts by itself', { skip, timeout: 40_000 }, async () => {
  await app.close();
  app = await createLiveCaptionsServer({ port: 0, stateDir: state, toolToken: '' });
  await p.goto(`${app.url}/?pauseMs=450`);
  await shown('start');
  const counting = p.locator('kriya-start', { hasText: /Starting in \d/ });
  await counting.waitFor();
  await shot('07-countdown');
  // As in Companion and the Coach: any key stops it, and it stays where it is; shown again it waits.
  await p.keyboard.press('a');
  await p.waitForTimeout(3600);
  assert.ok(await p.isVisible('#view-start'));
  assert.match((await p.locator('kriya-start').locator('#s-line').textContent())!, /Ready when you are/);
  await p.click('#btn-change-server');
  await shown('setup');
  await p.click('#btn-setup-cancel');
  await shown('start');
  await p.waitForTimeout(3600);
  assert.ok(await p.isVisible('#view-start'), 'no countdown the second time');
  await p.reload();
  await counting.waitFor();
  await shown('captions');
  await type('Thank you.');
  await p.waitForSelector('.caption-card[data-status=done]');
});

test('as a tool of Kriya: Kriya starts it, and it works through Kriya’s own address', { skip, timeout: 40_000 }, async () => {
  const at = '/tools/live-captions/app/';
  assert.match(await (await fetch(kriya.url + at, { headers: { cookie: kriya.cookie() } })).text(), /<kriya-start/);
  assert.equal((await kriya.owner(`${at}api/state`)).suggestedUrl, kriya.url, 'the address is filled in: only the key is pasted');
  const own = await kriya.makeKey('Live Captions in Kriya', ['listen', 'worker']);
  assert.equal((await kriya.owner(`${at}api/config`, { url: kriya.url, key: own.key })).ok, true);
  const { engines } = await kriya.owner(`${at}api/engines`);
  const e = engines.find((x: any) => x.ready);
  assert.equal((await kriya.owner(`${at}api/worker/start`, { engine: e.id, model: e.models[0].id, effort: 'low' })).workerState, 'ready');
  await kriya.owner(`${at}api/text`, { text: 'Good morning.' });
  let st: any;
  for (let i = 0; i < 100 && st?.entries[0]?.status !== 'done'; i++, await new Promise((r) => setTimeout(r, 100))) st = await kriya.owner(`${at}api/state`);
  assert.equal(st.entries[0].hindi, 'हिंदी: Good morning.');
  assert.ok(!JSON.stringify(st).includes('ksk_'));
});

test('its folder needs nothing beside it: Kriya’s guard hides the rest from a tool', () => {
  const at = path.join(REPO, 'sdk/examples/live-captions');
  for (const f of fs.readdirSync(at, { recursive: true, encoding: 'utf8' }).filter((x) => /\.(m?js|cjs)$/.test(x) && !x.startsWith('test'))) for (const [, to] of fs.readFileSync(path.join(at, f), 'utf8').matchAll(/(?:from|import)\s*\(?\s*'(\.[^']+)'/g)) assert.ok(!path.relative(at, path.resolve(at, path.dirname(f), to!)).startsWith('..'), `${f}: ${to}`);
});

test('the key is removed while the microphone is on: it stops at once and says why', { skip, timeout: 30_000 }, async () => {
  const had = await p.locator('.caption-card').count(); // captions stay after a restart
  await p.click('#btn-mic');
  await p.waitForFunction((n) => document.querySelectorAll('.caption-card').length > n, had, { timeout: 20_000 });
  assert.equal(await p.textContent('#btn-mic'), 'Stop mic');
  const t0 = Date.now();
  await kriya.removeKey(id);
  await p.waitForFunction(() => /key was removed/.test(document.querySelector('#view-setup:not([hidden]) #setup-error:not([hidden])')?.textContent ?? ''));
  assert.ok(Date.now() - t0 < 3000);
  assert.equal(await p.textContent('#btn-mic'), 'Start mic');
  await shot('08-key-removed');
  assert.equal((await fetch(`${kriya.url}/api/sdk/v1/status`, { headers: { authorization: `Bearer ${key}` } })).status, 401);
  assert.ok(!(await p.content()).includes(key.slice(15)));
  assert.doesNotMatch(kriya.log(), /ksk_/);
  assert.deepEqual(errors, []);
});
