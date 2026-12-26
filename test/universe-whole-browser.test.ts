import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { kriyaOne } from './universe-one.ts';

// One request in a whole Kriya One, from the desk's window to two apps at once and back: the main Kriya's
// session in tmux with a stand-in for Claude Code, its calls over MCP, and Undo.

describe('The OS view with a whole Kriya One and a stand-in engine', () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  let p: Page;
  before(async () => {
    k = await kriyaOne({ on: true, engine: true });
    p = await k.page('/universe');
  });
  after(async () => void (await k?.close()));
  const says = (re: RegExp, ms = 20_000) => p.locator('#kriya :is(.k-below, .k-kri)', { hasText: re }).first().waitFor({ timeout: ms });
  const lines = (id: string) => p.frameLocator(`#win-${id} iframe`).locator('[name="text"]').count();

  const seen = async (f: () => Promise<void>) => {
    try {
      await f();
    } catch (e) {
      throw new Error(`${(e as Error).message}\nOn the screen: ${await p.locator('#kriya').innerText()}\nThe server: ${k.log().slice(-1500)}`);
    }
  };

  test('start, one request over two apps, Undo of all of it', async () => {
    await seen(async () => void (await p.waitForSelector('#kriya > .k-ask textarea', { timeout: 20_000 })));
    await p.fill('#kriya > .k-ask textarea', 'Put in the sales and write a summary');
    await p.keyboard.press('Enter');
    await seen(() => says(/The table is filled in/, 25_000));
    assert.deepEqual([await lines('test'), await lines('test2')], [4, 3]);
    await p.click('#undo');
    await says(/Undone/);
    assert.deepEqual([await lines('test'), await lines('test2')], [0, 0]);
    assert.match(k.log(), /OS view: 4 step\(s\)/);
  });
});
