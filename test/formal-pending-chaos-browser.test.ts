// NAT-FV1 Layer 3: the pending-chaos explorer. A real Chromium on a fresh Kriya Native (no password yet) clicks every
// visible control of /setup in a seeded random order: the ◐ theme flip (also twice at once), the password eyes, the
// window coming back to the front (focus, visibilitychange),
// inputs (with mismatched and too-short passwords: never a valid one, so the server stays pending), reloads, typed
// navigations (/, /login, /setup, /settings), the OS light/dark switch, TSKit.setMode, and concurrent clicks. After every
// step the universal invariants hold:
//   I1 NoRedirectLoop        ≤ 2 navigations the user did not make, and none at all while the page sits idle
//   I2 No401WhilePending     no 401 answer while the server is pending (GET /api/one/status says so)
//   I3 NoJunkText            no "null", "undefined", "NaN" or "[object Object]" on the page
//   I4 NoErrors              no page error, no console error (a 4xx the page expects aside: 400, 403, 409), no 5xx
//   I5 BoundedRequests       ≤ 20 /api/ requests in any second, ≤ 3 identical failing ones in 10 s, none while idle
//   I6 Live                  a visible control to use or a visible message, within 10 s of every step
//   I7 IdleCpu               the renderer's busy time stays under 50 % while the page sits idle
// Each seed ends with F7 in the browser: two tabs submit a valid first-run password at the same moment; exactly one
// wins, the other says why. A failure prints the seed and the step log (replay: KRIYA_CHAOS_SEED=<seed>).
// KRIYA_CHAOS_SEEDS (default 3) × KRIYA_CHAOS_STEPS (default 30).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { startNative, type NativeServer } from './formal-helpers.ts';

function resolveChromium(): string {
  if (process.env.CHROMIUM_PATH && fs.existsSync(process.env.CHROMIUM_PATH)) return process.env.CHROMIUM_PATH;
  const cacheDir = path.join(os.homedir(), '.cache', 'ms-playwright');
  try {
    for (const d of fs.readdirSync(cacheDir).filter((x) => /^chromium-\d+$/.test(x)).sort().reverse()) {
      for (const rel of ['chrome-linux64/chrome', 'chrome-linux-arm64/chrome', 'chrome-linux/chrome', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium', 'chrome-win/chrome.exe']) {
        const p = path.join(cacheDir, d, rel);
        if (fs.existsSync(p)) return p;
      }
    }
  } catch {}
  return '';
}
const CHROME = resolveChromium();
const SEEDS = process.env.KRIYA_CHAOS_SEED ? [Number(process.env.KRIYA_CHAOS_SEED)] : Array.from({ length: Number(process.env.KRIYA_CHAOS_SEEDS || 3) }, (_, i) => 1009 + i * 7919);
const STEPS = Number(process.env.KRIYA_CHAOS_STEPS || 30);
const ALLOWED_4XX = new Set([400, 403, 409]);
const JUNK = /\b(null|undefined|NaN)\b|\[object Object\]/;

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Net = { t: number; method: string; path: string; status: number };

class Watch {
  navs = 0;
  errors: string[] = [];
  net: Net[] = [];
  constructor(page: Page, base: string) {
    page.on('framenavigated', (f) => {
      if (f === page.mainFrame()) this.navs++;
    });
    page.on('pageerror', (e) => this.errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() !== 'error') return;
      const t = m.text();
      const st = t.match(/status of (\d{3})/);
      if (st && ALLOWED_4XX.has(Number(st[1]))) return; // Chromium logs an expected 4xx as a console error
      this.errors.push(`console: ${t}`);
    });
    page.on('response', (r) => {
      const u = new URL(r.url());
      if (!u.href.startsWith(base)) return;
      this.net.push({ t: Date.now(), method: r.request().method(), path: u.pathname, status: r.status() });
    });
  }
}

async function settle(page: Page, ms = 350) {
  await page.waitForLoadState('domcontentloaded').catch(() => {});
  await page.waitForTimeout(ms);
}

