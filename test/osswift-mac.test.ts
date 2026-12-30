import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { writePng } from '../server/osnewappicon.ts';
import { findSwift, swiftRules } from '../server/osswift.ts';
import { tmpDir } from './harness.ts';
import { fakeNewApp } from './osnewapp-fake.ts';

// A native app in Swift with the Mac's own compiler and codesign: from the sources to the signed .app. Only the worker is
// played. Nothing is started: a program would open its window.

const FIX = path.join(import.meta.dirname, 'fixtures', 'osswift');
const swift = findSwift();
const sh = (file: string, ...a: string[]) => {
  const r = spawnSync(file, a, { encoding: 'utf8' });
  return { ok: r.status === 0, out: `${r.stdout}${r.stderr}`.trim() };
};
const plist = (app: string) => JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path.join(app, 'Contents', 'Info.plist')], { encoding: 'utf8' }));

describe('a Swift app, compiled and signed by the Mac itself', { skip: !swift?.ready && 'needs a Mac with Apple’s Swift tools' }, () => {
  const png = `data:image/png;base64,${writePng({ size: 256, data: Buffer.alloc(256 * 256 * 4, 200) }).toString('base64')}`;
  const game = fs.readFileSync(path.join(FIX, 'TicTacToe.swift'), 'utf8');
  const list = { permissions: ['microphone'], why: { microphone: 'To hear "X" & <O>.' }, window: { width: 360, height: 460 } };

  test('tic tac toe: a mistake goes back once, then name, id, icon, list and signature are right', { timeout: 240_000 }, async () => {
    const f = await fakeNewApp({ home: tmpDir('swift-mac'), swift: 'real', published: false });
    try {
      const name = `Tic "Tac" & $(id) <Toe>`;
      const r = await f.call('create', { kind: 'native', lang: 'swift', name, want: 'Native os app for tic tac toe in swift', icon: { glyph: 'box', colour: 'sea', png } });
      assert.equal(r.status, 200, JSON.stringify(r));
      await f.until(r.app.id, 'building');
      const { folder } = f.job.last().a;
      const write = (code: string) => {
        fs.mkdirSync(path.join(folder, 'Sources'), { recursive: true });
        fs.writeFileSync(path.join(folder, 'Sources', 'TicTacToe.swift'), code);
        fs.writeFileSync(path.join(folder, 'native.json'), JSON.stringify(list));
      };
      const ended = async (n: number) => {
        for (const t = Date.now(); Date.now() - t < 200_000; await new Promise((ok) => setTimeout(ok, 100))) {
          const a = await f.app(r.app.id);
          if (f.jobs.length > n || ['ready', 'failed'].includes(a.state)) return a;
        }
        throw new Error('not made in time');
      };
      write(game.replace('board[i] = turn', 'board[i] = trun'));
      f.job.end('done');
      await ended(1);
      assert.match(f.job.last().a.task, /The Swift compiler says:\\nTicTacToe\.swift:\d+:\d+: cannot find 'trun' in scope/);
      write(game);
      f.job.end('done');
      const a = await ended(2);
      assert.deepEqual([a.state, a.why], ['ready', null]);

      const [made, ...rest] = fs.readdirSync(path.join(f.HOME, 'home', 'Applications'));
      assert.deepEqual(rest, []);
      const app = path.join(f.HOME, 'home', 'Applications', made!);
      assert.deepEqual(sh('/usr/bin/codesign', '--verify', '--strict', app), { ok: true, out: '' });
      const p = plist(app);
      assert.deepEqual([p.CFBundleName, p.CFBundleDisplayName, p.CFBundleIdentifier, p.LSMinimumSystemVersion, p.NSMicrophoneUsageDescription, p.CFBundleIconFile], [name, name, 'one.kriya.app.tic-tac-id-toe', swift!.minimum, list.why.microphone, 'icon.icns']);
      assert.deepEqual(Object.keys(p).filter((k) => /UsageDescription/.test(k)), ['NSMicrophoneUsageDescription']);
      assert.match(sh('/usr/bin/codesign', '-dv', app).out, /^Identifier=one\.kriya\.app\.tic-tac-id-toe$[\s\S]*^Signature=adhoc$/m);
      const exe = path.join(app, 'Contents', 'MacOS', p.CFBundleExecutable);
      assert.equal(sh('/usr/bin/lipo', '-archs', exe).out, process.arch === 'arm64' ? 'arm64' : 'x86_64');
      assert.match(sh('/usr/bin/otool', '-l', exe).out, new RegExp(`minos ${swift!.minimum.replace('.', '\\.')}`));
      const libs = sh('/usr/bin/otool', '-L', exe).out.split('\n').slice(1).map((l) => l.trim().split(' ')[0]!);
      assert.deepEqual(libs.filter((l) => !/^\/(usr\/lib|System\/Library)\//.test(l)), [], 'needs nothing but macOS');
      assert.ok(!fs.readFileSync(exe).includes(Buffer.from(f.HOME)), 'names no folder of this Mac');
      assert.match(sh('/usr/bin/file', path.join(app, 'Contents/Resources/icon.icns')).out, /Mac OS X icon/);
    } finally {
      f.close();
    }
  });
  test('the check the worker is given accepts the game and finds a mistake', { timeout: 120_000 }, () => {
    const dir = tmpDir('swift-check');
    fs.mkdirSync(path.join(dir, 'Sources'));
    const check = swiftRules(dir, swift!, { width: 400, height: 400 }, {}).split('\n').find((l) => l.trim().startsWith('find Sources'))!.trim();
    const run = (code: string) => {
      fs.writeFileSync(path.join(dir, 'Sources', 'A.swift'), code);
      return spawnSync('/bin/bash', ['-c', check], { cwd: dir, encoding: 'utf8' });
    };
    assert.equal(run(game).status, 0);
    assert.match(run(game.replace('board[i] = turn', 'board[i] = trun')).stderr, /cannot find 'trun'/);
  });
});
