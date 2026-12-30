// Loaded before a throwaway Kriya One (test/osswift-kriya.test.ts): an engine that writes tic tac toe in Swift, first with
// a mistake. And `open` is only written down: a program that starts would open its window on somebody's screen.
import cp from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';

if (process.argv[1]?.endsWith(path.join('server', 'main.ts'))) {
  const home = process.env.UPA_HOME;
  const real = cp.spawn;
  cp.spawn = (file, args, o) => {
    if (file !== '/usr/bin/open') return real(file, args, o);
    fs.appendFileSync(path.join(home, 'opened.txt'), `${args.join(' ')}\n`);
    return real('/usr/bin/true', [], o);
  };
  syncBuiltinESMExports();
  if ((await import('node:child_process')).spawn !== cp.spawn) throw new Error('open is not held back');

  const game = fs.readFileSync(path.join(import.meta.dirname, 'TicTacToe.swift'), 'utf8');
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'fake-claude-universe.mjs'), 'utf8');
  const work = `if (tools.includes('finish')) {
      const again = fs.existsSync('Sources');
      const game = ${JSON.stringify(game)};
      fs.mkdirSync('Sources', { recursive: true });
      fs.writeFileSync('Sources/TicTacToe.swift', again ? game : game.replace('board[i] = turn', 'board[i] = trun'));
      fs.writeFileSync('native.json', JSON.stringify({ permissions: [], window: { width: 360, height: 460 } }));
      await call('progress', { text: '3/4 Everything is written' });
      const { spawnSync } = await import('node:child_process');
      const r = spawnSync('/bin/bash', ['-c', 'xcrun --sdk macosx swiftc -typecheck -disable-sandbox -target ' + (process.arch === 'arm64' ? 'arm64' : 'x86_64') + '-apple-macos14.0 -parse-as-library Sources/TicTacToe.swift'], { encoding: 'utf8' });
      fs.appendFileSync('check.txt', JSON.stringify([r.status, (r.stderr.match(/error: .*/) ?? [''])[0]]) + '\\n');
      await call('finish', { status: 'done', summary: 'Tic tac toe.', verification: 'Read it again.' });
      return 'Done.';
      `;
  const made = src.replace("if (tools.includes('finish')) {", () => work);
  if (made === src) throw new Error('the stand-in engine changed');
  fs.copyFileSync(process.execPath, path.join(home, 'node')); // the guard shows an engine only its own places
  const bin = path.join(home, 'fake-claude.mjs');
  fs.writeFileSync(bin, made.replace(/^#!.*/, `#!${path.join(home, 'node')}`), { mode: 0o755 });
  const cfg = path.join(home, 'claude');
  fs.mkdirSync(cfg, { recursive: true });
  fs.writeFileSync(path.join(cfg, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'made-up-for-a-test' } }));
  Object.assign(process.env, { UPA_CLAUDE_BIN: bin, CLAUDE_CONFIG_DIR: cfg });
  delete process.env.UPA_NO_AGENTS;
  delete process.env.NODE_OPTIONS;
}
