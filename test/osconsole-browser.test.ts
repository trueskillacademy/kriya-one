import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { launchChromium } from './fixtures.ts';
import { fakeDesk } from './universe-fake.ts';
import { kriyaOne } from './universe-one.ts';

// OSCONSOLE1: the state's word and the eye after it are one button in Kriya's window; it opens AI Workforce at Kriya's own
// row, always first: its last steps and its screen, only to look at. OSCONSOLE_SHOTS=<folder>: pictures, light and dark.

const SHOTS = process.env.OSCONSOLE_SHOTS;
const both = async (p: Page, name: string) => {
  if (!SHOTS) return;
  for (const colorScheme of ['light', 'dark'] as const) {
    await p.emulateMedia({ colorScheme });
    await p.waitForTimeout(250);
    await p.screenshot({ path: `${SHOTS}/${name}-${colorScheme}.png` });
  }
  await p.emulateMedia({ colorScheme: 'light' });
};
const until = async (f: () => unknown, what: string, ms = 10_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 40))) if (await Promise.resolve(f()).catch(() => false)) return;
  assert.fail(`never: ${what}`);
};

describe('The state and its eye, in every form of Kriya’s window', () => {
  let browser: Browser;
  let d: Awaited<ReturnType<typeof fakeDesk>>;
  before(async () => void ([d, browser] = await Promise.all([fakeDesk(async () => 'Done.'), launchChromium({ mic: true })])));
  after(async () => {
    await browser?.close().catch(() => {});
    await d?.close();
  });
  const WORDS = ['Ready', 'Working', 'Thinking', 'Listening', 'Speaking', 'Recording', 'Muted', 'No connection', 'Compacting…', 'Switching model…', 'Opening the microphone', 'Calibrating background noise…'];
  const open = async (phone: boolean, width = phone ? 390 : 1280) => {
    const ctx = await browser.newContext({ viewport: { width, height: 800 }, hasTouch: phone, reducedMotion: 'reduce', permissions: ['microphone'] });
    const p = await ctx.newPage();
    await p.goto(`${d.base}/kriya-stub${phone ? '?phone' : ''}`);
    await p.locator('.k-talk .k-see b', { hasText: 'Ready' }).waitFor();
    return p;
  };
  /** The line with one word in it, as it is laid out: the window's width, and whether the word and the eye are whole. */
  const lay = (p: Page, word: string) => p.evaluate((t) => {
    const w = document.querySelector<HTMLElement>('#kriya')!;
    const line = w.querySelector<HTMLElement>('.k-talk')!;
    const see = line.querySelector<HTMLElement>('.k-see')!;
    const b = see.querySelector('b')!;
    const [was, long] = [b.textContent!, line.hasAttribute('data-long')];
    b.textContent = t;
    line.toggleAttribute('data-long', t.length > 9);
    line.toggleAttribute('data-cal', t.startsWith('Calibrating')); // measuring has the line to itself
    const eye = see.querySelector('svg')!.getBoundingClientRect();
    const r = { window: w.getBoundingClientRect().width, high: line.getBoundingClientRect().height, whole: b.scrollWidth <= b.clientWidth, over: line.scrollWidth - line.clientWidth, eye: eye.right <= line.getBoundingClientRect().right && eye.width >= 13, after: Math.round(eye.left - b.getBoundingClientRect().right) };
    b.textContent = was;
    line.toggleAttribute('data-long', long);
    line.removeAttribute('data-cal');
    return r;
  }, word);

  test('no form is wider than it was, and no word is cut: the rest of the line gives way', async () => {
    const p = await open(false);
    for (const [form, width] of [['left', 348], ['right', 348], ['float', 314], ['full', 1280]] as const) {
      await p.click(form === 'full' ? '.k-full-btn' : `button[data-form="${form}"]`);
      await p.locator(`#kriya[data-form="${form}"]`).waitFor();
      const high = (await lay(p, 'Ready')).high;
      for (const w of WORDS) {
        const r = await lay(p, w);
        assert.equal(r.window, width, `${form}, ${w}`);
        assert.ok(r.whole && r.eye && r.over <= 0 && r.high === high && r.after >= 0 && r.after <= 4, `${form}, ${w}: ${JSON.stringify(r)}`);
      }
    }
    await p.context().close();
    for (const width of [320, 390]) {
      const m = await open(true, width);
      for (const w of WORDS) {
        const r = await lay(m, w);
        assert.ok(r.window === width && r.whole && r.eye && r.over <= 0, `phone ${width}, ${w}: ${JSON.stringify(r)}`);
      }
      await m.context().close();
    }
  });

  test('one button, by mouse and by keyboard, with its name; the icon alone gets nothing, its box has it', async () => {
    const p = await open(false);
    const got = () => p.evaluate(() => (window as any).desk.got.filter((x: any) => x[1] === 'workforce'));
    const see = p.getByRole('button', { name: 'Ready. Show what Kriya is doing' });
    assert.equal(await see.count(), 1);
    await see.locator('svg').click();
    await see.locator('b').click();
    await see.focus();
    await p.keyboard.press('Enter');
    assert.deepEqual(await got(), Array(3).fill(['open', 'workforce', { tab: 'kriya' }]));
    // What a screen reader is told by itself is the state, not the button.
    assert.match((await p.locator('.k-talk [role="status"]').textContent())!, /^Ready/);
    assert.equal(await p.locator('.k-talk [role="status"] button').count(), 0);
    await p.click('button[data-form="mini"]');
    assert.equal(await p.locator('.k-see:visible').count(), 0, 'only the icon: no word, no eye');
    await p.click('.k-mini > .k-orb');
    await p.locator('.k-bub .k-see').click();
    assert.equal((await got()).length, 4);
    assert.equal((await p.locator('.k-bub').boundingBox())!.width, 300);
    await p.context().close();
  });

  test('on the phone a finger hits 44 px, and the line is as high as before', async () => {
    const p = await open(true);
    const b = (await p.locator('.k-see').boundingBox())!;
    const hits = (dy: number) => p.evaluate(([x, y]) => !!document.elementFromPoint(x!, y!)?.closest('.k-see'), [b.x + b.width / 2, b.y + dy]);
    assert.ok(await hits(0) && await hits(43), 'from its top, 44 px');
    assert.ok(b.width >= 44);
    assert.ok((await p.locator('.k-talk').boundingBox())!.height <= 29);
    await p.touchscreen.tap(b.x + b.width / 2, b.y + 38);
    assert.deepEqual(await p.evaluate(() => (window as any).desk.got.at(-1)), ['open', 'workforce', { tab: 'kriya' }]);
    await p.context().close();
  });
});

