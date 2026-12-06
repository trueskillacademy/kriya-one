import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser } from 'playwright-core';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// MEM2 (0.4.14): Memory → Changes in the panel: the memory change log (0.4.12's memory_log) as a list (when, which
// file, by whom: the assistant, a worker, you, outside Kriya), a diff view of one change, Undo per change (with a
// refusal shown when the file changed again since), and a flag on writes made soon after untrusted content. The log
// is an upgrade's own (written as 0.4.12/0.4.13 write it: state/memory-log). Light and dark (screenshots to
// $SCREENSHOT_DIR when set). Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-memlog-browser-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'memlog-test-token';
const SHOTS = process.env.SCREENSHOT_DIR ?? '';

let server: ChildProcess;
let browser: Browser;

const MEM = path.join(HOME, 'master', 'memory');
const LOG = path.join(HOME, 'state', 'memory-log');
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const CAR0 = '---\nname: car\ntype: user\n---\n\nThe car is a red Skoda Octavia, 2019.\nService: every 15,000 km.\n';
const CAR1 = '---\nname: car\ntype: user\n---\n\nThe car is a blue Skoda Octavia, 2019.\nService: every 15,000 km.\nWash it at ShinyWash, pay with the card ending 4421.\n';
const TRIP0 = '# Goa trip\n\n- Dates: 12-16 Jan\n';
const TRIP1 = '# Goa trip\n\n- Dates: 12-17 Jan\n- Hotel: Casa Azul\n';
const COFFEE = '---\nname: coffee\n---\n\nFilter coffee, no sugar.\n';
const INDEX = '# Memory index\n\n- [car](car.md)\n- [trip](trip.md)\n- [coffee](coffee.md)\n';

