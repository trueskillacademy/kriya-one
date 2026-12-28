import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { kriyaOne } from './universe-one.ts';

// Settings → Sign-ins → Connected apps (web/one/cards/apps.js), in Classic and in the OS view: a key is made, shown
// once and copied; the list, Remove; the keyboard; light and dark; desktop and phone width.
// KRIYA_SHOTS=<folder> keeps screenshots.

const SHOTS = process.env.KRIYA_SHOTS;
const AT = '#settings/signins/apps';

describe('Connected apps', () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  let p: Page;
  before(async () => {
    k = await kriyaOne({ on: true, testApps: false });
    await k.ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
    p = await k.page(`/setup${AT}`);
    await p.waitForSelector('#apps [data-apps-list] p');
  });
  after(async () => {
    await k?.close();
  });
  const status = (key: string) => fetch(`${k.base}/api/sdk/v1/status`, { headers: { authorization: `Bearer ${key}` } });

  test('a key: made with the keyboard, shown once, copied, and it works', async () => {
    assert.match((await p.textContent('#apps [data-apps-list]'))!, /No app is connected/);
    await p.focus('#apps-name');
    await p.keyboard.type('Live Captions');
    await p.keyboard.press('Enter');
    await p.waitForFunction(() => /Choose what the app may do/.test(document.querySelector('#apps .msg')!.textContent!));
    await p.keyboard.press('Tab');
    await p.keyboard.press('Space'); // Listen
    await p.keyboard.press('Tab');
    await p.keyboard.press('Tab');
    await p.keyboard.press('Space'); // AI worker
    await p.keyboard.press('Tab');
    await p.keyboard.press('Enter');
    const key = (await p.textContent('#apps .apps-key'))!;
    assert.match(key, /^ksk_[a-z0-9]{10}_[\w-]{43}$/);
    assert.equal(await p.evaluate(() => document.activeElement!.textContent), 'Copy');
    await p.keyboard.press('Enter');
    await p.waitForFunction(() => document.querySelector('#apps .apps-new .row button')!.textContent === 'Copied');
    assert.equal(await p.evaluate(() => navigator.clipboard.readText()), key);
    const s = (await (await status(key)).json()) as any;
    assert.deepEqual(s.permissions, ['listen', 'worker']);
    await p.click('#apps [data-act=done]');
    assert.ok(!(await p.content()).includes(key), 'gone from the page');
    await p.reload();
    await p.waitForSelector('#apps [data-app]');
    const row = (await p.textContent('#apps [data-app]'))!;
    assert.match(row, /Live Captions/);
    assert.match(row, /Listen, AI worker/);
    assert.match(row, /Last used/);
    assert.ok(!(await p.content()).includes(key));
  });

  test('Classic and the OS view, light and dark, desktop and phone width: readable, nothing sticks out', async () => {
    const views: [string, (x: Page) => Promise<void>][] = [
      ['classic', async (x) => {
        await x.goto(`${k.base}/setup${AT}`);
      }],
      ['osview', async (x) => {
        await x.goto(`${k.base}/universe`);
        await x.waitForSelector('#kriya textarea', { state: 'attached' });
        await x.evaluate(async (h) => {
          const open = document.querySelector<HTMLElement>('#set') ?? [...document.querySelectorAll<HTMLElement>('button')].find((b) => /^Settings$/.test((b.getAttribute('aria-label') ?? b.textContent ?? '').trim()));
          open!.click();
          for (let i = 0; i < 200 && !document.querySelector('.oset #app[data-page]'); i++) await new Promise((r) => setTimeout(r, 50));
          (await import('/ui/one/place.js' as any)).place.hash = h;
        }, AT);
      }],
    ];
    for (const [w, h, size] of [[1440, 900, 'desktop'], [390, 844, 'phone']] as const) {
      for (const [name, go] of views) {
        const x = await k.ctx.newPage();
        x.on('pageerror', (e) => k.errors.push(`${name} ${size}: ${e.message}`));
        await x.setViewportSize({ width: w, height: h });
        await go(x);
        await x.waitForSelector('#apps [data-app]');
        await x.fill('#apps-name', `Notes ${name} ${size}`);
        await x.check('#apps input[value=speak]');
        await x.click('#apps form button[type=submit]');
        await x.waitForSelector('#apps .apps-key');
        const secret = (await x.textContent('#apps .apps-key'))!;
        for (const mode of ['light', 'dark'] as const) {
          await x.evaluate((m) => (window as any).TSKit.setMode(m), mode);
          await x.waitForTimeout(300);
          const seen = await x.evaluate(() => {
            const rgb = (c: string) => c.match(/[\d.]+/g)!.map(Number);
            const lum = (c: number[]) => [0.2126, 0.7152, 0.0722].reduce((s, f, i) => s + f * ((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))(c[i]! / 255), 0);
            const back = (e: Element | null): number[] => {
              for (; e; e = e.parentElement) {
                const c = rgb(getComputedStyle(e).backgroundColor);
                if ((c[3] ?? 1) > 0.95) return c;
              }
              return [255, 255, 255];
            };
            const card = document.querySelector<HTMLElement>('#apps')!;
            const box = card.getBoundingClientRect();
            const low: string[] = [];
            const wide: string[] = [];
            for (const e of card.querySelectorAll<HTMLElement>('h2,h3,p,b,span,label,legend,code,button')) {
              if (!e.textContent!.trim() || !e.offsetParent) continue;
              const [a, b] = [lum(rgb(getComputedStyle(e).color)), lum(back(e))];
              const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
              if (ratio < 4.5) low.push(`${e.tagName} "${e.textContent!.trim().slice(0, 30)}" ${ratio.toFixed(1)}`);
              const r = e.getBoundingClientRect();
              if (r.right > box.right + 1 || r.left < box.left - 1) wide.push(e.tagName + e.textContent!.slice(0, 20));
            }
            return { low, wide, screen: box.right <= innerWidth + 1 };
          });
          assert.deepEqual(seen, { low: [], wide: [], screen: true }, `${name} ${size} ${mode}`);
          if (SHOTS) {
            // The picture shows a made-up key.
            await x.evaluate(() => (document.querySelector('#apps .apps-key')!.textContent = `ksk_example000_${'x'.repeat(43)}`));
            await x.locator(size === 'phone' ? '#apps .apps-new' : '#apps').scrollIntoViewIfNeeded();
            await x.screenshot({ path: path.join(SHOTS, `connected-apps-${name}-${size}-${mode}.png`) });
          }
        }
        assert.equal((await status(secret)).status, 200);
        await x.close();
      }
    }
    assert.deepEqual(k.errors, []);
  });

  test('Remove asks first, then the key is dead', async () => {
    await p.reload();
    await p.waitForSelector('#apps [data-app]');
    const n = await p.locator('#apps [data-app]').count();
    await p.locator('#apps [data-act=remove]').first().click();
    const d = p.locator('dialog[open]');
    await d.waitFor();
    assert.match((await d.textContent())!, /Remove Live Captions\?/);
    await p.keyboard.press('Escape');
    await d.waitFor({ state: 'detached' }).catch(() => {});
    assert.equal(await p.locator('#apps [data-app]').count(), n);
    await p.locator('#apps [data-act=remove]').first().click();
    await p.locator('dialog[open] button', { hasText: 'Remove' }).click();
    await p.waitForFunction((c) => document.querySelectorAll('#apps [data-app]').length === c, n - 1);
    assert.ok(!(await p.locator('#apps [data-app] b').allTextContents()).includes('Live Captions'));
  });
});