describe('Kriya’s own row in AI Workforce', () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  before(async () => void (k = await kriyaOne({ fresh: true, engine: true })));
  after(async () => void (await k?.close()));

  test('from the word to its last steps and its screen while it works; the same screen as Classic; nothing to stop or type', async () => {
    const p = await k.page('/universe');
    await p.locator('#kriya .k-talk .k-see b', { hasText: 'Ready' }).waitFor();
    await p.locator('#kriya .k-talk .k-see').click();
    const w = p.locator('#win-workforce');
    await w.locator('.w-head h2', { hasText: /^Kriya$/ }).waitFor();
    assert.equal(await w.locator('.w-row').first().locator('b').textContent(), 'Kriya', 'first, above the workers');
    assert.equal(await w.locator('.w-row[aria-current]').getAttribute('data-id'), 'kriya');
    await w.locator('.w-job', { hasText: /Nothing (to do|is running) right now/ }).waitFor(); // on a slow computer it comes a moment after “Ready”
    await both(p, 'desk-ready');
    await p.fill('#kriya > .k-ask textarea', 'Show me your steps');
    await p.press('#kriya > .k-ask textarea', 'Enter');
    await w.locator('.w-steps li').first().waitFor();
    await w.locator('.w-row').first().locator('small', { hasText: /photos of the garden/ }).waitFor();
    await p.locator('#kriya .k-talk .k-see[aria-label$=". Show what Kriya is doing"]', { hasNotText: 'Ready' }).waitFor();
    await w.locator('.w-job', { hasText: 'Your last request: “Show me your steps”' }).waitFor();
    await until(async () => (await w.locator('.w-screen .term').innerText()).trim().length > 3, 'its screen');
    const screen = (await p.evaluate(async () => (await (await fetch('/api/master/screen')).json()).screen)) as string;
    const line = screen.split('\n').map((x) => x.trim()).find((x) => x.length > 8)!;
    await until(async () => (await w.locator('.w-screen .term').innerText()).includes(line), `Classic’s own source: ${line}`);
    assert.match(await w.locator('.w-job small').innerText(), /Only to look at\. You talk to Kriya in its own window\./);
    assert.equal(await w.locator('.w-main button:not(.k-follow-pill)').count(), 0, 'no Stop, nothing to press')
    assert.deepEqual(await w.locator('.w-screen .term').evaluate((t) => { const c = getComputedStyle(t); return [c.backgroundColor, /mono/i.test(c.fontFamily)]; }), ['rgb(11, 16, 34)', true], 'a screen: dark, every letter as wide as the next');
    assert.equal(await w.locator('input, textarea').count(), 0);
    await w.locator('.w-steps .now', { hasText: 'Record the release hold' }).waitFor();
    assert.equal(await w.locator('.w-steps li').count(), 3);
    assert.match(await w.locator('.w-steps li').first().locator('small').innerText(), /^Today \d\d:\d\d$/);
    await both(p, 'desk-steps');
    await w.locator('.w-job', { hasText: 'Below is what it did last' }).waitFor();
    // The keyboard: the rows are buttons; from a worker back to Kriya.
    await w.locator('.w-row', { hasText: 'Tax research' }).focus();
    await p.keyboard.press('Enter');
    await w.locator('.w-head button', { hasText: /^Stop$/ }).waitFor();
    await w.locator('.w-row').first().focus();
    await p.keyboard.press('Enter');
    await w.locator('.w-head h2', { hasText: /^Kriya$/ }).waitFor();
    assert.equal(await w.locator('.w-head button').count(), 0);
    assert.equal(await w.locator('.w-screen').isVisible(), true);
    assert.deepEqual(k.errors, []);
    await p.close();
  });

  test('who may not see the console in Classic may not see it here: the same address, the same check', async () => {
    const r = await fetch(`${k.base}/api/master/screen`, { redirect: 'manual' });
    assert.ok([302, 401, 403].includes(r.status), String(r.status));
  });
});