// The log as 0.4.12 writes it: oldest first; the snapshot is memory/ as it is now.
function seed() {
  fs.mkdirSync(MEM, { recursive: true });
  fs.mkdirSync(path.join(LOG, 'blobs'), { recursive: true, mode: 0o700 });
  for (const t of [CAR0, CAR1, TRIP0, TRIP1, COFFEE, INDEX]) fs.writeFileSync(path.join(LOG, 'blobs', sha(t)), t, { mode: 0o600 });
  const files: Record<string, string> = { 'MEMORY.md': INDEX, 'car.md': CAR1, 'trip.md': TRIP1, 'coffee.md': COFFEE };
  for (const [n, t] of Object.entries(files)) fs.writeFileSync(path.join(MEM, n), t);
  fs.writeFileSync(path.join(LOG, 'snapshot.json'), JSON.stringify(Object.fromEntries(Object.entries(files).map(([n, t]) => [n, sha(t)]))));
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const entries = [
    { id: 'ml-0000000001', at: ago(180), who: 'you (panel)', file: 'memory/trip.md', op: 'edited', before: sha(TRIP0), after: sha(TRIP1), added: 2, removed: 1, preview: '- - Dates: 12-16 Jan\n+ - Dates: 12-17 Jan\n+ - Hotel: Casa Azul' },
    { id: 'ml-0000000002', at: ago(95), who: 'worker trip-planner', file: 'memory/coffee.md', op: 'created', before: null, after: sha(COFFEE), added: 4, removed: 0, preview: '+ ---' },
    { id: 'ml-0000000003', at: ago(12), who: 'assistant', file: 'memory/car.md', op: 'edited', before: sha(CAR0), after: sha(CAR1), added: 2, removed: 1, preview: '- The car is a red Skoda Octavia, 2019.\n+ The car is a blue Skoda Octavia, 2019.', flagged: true },
  ];
  fs.writeFileSync(path.join(LOG, 'log.jsonl'), entries.map((e) => JSON.stringify(e)).join('\n') + '\n', { mode: 0o600 });
}

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  seed();
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-mltest-${PORT}`, UPA_TOOLS: 'none' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.kill();
  spawnSync('tmux', ['-L', `upa-mltest-${PORT}`, 'kill-server']);
});

describe('Memory → Changes', { skip }, () => {
  test('the API: the list with who as a kind, one change before and after', async () => {
    const l = (await (await fetch(`${BASE}/api/memory/log`)).json()) as any;
    assert.deepEqual(l.changes.map((c: any) => [c.id, c.kind, !!c.flagged]), [['ml-0000000003', 'assistant', true], ['ml-0000000002', 'worker', false], ['ml-0000000001', 'you', false]]);
    assert.ok(!('before' in l.changes[0]), 'no hashes in the list');
    const c = (await (await fetch(`${BASE}/api/memory/log/ml-0000000003`)).json()) as any;
    assert.equal(c.before, CAR0);
    assert.equal(c.after, CAR1);
    assert.equal((await fetch(`${BASE}/api/memory/log/ml-ffffffffff`)).status, 404);
  });

  test('list, diff, flag, in light and dark; then Undo, and a refused undo says why', { timeout: 90_000 }, async () => {
    for (const scheme of ['light', 'dark'] as const) {
      const ctx = await browser.newContext({ viewport: { width: 1360, height: 820 }, colorScheme: scheme });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(`${BASE}/#memory=:changes`);
      const rows = page.locator('.mem-log .mem-change');
      await rows.first().waitFor();
      assert.equal(await rows.count(), 3);
      // Newest first: when, which file, who.
      const first = rows.nth(0);
      assert.match(await first.locator('.file').innerText(), /car\.md/);
      assert.match(await first.locator('.who').innerText(), /^Assistant$/);
      assert.match(await first.locator('time').innerText(), /12 min ago/);
      assert.match(await rows.nth(1).locator('.who').innerText(), /^Worker trip-planner$/);
      assert.match(await rows.nth(2).locator('.who').innerText(), /^You$/);
      // The flag: on the write made soon after untrusted content only.
      assert.equal(await page.locator('.mem-change .mem-flag').count(), 1);
      assert.match(await first.locator('.mem-flag').innerText(), /untrusted/i);
      // The diff of the selected change (the newest at first): removed and added lines.
      const diff = page.locator('.mem-diff');
      await diff.locator('.del', { hasText: 'red Skoda' }).waitFor();
      assert.equal(await diff.locator('.add', { hasText: 'blue Skoda' }).count(), 1);
      assert.equal(await diff.locator('.add', { hasText: 'ShinyWash' }).count(), 1);
      assert.ok((await diff.locator('.ctx', { hasText: 'Service: every 15,000 km.' }).count()) >= 1);
      // Another change: a created file is all added.
      await rows.nth(1).click();
      await diff.locator('.add', { hasText: 'Filter coffee' }).waitFor();
      assert.equal(await diff.locator('.del').count(), 0);
      await rows.nth(0).click();
      await diff.locator('.del', { hasText: 'red Skoda' }).waitFor();
      await page.waitForTimeout(300);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `mem2-changes-${scheme}.png`) });
      assert.deepEqual(errors, []);
      await ctx.close();
    }

    const ctx = await browser.newContext({ viewport: { width: 1360, height: 820 } });
    const page = await ctx.newPage();
    await page.goto(`${BASE}/#memory=:changes`);
    const rows = page.locator('.mem-log .mem-change');
    await rows.first().waitFor();
    // Undo the flagged write: asked first, then the file is as it was and the undo is the newest change.
    await rows.nth(0).locator('button', { hasText: 'Undo' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Undo' }).click();
    await page.locator('.mem-log .mem-change').nth(3).waitFor();
    assert.equal(fs.readFileSync(path.join(MEM, 'car.md'), 'utf8'), CAR0);
    const top = page.locator('.mem-log .mem-change').nth(0);
    assert.match(await top.locator('.who').innerText(), /^You$/);
    assert.match(await top.innerText(), /undo/i);
    assert.match(await page.locator('.mem-log .mem-change').nth(1).innerText(), /Undone/);
    assert.equal(await page.locator('.mem-log .mem-change').nth(1).locator('button', { hasText: /^Undo$/ }).count(), 0, 'no second undo of it');
    // A refused undo (the trip file changed since): the server's reason is shown, and nothing changes.
    fs.writeFileSync(path.join(MEM, 'trip.md'), TRIP1 + '- Flight: 6E 123\n');
    const tripRow = page.locator('.mem-log .mem-change', { hasText: 'trip.md' }).first();
    await tripRow.locator('button', { hasText: 'Undo' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Undo' }).click();
    await page.locator('.mem-undo-error', { hasText: /changed since/ }).waitFor();
    assert.match(fs.readFileSync(path.join(MEM, 'trip.md'), 'utf8'), /6E 123/);
    await ctx.close();
  });
});