describe('NAT-FV1 pending-chaos explorer (Playwright, a real native server with no password yet)', { skip: !CHROME ? 'no Chromium found' : false }, () => {
  let browser: Browser | null = null;
  const servers: NativeServer[] = [];
  after(async () => {
    await browser?.close().catch(() => {});
    for (const s of servers) await s.stop();
  });

  for (const seed of SEEDS) {
    test(`seed ${seed}: ${STEPS} random steps on /setup, then two tabs claim the first run at once; I1–I7 after every step`, { timeout: 300_000 }, async () => {
      const srv = await startNative();
      servers.push(srv);
      const { chromium } = await import('playwright-core');
      browser ??= await chromium.launch({ executablePath: CHROME });
      const ctx = await browser.newContext({ viewport: { width: 1180, height: 860 }, colorScheme: 'light' });
      ctx.on('page', (p) => {
        if (p.url() !== 'about:blank' && !p.url().startsWith(srv.base)) void p.close();
      });
      const page = await ctx.newPage();
      const w = new Watch(page, srv.base);
      const cdp = await ctx.newCDPSession(page);
      await cdp.send('Performance.enable');
      const rand = rng(seed);
      const pick = <T,>(xs: T[]): T => xs[Math.floor(rand() * xs.length)];
      const log: string[] = [];
      const fail = (msg: string) => assert.fail(`${msg}\n  seed ${seed}, steps:\n    ${log.join('\n    ')}`);
      const pendingNow = async () => ((await (await fetch(`${srv.base}/api/one/status`, { headers: { connection: 'close' } })).json()) as { pending: boolean }).pending;

      async function check(label: string, userNavs: number, navsBefore: number, netBefore: number) {
        // I1: navigations this step beyond the user's own
        const auto = w.navs - navsBefore - userNavs;
        if (auto > 2) fail(`I1 NoRedirectLoop: ${auto} navigations nobody asked for after ${label}`);
        // I2
        const pending = await pendingNow();
        const got401 = w.net.slice(netBefore).filter((n) => n.status === 401);
        if (pending && got401.length) fail(`I2 No401WhilePending: ${got401.map((n) => `${n.method} ${n.path}`).join(', ')} after ${label}`);
        // I3, I6 (the page may be mid-navigation: one retry)
        let text = '';
        let live = false;
        for (let i = 0; i < 40; i++) {
          try {
            ({ text, live } = await page.evaluate(() => {
              const visible = (el: Element) => !!(el as HTMLElement).offsetParent || getComputedStyle(el).position === 'fixed';
              const controls = [...document.querySelectorAll('button, input, a[href], select, textarea')].filter((el) => visible(el) && !(el as HTMLButtonElement).disabled);
              const msg = [...document.querySelectorAll('.msg, [role=status], [role=alert], h1, h2')].some((el) => visible(el) && (el.textContent ?? '').trim());
              return { text: document.body?.innerText ?? '', live: controls.length > 0 || msg };
            }));
            if (live) break;
          } catch {}
          await page.waitForTimeout(250);
        }
        if (!live) fail(`I6 Live: nothing to use or read on ${page.url()} after ${label}`);
        const junk = text.match(JUNK);
        if (junk) fail(`I3 NoJunkText: "${junk[0]}" on the page after ${label}: …${text.slice(Math.max(0, (junk.index ?? 0) - 60), (junk.index ?? 0) + 60)}…`);
        // I4
        if (w.errors.length) fail(`I4 NoErrors after ${label}: ${w.errors.join(' | ')}`);
        const bad = w.net.slice(netBefore).filter((n) => n.status >= 500 || (n.status >= 400 && !ALLOWED_4XX.has(n.status) && !(n.status === 404 && /favicon|\.map$/.test(n.path))));
        if (bad.length) fail(`I4 NoErrors: ${bad.map((n) => `${n.status} ${n.method} ${n.path}`).join(', ')} after ${label}`);
        // I5
        const api = w.net.filter((n) => n.path.startsWith('/api/'));
        for (let i = 0; i < api.length; i++) {
          const inSec = api.filter((n) => n.t >= api[i].t && n.t < api[i].t + 1000).length;
          if (inSec > 20) fail(`I5 BoundedRequests: ${inSec} /api/ requests in one second (from ${api[i].path}) after ${label}`);
          if (api[i].status >= 400) {
            const same = api.filter((n) => n.status === api[i].status && n.path === api[i].path && n.method === api[i].method && n.t >= api[i].t && n.t < api[i].t + 10_000).length;
            if (same > 3) fail(`I5 BoundedRequests: ${same} × ${api[i].status} ${api[i].method} ${api[i].path} within 10 s after ${label}`);
          }
        }
      }

      async function idle(label: string) {
        // I1 + I5 + I7 while nobody touches the page: no navigation, no failing /api/ call, under half a CPU.
        const navs = w.navs;
        const net = w.net.length;
        const m0 = (await cdp.send('Performance.getMetrics')).metrics.find((x) => x.name === 'TaskDuration')?.value ?? 0;
        const t0 = Date.now();
        await page.waitForTimeout(2000);
        const m1 = (await cdp.send('Performance.getMetrics')).metrics.find((x) => x.name === 'TaskDuration')?.value ?? 0;
        const busy = (m1 - m0) / ((Date.now() - t0) / 1000);
        if (w.navs !== navs) fail(`I1 NoRedirectLoop: the page navigated ${w.navs - navs}× by itself while idle after ${label}`);
        const failing = w.net.slice(net).filter((n) => n.path.startsWith('/api/') && n.status >= 400);
        if (failing.length) fail(`I5 BoundedRequests: failing /api/ calls while idle after ${label}: ${failing.map((n) => `${n.status} ${n.path}`).join(', ')}`);
        if (busy > 0.5) fail(`I7 IdleCpu: the renderer was busy ${(busy * 100).toFixed(0)} % while idle after ${label}`);
      }

      await page.goto(`${srv.base}/setup`, { waitUntil: 'networkidle' });
      await page.waitForSelector('form input[type=password]');
      log.push('goto /setup');
      await check('the first load', 1, 0, 0);
      await idle('the first load');

      const actions: Array<[number, () => Promise<number>]> = [
        // [weight, act → the navigations the user made]
        [5, async () => (log.push('click ◐'), await page.click('#theme'), 0)],
        [2, async () => (log.push('double-click ◐ at once'), await Promise.all([page.click('#theme'), page.click('#theme')]), 0)],
        [2, async () => (log.push('reload'), await page.reload({ waitUntil: 'domcontentloaded' }), 1)],
        [2, async () => {
          const to = pick(['/setup', '/login', '/', '/settings', '/setup?code=ABCD-EFGH']);
          log.push(`goto ${to}`);
          await page.goto(`${srv.base}${to}`, { waitUntil: 'domcontentloaded' });
          return 1;
        }],
        [1, async () => {
          const scheme = pick(['dark', 'light'] as const);
          log.push(`OS ${scheme}`);
          await page.emulateMedia({ colorScheme: scheme });
          return 0;
        }],
        [2, async () => {
          // The app window comes back to the front / the tab is picked again (headless Chromium fires neither).
          log.push('window shown again (focus + visibilitychange)');
          await page.evaluate(() => {
            window.dispatchEvent(new Event('focus'));
            document.dispatchEvent(new Event('visibilitychange'));
          });
          return 0;
        }],
        [2, async () => {
          const mode = pick(['system', 'light', 'dark', 'hc-light', 'hc-dark']);
          log.push(`TSKit.setMode(${mode})`);
          await page.evaluate((m) => (window as any).TSKit?.setMode(m), mode);
          return 0;
        }],
        [3, async () => {
          // A bad password: mismatched, or too short (the form's own check stops it), then submit.
          const pws = await page.$$('form input[type=password], form input[name=password], form input[name=password2]');
          if (pws.length < 2) return (log.push('bad password: no form here'), 0);
          const short = rand() < 0.5;
          const a = short ? 'abc' : `wrong-pass-${Math.floor(rand() * 1e6)}`;
          const b = short ? 'abc' : `other-pass-${Math.floor(rand() * 1e6)}`;
          log.push(`bad password (${short ? 'too short' : 'mismatched'}) + submit`);
          await pws[0].fill(a).catch(() => {});
          await pws[1].fill(b).catch(() => {});
          await page.click('form button[type=submit]').catch(() => {});
          return 0;
        }],
        [6, async () => {
          // Any visible control: a click (inputs get garbage that is never a valid matching password pair).
          const els = await page.$$('button, a[href], [role=button], input, select, [data-act]');
          const vis: typeof els = [];
          for (const e of els) if (await e.isVisible().catch(() => false)) vis.push(e);
          if (!vis.length) return (log.push('click: nothing visible'), 0);
          const el = pick(vis);
          const desc = await el.evaluate((x) => `${x.tagName.toLowerCase()}${x.id ? `#${x.id}` : ''}${x.getAttribute('type') ? `[type=${x.getAttribute('type')}]` : ''} "${(x.getAttribute('aria-label') || x.textContent || '').trim().slice(0, 24)}"`).catch(() => '?');
          const tag = await el.evaluate((x) => x.tagName.toLowerCase()).catch(() => '');
          const type = await el.getAttribute('type').catch(() => '');
          if (tag === 'input' && type !== 'checkbox' && type !== 'radio' && type !== 'submit' && type !== 'button') {
            const v = pick(['', 'x', '        ', 'ABCD-EFGH', '<b>hi</b>', '1234567', `${'é'.repeat(9)}`]);
            log.push(`fill ${desc} = ${JSON.stringify(v)}`);
            await el.fill(v).catch(() => {});
            return 0;
          }
          const href = tag === 'a' ? await el.getAttribute('href').catch(() => '') : '';
          log.push(`click ${desc}`);
          const navs = w.navs;
          await el.click({ timeout: 2000 }).catch(() => {});
          await settle(page, 200);
          return href && !href.startsWith('#') && w.navs > navs ? 1 : 0;
        }],
      ];
      const total = actions.reduce((s, [wt]) => s + wt, 0);

      for (let step = 1; step <= STEPS; step++) {
        const navs = w.navs;
        const net = w.net.length;
        let r = rand() * total;
        const act = actions.find(([wt]) => (r -= wt) < 0)![1];
        const userNavs = await act();
        await settle(page);
        await check(`step ${step} (${log[log.length - 1]})`, userNavs, navs, net);
        if (step % 6 === 0 || step === STEPS) await idle(`step ${step}`);
      }
      assert.equal(await pendingNow(), true, 'the explorer never set a password (still pending)');

      // F7 in the browser: two tabs, a valid password each, submitted at the same moment.
      const tabs = [page, await ctx.newPage()];
      const w2 = new Watch(tabs[1], srv.base);
      await Promise.all(tabs.map((t) => t.goto(`${srv.base}/setup`, { waitUntil: 'networkidle' })));
      for (const [i, t] of tabs.entries()) {
        await t.waitForSelector('form input[type=password]');
        const pws = await t.$$('form input[type=password]');
        await pws[0].fill(`chaos-pass-${i}-ok`);
        await pws[1].fill(`chaos-pass-${i}-ok`);
      }
      log.push('two tabs: submit a valid password at once');
      const posts = () => [...w.net, ...w2.net].filter((n) => n.path === '/api/one/setup/password' && n.method === 'POST');
      await Promise.all(tabs.map((t) => t.click('form button[type=submit]')));
      for (let i = 0; i < 100 && posts().length < 2; i++) await tabs[0].waitForTimeout(100);
      await tabs[0].waitForTimeout(1500);
      const answers = posts().map((n) => n.status);
      assert.equal(answers.length, 2, `both tabs posted (${answers})`);
      assert.equal(answers.filter((s) => s === 200).length, 1, `F7: exactly one first-run password wins (${answers})`);
      assert.equal(await pendingNow(), false, 'the password is set');
      // The tab that lost says why (and stays: no navigation loop either).
      const lostTab = w.net.some((n) => n.path === '/api/one/setup/password' && n.status !== 200) ? tabs[0] : tabs[1];
      const said = await lostTab.locator('.msg.err, .msg').filter({ hasText: /./ }).first().textContent({ timeout: 5000 }).catch(() => '');
      assert.match(said ?? '', /password|setting|moment/i, `the losing tab shows why (${JSON.stringify(said)})`);
      for (const e of [...w.errors, ...w2.errors]) fail(`I4 NoErrors after the two-tab claim: ${e}`);
      await ctx.close();
    });
  }
});