describe('Kriya’s own row when no AI is signed in', () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  before(async () => void (k = await kriyaOne()));
  after(async () => void (await k?.close()));
  test('a plain sentence, no empty black box; the first worker is still what the dock opens', async () => {
    const p = await k.page('/universe');
    await p.click('.dock [data-id="workforce"]');
    await p.locator('#win-workforce .w-head h2', { hasText: 'Build the site' }).waitFor();
    await p.locator('#win-workforce .w-row').first().click();
    await p.locator('#win-workforce .w-job', { hasText: /No AI is signed in|Nothing is running right now/ }).waitFor();
    assert.equal(await p.locator('#win-workforce .w-screen').isVisible(), false);
    await both(p, 'desk-nothing');
    await p.close();
  });

  test('no AI signed in: says so in words; on the phone the word leads there too, and back to the list', async () => {
    await k.ctx.route('**/api/state', async (r) => {
      const s = await (await r.fetch()).json();
      await r.fulfill({ json: { ...s, master: { ...s.master, status: 'stopped', problem: 'No AI engine is signed in', problemHref: '/setup' } } });
    });
    const p = await k.ctx.newPage();
    await p.setViewportSize({ width: 390, height: 844 });
    await p.goto(`${k.base}/universe`);
    await p.locator('[data-tab-to="kriya"]').click();
    await p.locator('#conv .k-talk .k-see').click();
    await p.locator('#win-workforce .w-job', { hasText: 'No AI is signed in, so Kriya can’t work yet.' }).waitFor();
    assert.equal(await p.locator('#win-workforce .w-screen').isVisible(), false);
    await both(p, 'phone-no-ai');
    await p.locator('#win-workforce .osp-back').click();
    assert.equal(await p.locator('#win-workforce .w-row').first().locator('b').textContent(), 'Kriya');
    await both(p, 'phone-list');
    await p.close();
  });
});
