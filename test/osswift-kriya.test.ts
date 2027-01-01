import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { needsChromium } from './fixtures.ts';
import { tmpDir } from './harness.ts';
import { findSwift } from '../server/osswift.ts';

// Tic tac toe in Swift from "Add New App" to the signed program, in a whole throwaway Kriya One on a Mac: the real clicks, a
// real worker session in Kriya's own sandbox (its engine is a stand-in), the Mac's own compiler and codesign. The
// program is not started: `open` is only written down (fixtures/osswift/preload.mjs).

const skip = needsChromium || (!findSwift()?.ready && 'needs a Mac with Apple’s Swift tools');
test('tic tac toe in Swift, made by a real Kriya One with a stand-in engine', { skip, timeout: 280_000 }, async () => {
  const own = tmpDir('t2-swift-kriya');
  Object.assign(process.env, { HOME: own, TMUX_TMPDIR: own, KRIYA_HOST_HOME: path.join(own, 'host'), KRIYA_LAUNCH_AGENTS_DIR: path.join(own, 'agents'), KRIYA_NATIVE_GUARD: 'guard', NODE_OPTIONS: `--import=${path.join(import.meta.dirname, 'fixtures', 'osswift', 'preload.mjs')}` });
  const { kriyaOne } = await import('./universe-one.ts');
  const k = await kriyaOne({ userHome: own }); // the app is looked for in its Applications
  try {
    const p = await k.page('/universe');
    const list = () => p.evaluate(async () => (await (await import('/ui/panelauth.js' as any)).panelFetch('/api/os/newapp/list')).json());
    await p.waitForSelector('.d-ico[data-id="files"]');
    await p.mouse.click(520, 640, { button: 'right' });
    await p.getByRole('menuitem', { name: 'Add New App' }).click();
    await p.getByRole('button', { name: /Native OS app/ }).click();
    await p.getByLabel('What should it do?').fill('Native os app for tic tac toe in swift');
    await p.getByLabel('Name', { exact: true }).fill('Tic Tac Toe');
    assert.ok(await p.getByRole('radio', { name: /Swift/ }).isChecked());
    if (process.env.NEWAPP_SHOTS) await p.screenshot({ path: path.join(process.env.NEWAPP_SHOTS, 'kriya-choice.png') });
    await p.getByRole('button', { name: 'Build it' }).click();
    const seen = new Set<string>();
    let a: any;
    for (const t = Date.now(); Date.now() - t < 240_000; await new Promise((r) => setTimeout(r, 250))) {
      a = (await list()).apps[0];
      if (a) seen.add(`${a.state} ${a.step ?? ''}`.trim());
      if (['ready', 'failed'].includes(a?.state)) break;
    }
    assert.deepEqual([a.state, a.why, a.lang], ['ready', null, 'swift'], `${JSON.stringify(a)}\n${k.log().slice(-1500)}`);
    console.log('states:', [...seen].join(' | '));
    const checks = fs.readFileSync(path.join(k.home, 'workspaces', 'tic-tac-toe', 'check.txt'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(checks, [[1, "error: cannot find 'trun' in scope"], [0, '']], 'the worker itself could run the compiler, and its mistake came back to it once');
    const app = path.join(own, 'Applications', 'Tic Tac Toe.app');
    const v = spawnSync('/usr/bin/codesign', ['--verify', '--strict', '--verbose=2', app], { encoding: 'utf8' });
    assert.equal(v.status, 0, v.stderr);
    console.log(v.stderr.trim().replaceAll(own, '~'));
    const opened = path.join(k.home, 'opened.txt');
    await p.locator('.d-ico[title="Tic Tac Toe"][data-state="ready"]').waitFor();
    for (let i = 0; i < 40 && !fs.existsSync(opened); i++) await p.waitForTimeout(100);
    assert.equal(fs.readFileSync(opened, 'utf8').split('\n')[0], app, 'it would open by itself');
    if (process.env.NEWAPP_SHOTS) await p.screenshot({ path: path.join(process.env.NEWAPP_SHOTS, 'kriya-ready.png') });
    assert.deepEqual(k.errors, []);
  } finally {
    await k.close();
  }
});
