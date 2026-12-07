import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// JAIL4 (founder, 7 Dec): in the city-park bake-off two workers' test servers collided on localhost 8765/8766 and one
// opened the other's page. Each session gets its own block of ports in its engine's environment ($PORT,
// $KRIYA_PORT_BASE, 20 ports), kept across restarts; workers are told to use it. (The jail's half: jail/jail4_linux_test.go.)

const HOME = tmpDir('upa-jail4-');
process.env.UPA_HOME = path.join(HOME, 'home');
process.env.KRIYA_MODE = 'one';
const ports = await import('../server/sessionports.ts');
const { paths } = await import('../server/config.ts');

test('each session its own block of 20 ports, the same one every time', () => {
  const a = ports.portEnv('w-a');
  const b = ports.portEnv('w-b');
  const m = ports.portEnv('master');
  assert.deepEqual(a, { PORT: '20000', KRIYA_PORT_BASE: '20000', KRIYA_PORT_COUNT: '20' });
  assert.equal(b.PORT, '20020');
  assert.equal(m.PORT, '20040');
  assert.deepEqual(ports.portEnv('w-a'), a, 'stable');
  const all = [a, b, m].map((e) => Number(e.KRIYA_PORT_BASE));
  for (const x of all) for (const y of all) if (x !== y) assert.ok(Math.abs(x - y) >= 20, 'blocks never overlap');
  // Kept in the server's state (upa's, 0600), so a restart gives the session the same ports.
  const f = path.join(paths.state, 'session-ports.json');
  assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  assert.equal(JSON.parse(fs.readFileSync(f, 'utf8')).sessions['w-b'].block, 1);
});

test('all blocks taken: the one given out longest ago is reused, never one in use twice', () => {
  const f = path.join(paths.state, 'session-ports.json');
  const sessions: Record<string, { block: number; at: number }> = {};
  for (let i = 0; i < ports.PORT_BLOCKS; i++) sessions[`s${i}`] = { block: i, at: 1000 + i };
  sessions.s7!.at = 1; // the oldest
  fs.writeFileSync(f, JSON.stringify({ version: 1, sessions }));
  assert.equal(ports.portBlock('w-new'), ports.PORT_FIRST + 7 * ports.PORT_BLOCK);
  const after = JSON.parse(fs.readFileSync(f, 'utf8')).sessions;
  assert.equal(after.s7, undefined);
  assert.ok(ports.PORT_FIRST + ports.PORT_BLOCKS * ports.PORT_BLOCK <= 32768, 'under the ephemeral range');
});

test('a worker is told to start its test servers on $PORT', async () => {
  const { workerRules } = await import('../server/workers.ts');
  assert.match(workerRules(), /start them on \$PORT \(or \$KRIYA_PORT_BASE\+n/);
});

test('every engine gets the ports in its session environment', () => {
  for (const f of ['session', 'codex', 'agy', 'opencode', 'osssession']) {
    const src = fs.readFileSync(new URL(`../server/${f}.ts`, import.meta.url), 'utf8');
    assert.match(src, /UPA_SESSION: this\.name,\n\s+\.\.\.portEnv\(this\.name\)/, f);
  }
});
