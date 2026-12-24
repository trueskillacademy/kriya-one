import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { hub, kriya, ONBOARD_PASSWORD, plant, until } from './modelsave-rig.ts';

// NAT-MODELSAVE1 in a real browser: what each model picker says after Save (still downloading with MB, failed with Try
// again, ready), after a reload too. KRIYA_MODELSAVE_SHOTS=<folder>: a picture of every state, light and dark, desktop
// and phone width.
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const SHOTS = process.env.KRIYA_MODELSAVE_SHOTS ?? '';

describe('NAT-MODELSAVE1: the save states on the pages', { skip: CHROME ? false : 'needs Chromium (CHROMIUM_PATH)' }, () => {
  let h: Awaited<ReturnType<typeof hub>>;
  let k: Awaited<ReturnType<typeof kriya>>;
  let browser: Browser;
  let page: Page;
  const errors: string[] = [];
  const models = ['small'];
  const llm = http.createServer((req, res) => {
    let s = '';
    req.on('data', (c) => (s += c)).on('end', () => {
      if (req.url === '/v1/models') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: models.map((id) => ({ id })) }));
      if (req.method === 'POST') return res.writeHead(models.includes(JSON.parse(s || '{}').model) ? 200 : 404, { 'content-type': 'application/json' }).end('{}');
      res.writeHead(200).end('ok');
    });
  });
  before(async () => {
    h = await hub();
    k = await kriya(h.url);
    plant(k.home, 'asr', 'moonshine-tiny');
    plant(k.home, 'tts', 'kitten-nano');
    await k.start();
    await k.api('/api/one/setup/password', { password: ONBOARD_PASSWORD });
    await k.api('/api/one/setup/finish', {});
    await k.api('/api/one/prefs', { settingsMode: 'advanced' });
    await k.api('/api/one/voice', { mode: 'native', native: { backend: 'onnx', asr: 'moonshine-tiny', tts: 'kitten-nano', language: 'en' } });
    const { chromium } = await import('playwright-core');
    browser = await chromium.launch({ executablePath: CHROME });
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 }, serviceWorkers: 'block' });
    const [name, value] = k.cookie().split(/=(.*)/s);
    await ctx.addCookies([{ name: name!, value: value!, url: k.base }]);
    page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
  });
  after(async () => {
    await browser?.close();
    await k?.stop();
    h?.close();
    llm.closeAllConnections();
    llm.close();
  });

  const open = async (hash: string) => {
    await page.goto('about:blank');
    await page.goto(`${k.base}/setup#settings/${hash}`);
  };
  const row = (key: string) => page.locator(`[data-model-state] [data-model-key="${key}"]:visible`).first();
  const says = (key: string, re: RegExp) => until(`${key} to say ${re}`, async () => ((await row(key).count()) && re.test(await row(key).innerText()) ? row(key).innerText() : null)).catch(async (e) => {
    throw new Error(`${e.message}; it says: ${(await row(key).count()) ? await row(key).innerText() : 'nothing'}`);
  });
  const shot = async (name: string) => {
    // Nothing runs out of its card at phone width, with or without pictures.
    for (const [w, width] of [['phone', 390], ['desktop', 1200]] as const) {
      await page.setViewportSize({ width, height: 900 });
      assert.ok(await page.evaluate(() => [...document.querySelectorAll('.ms-row')].every((e) => e.scrollWidth <= e.clientWidth + 1)), `${name}: too wide on a ${w}`);
      if (!SHOTS) continue;
      for (const theme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme: theme as 'light' | 'dark' });
        await page.locator('[data-model-state] .ms-row:visible').first().evaluate((e) => e.scrollIntoView({ block: 'center' }));
        await page.waitForTimeout(250);
        await page.screenshot({ path: path.join(SHOTS, `${name}-${w}-${theme}.png`) });
      }
    }
  };
  const message = () => page.evaluate(() => [...document.querySelectorAll('.voicemodels-card .msg')].map((e) => e.textContent).join(''));

  test('Voice models: downloading with MB (after a reload too), failed with Try again, ready', async () => {
    h.mode = 'pause';
    await open('voice/models');
    const pick = page.locator('.voicemodels-card select').filter({ has: page.locator('option[value="whisper-base"]') }).first();
    await pick.selectOption('whisper-base');
    await page.locator('.voicemodels-card [name=voice-native-save]').click();
    const t = await says('voice.asr', /Saved · downloading Whisper base\s+[1-9][\d.]* \/ \d+\.\d MB/);
    assert.match(t, /Moonshine tiny stays in use until it is ready/);
    assert.equal(await message(), '', 'no plain "Saved." beside it');
    await shot('downloading');
    await page.reload();
    await says('voice.asr', /Saved · downloading Whisper base/);
    h.mode = 'fail';
    await k.stop('SIGKILL'); // the running request would only wait
    await k.start();
    await page.reload();
    const f = await says('voice.asr', /couldn’t be downloaded/);
    assert.match(f, /Moonshine tiny stays in use/);
    await shot('failed');
    h.mode = 'go';
    const again = row('voice.asr').getByRole('button', { name: 'Try again' });
    await again.focus();
    await page.keyboard.press('Enter');
    await says('voice.asr', /Ready: Whisper base is in use now/);
    await shot('ready');
  });

  test('Voice (simple page): choosing a language tells about its model', async () => {
    fs.rmSync(path.join(k.home, '.one', 'voice-models', 'onnx-community'), { recursive: true, force: true });
    plant(k.home, 'asr', 'moonshine-tiny');
    await k.api('/api/one/voice', { mode: 'native', native: { backend: 'onnx', asr: 'moonshine-tiny' } });
    h.mode = 'pause';
    await k.api('/api/one/prefs', { settingsMode: 'express' });
    await k.api('/api/one/voice', { mode: 'native', native: { asr: 'auto' } }).catch(() => {});
    await open('voice');
    await page.locator('[name=simple-language]').selectOption('hi');
    await says('voice.asr', /Saved · downloading Whisper/);
    await shot('language');
    h.mode = 'go';
    await says('voice.asr', /Ready: Whisper/);
    await k.api('/api/one/prefs', { settingsMode: 'advanced' });
  });

  test('Voice in this browser, and a service’s model, say it the same way', async () => {
    h.mode = 'go';
    await k.api('/api/one/voice', { mode: 'browser', browser: { asr: 'whisper-base', device: 'wasm', language: 'en' } });
    h.mode = 'pause';
    await k.api('/api/one/voice', { mode: 'browser', browser: { asr: 'moonshine-base', device: 'wasm', language: 'en' } });
    await open('voice/voice');
    await says('browser.asr', /Saved · downloading Moonshine base/);
    h.mode = 'go';
    await says('browser.asr', /Ready: Moonshine base/);

    await new Promise<void>((ok) => llm.listen(0, '127.0.0.1', ok));
    const url = `http://127.0.0.1:${(llm.address() as AddressInfo).port}`;
    const id = (await k.api('/api/one/services', { url, kind: 'llm', label: 'My models', model: 'small', probe: false })).service.id;
    await open('assistant/local-models');
    await page.locator(`[name="model-id-${id}"]`).fill('big');
    await page.locator(`[data-llm="${id}"] [data-act=model]`).click();
    const t = await says(`service.${id}`, /Saved, but My models doesn’t have big yet/);
    assert.match(t, /small stays in use/);
    await shot('service');
    models.push('big');
    await row(`service.${id}`).getByRole('button', { name: 'Try again' }).click();
    await says(`service.${id}`, /Ready: big is in use now/);
    assert.deepEqual(errors, []);
  });
});
