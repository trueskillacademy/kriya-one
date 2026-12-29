import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { needsChromium } from './fixtures.ts';
import { drawing, OLDER, olderApp } from './fixtures/osnewapp/older.ts';
import { kriyaOne } from './universe-one.ts';

// The owner's older app (d48f75b3) on the real desktop of a whole Kriya: right-click, Change icon, and the same asked for
// in the chat. The engine is played; its worker's drawing and report are the test's. NEWAPP_SHOTS=<folder> keeps pictures.

const SHOTS = process.env.NEWAPP_SHOTS;
describe('Change icon of an app from an older Kriya', { skip: needsChromium }, () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  let p: Page;
  let dir: string;
  before(async () => {
    k = await kriyaOne({ engine: true, prepare: (home) => void (dir = olderApp(home, drawing('#157A4A'))) });
    p = await k.page('/universe');
    await icon().waitFor();
  });
  after(() => k?.close());
  const icon = () => p.locator(`.d-ico[data-id="newapp:${OLDER}"]`);
  const src = () => icon().locator('img').first().getAttribute('src');
  const other = (was: string | null) => p.waitForFunction(([id, w]) => {
    const s = document.querySelector(`.d-ico[data-id="newapp:${id}"] img`)?.getAttribute('src');
    return s && s !== w;
  }, [OLDER, was] as const, { timeout: 15_000 });
  const open = async () => {
    await icon().click({ button: 'right' });
    await p.getByRole('menuitem', { name: 'Change icon' }).click();
    await p.getByRole('heading', { name: 'Icon of Calendar' }).waitFor();
  };
  const shot = async (n: string) => void (SHOTS && (await p.screenshot({ path: path.join(SHOTS, `${n}.png`) })));
  const state = () => JSON.parse(fs.readFileSync(path.join(k.home, 'state', 'state.json'), 'utf8'));
  const report = async (id: string) => {
    for (const t = Date.now(); !state().sessions[`w-${id}`]?.token && Date.now() - t < 8000; ) await new Promise((r) => setTimeout(r, 50));
    // At work, as every worker is that reports: its first turn has begun (fake-claude-universe.mjs writes this then).
    const begun = path.join(k.home, 'state', 'sessions', `w-${id}`, 'fake-tools.json');
    for (const t = Date.now(); !fs.existsSync(begun); await new Promise((r) => setTimeout(r, 50))) assert.ok(Date.now() - t < 20_000, 'the worker never began');
    const r = await fetch(`${k.base}/api/agent/finish`, { method: 'POST', headers: { authorization: `Bearer ${state().sessions[`w-${id}`].token}`, 'content-type': 'application/json' }, body: JSON.stringify({ status: 'done', summary: 'Drawn.', verification: 'Looked at it.' }) });
    assert.equal(r.status, 200, await r.text());
    // Its report counts when its turn ends; the stand-in would go on for a minute and a half.
    fs.writeFileSync(path.join(path.dirname(begun), 'stop.json'), JSON.stringify({ session_id: state().sessions[`w-${id}`].sessionId, last_assistant_message: 'Done.' }));
  };
  const newest = async () => {
    for (const t = Date.now(); Date.now() - t < 8000; await new Promise((r) => setTimeout(r, 50))) {
      const w = state().workers.find((x: any) => x.folder === dir);
      if (w) return w.id as string;
    }
    throw new Error('no worker was started');
  };

  test('a ready-made one', async () => {
    const was = await src();
    await open();
    await shot('older-change');
    await p.getByRole('button', { name: 'Leaf' }).first().click();
    await p.getByRole('button', { name: 'Use this icon' }).click();
    await other(was);
    await p.getByText('Calendar has its new icon.').waitFor();
  });
  test('Let Kriya make one', async () => {
    const was = await src();
    await open();
    await p.getByRole('button', { name: 'Let Kriya make one' }).click();
    await p.getByLabel('What should it show?').fill('A page with a ring');
    await p.getByRole('button', { name: 'Make it', exact: true }).click();
    await icon().getByText('Gets a new icon').waitFor();
    fs.writeFileSync(path.join(dir, 'icon.svg'), drawing('#C02020'));
    await report(await newest());
    await other(was);
    assert.match((await src())!, /^data:image\/png/);
    await shot('older-made');
  });
  test('asked for in the chat', async () => {
    const was = await src();
    const r = await k.master('spawn_worker', { name: 'Calendar icon', task: 'Draw another icon for Calendar: blue.', approach: 'As the note about its icon says.', verification: 'Look at it.', folder: dir, harness: 'claude', model: 'sonnet', effort: 'low' });
    assert.ok(r.worker_id, JSON.stringify(r));
    fs.writeFileSync(path.join(dir, 'icon.svg'), drawing('#2030C0'));
    await report(r.worker_id);
    await other(was);
  });
  test('no page error happened', () => assert.deepEqual(k.errors, []));
});
