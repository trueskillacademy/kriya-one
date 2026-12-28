import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { kriyaOne } from './universe-one.ts';

// The chat of Kriya's window in the OS view against a whole throwaway Kriya with a scripted Claude Code: what Classic has,
// is here, with the same data. CHAT_SHOTS=<folder>: a picture for each point, at phone and desktop size, light and dark.

const SHOTS = process.env.CHAT_SHOTS;

/** phone: on a phone, else on a computer. Two files, so that they run side by side (kriyachat-phone-browser, kriyachat-desk-browser). */
export function chatCases(phone: boolean) {
  describe(`Kriya’s chat in the OS view, ${phone ? 'on a phone' : 'on a computer'}`, () => {
    let k: Awaited<ReturnType<typeof kriyaOne>>;
    let p: Page;
    const at = phone ? '#conv' : '#kriya';
    const $ = (s: string) => p.locator(`${at} ${s}`).first();
    const say = async (t: string) => (await $('textarea').fill(t), await $('textarea').press('Enter'));
    const open = async () => {
      await p.goto(`${k.base}/universe`);
      if (phone) await p.click('[data-tab-to="kriya"]');
      await $('textarea').waitFor();
      if (!phone) await p.click('button[data-form="right"]');
      await p.waitForFunction((a) => !document.querySelector<HTMLElement>(`${a} #one-engine`)?.hidden, at);
    };
    const idle = () => $('.k-ask .stop').waitFor({ state: 'hidden', timeout: 10_000 });
    const state = async () => (await (await k.ctx.request.get(`${k.base}/api/state`)).json()) as any;
    /** Kriya itself says so (a predicate of waitForFunction that is async is always true). */
    const until = async (f: (s: any) => unknown, what: string, ms = 10_000) => {
      for (const end = Date.now() + ms; Date.now() < end; await p.waitForTimeout(80)) if (f(await state())) return;
      assert.fail(`never: ${what}`);
    };
    const quiet = () => until((s) => s.master.status === 'idle', 'Kriya is idle');
    const shot = async (name: string) => {
      if (!SHOTS) return;
      for (const theme of ['light', 'dark']) {
        await p.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
        await p.waitForTimeout(80);
        await p.screenshot({ path: `${SHOTS}/${phone ? 'phone' : 'desktop'}-${name}-${theme}.png` });
      }
      await p.evaluate(() => (document.documentElement.dataset.theme = 'light'));
    };
    before(async () => {
      k = await kriyaOne({ on: true, testApps: false, engine: true });
      p = await k.ctx.newPage();
      p.on('pageerror', (e) => k.errors.push(e.message));
      await p.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1440, height: 900 });
      await open();
    });
    after(async () => void (await k?.close()));
    afterEach(async (t: any) => {
      if (!process.env.CHAT_TRACE) return;
      const s = await state();
      console.log('TRACE', t.name.slice(0, 30), s.master.status, s.master.op, JSON.stringify(s.chat.slice(-6).map((m: any) => [m.role, m.text.slice(0, 40)])));
    });
    // Each case begins with the chat in front, whatever the one before left.
    beforeEach(async () => {
      await p.keyboard.press('Escape');
      if (phone && !(await $('textarea').isVisible())) await p.click('[data-tab-to="kriya"]');
    });

    test('one slim row and one thin line above the conversation; no suggestions', async () => {
      const top = await $('.k-log').evaluate((l, a) => l.getBoundingClientRect().top - document.querySelector(a)!.getBoundingClientRect().top, at);
      assert.ok(top <= 78, `the conversation begins ${top} px down`);
      assert.ok((await $('.k-talk').boundingBox())!.height <= 30);
      assert.match((await $('.k-word').textContent())!, /^Ready/);
      if (phone) assert.ok((await $('.k-log').boundingBox())!.height + ((await $('.kw-ws').boundingBox())?.height ?? 0) >= 620, 'it was 490; the strip of workers may take its row of it');
      assert.equal(await p.locator('.k-try').count(), 0);
      assert.doesNotMatch(await p.locator(at).innerText(), /For example|Open a new table|What did you do today/);
      await shot('06-one-line');
    });

    test('small text on a phone, 16 px where one types, 44 px for a finger', { skip: !phone }, async () => {
      await say('think 0 about size');
      await $('.k-kri').waitFor({ timeout: 10_000 });
      const px = (s: string) => $(s).evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
      assert.deepEqual([await px('.k-kri'), await px('.k-you'), await px('textarea')], [14, 14, 16]);
      for (const s of ['.k-clip', '.k-send', '[data-tool="compact"]', '[data-tool="clear"]', '.k-gear', '#one-engine']) {
        const b = (await $(s).boundingBox())!;
        assert.ok(b.height >= 44 && b.width >= 44, `${s} ${b.width}x${b.height}`);
      }
      await idle();
      await shot('08-text');
    });

    test('the model, the effort and the way to the engine setting, in one menu', async () => {
      assert.match((await $('#one-engine').textContent())!, /Opus/);
      await $('#one-engine').click(); // one press, on a phone too
      const menu = p.locator('.model-menu');
      await menu.waitFor();
      const b = (await menu.boundingBox())!;
      const v = p.viewportSize()!;
      assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.width <= v.width && b.y + b.height <= v.height, JSON.stringify(b));
      await shot('01-model-effort-engine');
      await menu.locator('[data-effort="high"]').click();
      const master = async (f: (m: any) => boolean, what: string) => {
        for (let i = 0; i < 100; i++, await p.waitForTimeout(100)) if (f((await state()).master)) return;
        assert.fail(`never: ${what} ${JSON.stringify((await state()).master)}`);
      };
      await master((m) => m.effort === 'high' && !m.switchPending && !m.op, 'effort high');
      await p.waitForFunction((a) => /high/.test(document.querySelector(`${a} #one-engine`)!.textContent!), at);
      const other = (await state()).config.modelChoices.find((c: any) => /Sonnet/.test(c.label));
      await $('#one-engine').click();
      await menu.locator('[data-value="keep"]').click();
      await menu.locator(`[data-model="${other.alias}"]`).click();
      await master((m) => /sonnet/i.test(m.modelId ?? m.model), 'the other model');
      await p.waitForFunction((a) => /Sonnet/.test(document.querySelector(`${a} #one-engine`)!.textContent!), at);
      await $('#one-engine').click();
      await menu.locator('.one-menu-more').click();
            await p.locator('#win-settings', { hasText: 'Its AI brain' }).locator('[data-setting="brain"]').waitFor({ timeout: 10_000 });
      assert.match(p.url(), /\/universe/, 'still in the OS view');
      await shot('03-engine-setting');
      await p.click(phone ? '#win-settings [data-win="home"]' : '#win-settings [data-win="close"]');
      if (phone) await p.click('[data-tab-to="kriya"]');
    });

    test('Stop: there while Kriya thinks, beside the message box, and it ends the thinking', async () => {
      await idle();
      const t0 = Date.now();
      await say('think 30 about the garden');
      await $('.k-ask .stop').waitFor({ timeout: 1000 });
      assert.ok(Date.now() - t0 < 1000);
      const [s, box, v] = [(await $('.k-ask .stop').boundingBox())!, (await $('.k-ask').boundingBox())!, p.viewportSize()!];
      assert.ok(s.y >= box.y && s.y + s.height <= box.y + box.height && s.y + s.height < v.height, 'in the message box');
      if (phone) assert.ok(s.height >= 44 && s.width >= 44);
      await p.waitForTimeout(1500);
      await shot('04-stop');
      await $('.k-ask .stop').click();
      await idle();
      assert.ok(Date.now() - t0 < 9000, 'not after 30 seconds');
      await quiet();
    });

    test('Stop is there for what was asked in Classic too, and ends it', async () => {
      const classic = await k.page('/');
      await classic.fill('#input', 'think 30 from Classic');
      await classic.press('#input', 'Enter');
      await $('.k-ask .stop').waitFor({ timeout: 6000 });
      assert.match((await $('.k-word').textContent())!, /Thinking/);
      if (phone) {
        await p.click('[data-tab-to="desk"]');
        await p.locator('#ph-strip .stop').waitFor(); // over the desktop as well
        await p.click('[data-tab-to="kriya"]');
      }
      // The next message is there already while that one is ending; Stop is pressed again: it is meant for this one too.
      await classic.fill('#input', 'think 31 at once');
      await $('.k-ask .stop').click();
      await classic.press('#input', 'Enter');
      await until((s) => s.chat.some((m: any) => m.text === 'think 31 at once'), 'the second message');
      await $('.k-ask .stop').click();
      await $('.k-ask .stop').click({ timeout: 300 }).catch(() => {}); // once more does no harm
      await idle();
      await quiet();
      await p.waitForTimeout(2500); // Kriya looks at its session every 1.5 s: it stays quiet
      assert.equal((await state()).master.status, 'idle');
      assert.ok(await $('.k-ask .stop').isHidden());
      await classic.close();
    });

    test('the steps: one line, live, that opens; kept with the answer, also after a reload', async () => {
      await say('steps please');
      await $('.k-steps summary').waitFor({ timeout: 10_000 });
      await p.waitForFunction((a) => /^2 steps · /.test([...document.querySelectorAll(`${a} .k-steps summary`)].at(-1)!.textContent!), at, { timeout: 10_000 });
      await $('.k-steps summary').click(); // opened while it works: it stays open
      await p.waitForFunction((a) => /^3 steps · .*Record the release hold/.test([...document.querySelectorAll(`${a} .k-steps summary`)].at(-1)!.textContent!), at, { timeout: 10_000 });
      assert.equal(await $('.k-steps li').count() && (await p.locator(`${at} .k-steps li`).count()), 3);
      assert.equal(await p.locator(`${at} .k-steps li.fail`).count(), 1);
      await shot('12-steps-open');
      await $('.k-steps summary').click();
      await p.locator(`${at} .k-kri`, { hasText: 'three beds' }).waitFor({ timeout: 10_000 });
      await idle();
      await open();
      await p.locator(`${at} .k-steps summary`, { hasText: '3 steps' }).waitFor();
      await shot('12-steps');
    });

    test('files: chosen, pasted, dropped; seen before they go, taken out again; they reach Kriya', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-chat-'));
      fs.writeFileSync(path.join(dir, 'beds.txt'), 'three beds');
      fs.writeFileSync(path.join(dir, 'wrong.txt'), 'not this one');
      const [pick] = await Promise.all([p.waitForEvent('filechooser'), $('.k-clip').click()]);
      assert.ok(pick.isMultiple());
      await pick.setFiles([path.join(dir, 'beds.txt'), path.join(dir, 'wrong.txt')]);
      await p.locator(`${at} .att-done`, { hasText: 'wrong.txt' }).waitFor();
      await shot('11-files');
      await p.locator(`${at} .chip`, { hasText: 'wrong.txt' }).locator('.att-x').click();
      const drop = (on: string, how: string, name: string) => p.evaluate(([sel, type, n]) => {
        const d = new DataTransfer();
        d.items.add(new File(['x'.repeat(40)], n!, { type: 'image/png' }));
        document.querySelector(sel!)!.dispatchEvent(type === 'paste' ? new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true }) : new DragEvent('drop', { dataTransfer: d, bubbles: true, cancelable: true }));
      }, [on, how, name]);
      await drop(`${at} textarea`, 'paste', 'pasted.png');
      await drop(`${at} .k-log`, 'drop', 'dropped.png');
      await p.waitForFunction((a) => document.querySelectorAll(`${a} .att-done`).length === 3, at);
      await say('look at these');
      await p.locator(`${at} .k-kri`, { hasText: 'I have your file: ' }).waitFor({ timeout: 10_000 });
      const m = (await state()).chat.findLast((x: any) => x.role === 'user');
      assert.deepEqual(m.meta.attachments.map((a: any) => a.name), ['beds.txt', 'pasted.png', 'dropped.png']);
      assert.equal(fs.readFileSync(m.meta.attachments[0].path, 'utf8'), 'three beds');
      assert.equal(await p.locator(`${at} .k-ask .chip`).count(), 0);
      assert.equal(await p.locator(`${at} .k-you .k-file`).count(), 3);
      await idle();
      fs.rmSync(dir, { recursive: true });
    });

    test('the message box grows to five lines, then scrolls; Shift+Enter is a new line; a long message goes whole', async () => {
      const h = async () => (await $('textarea').boundingBox())!.height;
      const one = await h();
      await $('textarea').click();
      for (let i = 1; i <= 4; i++) await p.keyboard.type(`line ${i}`), await p.keyboard.press('Shift+Enter');
      await p.keyboard.type('line 5');
      const five = await h();
      assert.ok(five > one + 3.5 * 20, `${one} → ${five}`);
      await shot('13-five-lines');
      for (let i = 0; i < 5; i++) await p.keyboard.press('Shift+Enter');
      assert.equal(await h(), five);
      assert.ok(await $('textarea').evaluate((t) => t.scrollHeight > t.clientHeight && getComputedStyle(t).overflowY === 'auto'));
      const long = `think 0\n${'many words '.repeat(900)}the end`;
      await say(long);
      await until((s) => s.chat.some((m: any) => m.text === long), 'the whole message');
      assert.equal(await $('textarea').inputValue(), '');
      assert.equal(await h(), one, 'small again');
      await p.waitForTimeout(500);
      await idle();
    });

    test('“Jump to latest”: only when one is further up and something new came', async () => {
      const pill = $('.k-follow-pill');
      assert.ok(await pill.isHidden());
      await $('.k-log').evaluate((l) => (l.scrollTop = 0));
      await p.waitForTimeout(150);
      assert.ok(await pill.isHidden(), 'nothing new yet');
      const top = () => $('.k-log').evaluate((l) => l.scrollTop);
      await p.evaluate(async () => { const at = '/ui/app/api.js'; await (await import(at)).api('/api/chat', { text: 'think 0 from another place' }); });
      await pill.waitFor();
      assert.ok((await top()) < 5, 'what is read stays where it is');
      await shot('16-jump');
      await pill.click();
      assert.ok(await $('.k-log').evaluate((l) => l.scrollHeight - l.scrollTop - l.clientHeight < 3));
      assert.ok(await pill.isHidden());
      await idle();
    });

    test('with the keyboard up, the message box and Stop stay on the screen', { skip: !phone }, async () => {
      await p.setViewportSize({ width: 390, height: 844 - 336 });
      await say('think 5 with the keyboard');
      await $('.k-ask .stop').waitFor();
      for (const s of ['.k-ask textarea', '.k-ask .stop']) {
        const b = (await $(s).boundingBox())!;
        assert.ok(b.y > 0 && b.y + b.height <= 508, s);
      }
      await shot('04-keyboard');
      await p.setViewportSize({ width: 390, height: 844 });
      await idle();
    });

    test('behind the gear: the three ways to talk and reading aloud; both are kept', async () => {
      assert.equal(await p.locator('[data-way]').count(), 0, 'not on the screen by itself');
      await $('.k-gear').click();
      const pop = p.locator('.kw-pop');
      assert.equal(await pop.locator('.k-hands').isVisible(), false, 'closed while another way is chosen');
      assert.deepEqual(await pop.locator('[data-way] b').allTextContents(), ['Hands-free', 'Hold', phone ? 'Tap, tap' : 'Press, press']);
      assert.equal(await pop.locator('[data-aloud]').getAttribute('aria-checked'), 'true');
      await shot('05-gear');
      await pop.locator('[data-way="press"]').click();
      await pop.locator('[data-aloud]').click();
      assert.equal(await pop.locator('[data-aloud]').getAttribute('aria-checked'), 'false');
      await shot('17-aloud-off');
      await p.keyboard.press('Escape');
      assert.equal(await pop.count(), 0);
      assert.ok(await $('.k-gear').evaluate((g) => g === document.activeElement));
      await p.waitForTimeout(500);
      await open();
      await $('.k-gear').click();
      assert.equal(await pop.locator('[data-way="press"]').getAttribute('aria-checked'), 'true');
      assert.equal(await pop.locator('[data-aloud]').getAttribute('aria-checked'), 'false');
      await pop.locator('.k-more').click();
      await p.locator('#win-settings', { hasText: 'Voice' }).waitFor();
      await p.click(phone ? '#win-settings [data-win="home"]' : '#win-settings [data-win="close"]');
      if (phone) await p.click('[data-tab-to="kriya"]');
    });

    test('Compact and Clear: Classic’s questions, the same conversation; how full it is stands beside Compact', async () => {
      const m = (await state()).master;
      assert.equal(await $('.k-full').textContent(), `${Math.round(m.contextPct)}%`);
      await $('[data-tool="compact"]').click();
      const dlg = p.locator('dialog[open]');
      await dlg.filter({ hasText: 'Compact the conversation?' }).waitFor();
      await shot('07-compact');
      await dlg.getByRole('button', { name: 'Compact' }).click();
      await p.locator(`${at} .k-line`, { hasText: 'folded into a summary' }).waitFor({ timeout: 25_000 });
      await idle();
      const left = (await state()).chat.filter((x: any) => x.role === 'user' || x.role === 'assistant').length;
      assert.ok(left <= 3, `${left} left`);
      await $('[data-tool="clear"]').click();
      await dlg.filter({ hasText: 'Clear all messages?' }).waitFor();
      await shot('07-clear');
      await dlg.getByRole('button', { name: 'Cancel' }).click();
      assert.ok((await state()).chat.length > 0, 'Cancel clears nothing');
      await $('[data-tool="clear"]').click();
      await dlg.getByRole('button', { name: 'Clear' }).click();
      await until((s) => !s.chat.some((x: any) => x.role === 'user'), 'cleared', 15_000);
      await p.waitForFunction((a) => !document.querySelector(`${a} .k-you`), at);
      assert.deepEqual(k.errors, []);
    });
  });
}
