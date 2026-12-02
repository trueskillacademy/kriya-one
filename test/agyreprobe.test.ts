import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// 0.4.9 R1: an install or upgrade of Antigravity (agy) is followed by a fresh `agy models`, not the answer the probe
// gave a minute ago (while agy was missing or being replaced), which the registry then kept until the 15-minute check.
// The same for a check asked for (Settings → Engines → Check again, the assistant's list_engines refresh).

const HOME = tmpDir('upa-agyreprobe-');
process.env.UPA_HOME = HOME;
process.env.KRIYA_MODE = 'one';
process.env.UPA_CLAUDE_BIN = '/bin/false';
process.env.UPA_CODEX_BIN = '/bin/false';
process.env.UPA_CODEX_AUTH_DIR = path.join(HOME, 'codex-auth');
process.env.CLAUDE_CONFIG_DIR = path.join(HOME, 'claude-config');
process.env.UPA_AGY_HOME = path.join(HOME, 'agy-home');
// A stand-in agy: "not signed in" until the file `signed-in` is there (what an upgrade that installs agy looks like).
const AGY = path.join(HOME, 'agy');
const FLAG = path.join(HOME, 'signed-in');
fs.writeFileSync(AGY, `#!/bin/sh\nif [ -f '${FLAG}' ]; then echo 'gemini-3-pro  Gemini 3 Pro'; exit 0; fi\necho 'You are not signed in. Run agy to sign in.'; exit 1\n`, { mode: 0o755 });
process.env.UPA_AGY_BIN = AGY;
fs.mkdirSync(path.join(HOME, 'master'), { recursive: true });
fs.mkdirSync(path.join(HOME, 'agy-home'), { recursive: true });

const reg = await import('../server/engineregistry.ts');
const engines = await import('../server/enginelogin.ts');
reg.init({ read: () => null, write: () => {}, models: () => [] });
const agy = (l: Awaited<ReturnType<typeof reg.refresh>>) => l.find((r) => r.id === 'agy')!.signedIn;

test('after an install (or asked), agy is probed again at once: not the answer of a minute ago', async () => {
  fs.rmSync(FLAG, { force: true });
  assert.equal(agy(await reg.refresh('start')), false, 'before: not signed in');
  fs.writeFileSync(FLAG, '');
  // The periodic check may still use the last minute's answer…
  assert.equal(agy(await reg.refresh('timer')), false);
  // …the check after an install does not.
  assert.equal(agy(await reg.refresh('Antigravity installed', { fresh: true })), true, 'after the install: signed in');
  assert.equal(engines.agyKnown(), true, 'the setup view (agyKnown) follows too');
});

test('a fresh check asked while another is running waits for it and then probes again', async () => {
  fs.rmSync(FLAG, { force: true });
  await reg.refresh('signed out', { fresh: true });
  assert.equal(engines.agyKnown(), false);
  const first = reg.refresh('start');
  fs.writeFileSync(FLAG, '');
  const second = reg.refresh('Antigravity installed', { fresh: true });
  await first;
  assert.equal(agy(await second), true, 'the install’s check is not the one already running');
});
