import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import * as guard from '../server/engineguard.ts';

// NAT-CDX1, the cause (the founder's Mac, codex-diagnosis.md): the engine Seatbelt profile denies
// com.apple.SecurityServer (S5: the Keychain's door), so Codex (Rust, native-tls) can't load the system trust settings
// and every HTTPS / WebSocket call fails. `codex doctor` under the unchanged profile passes with
// SSL_CERT_FILE=/etc/ssl/cert.pem (verified on the Mac). So a guarded Codex gets it on macOS (engineTlsEnv), never
// over a bundle the user set; nothing elsewhere. Claude Code isn't wrapped on macOS; agy (Go) verifies through trustd
// and its guarded turns worked on the Mac. (On the old code engineTlsEnv doesn't exist: these tests fail.)

const { engineTlsEnv } = guard as unknown as { engineTlsEnv?: typeof import('../server/engineguard.ts').engineTlsEnv };
const tls = (...a: Parameters<NonNullable<typeof engineTlsEnv>>) => {
  assert.equal(typeof engineTlsEnv, 'function', 'engineguard.ts exports engineTlsEnv');
  return engineTlsEnv!(...a);
};

test('SSL_CERT_FILE=/etc/ssl/cert.pem for a guarded Codex on macOS only, never over the user’s own bundle', () => {
  const yes = () => true;
  assert.deepEqual(tls('codex', 'darwin', {}, yes), { SSL_CERT_FILE: '/etc/ssl/cert.pem' });
  assert.deepEqual(tls('codex', 'darwin', { SSL_CERT_FILE: '/corp/ca.pem' }, yes), {}, 'the user’s bundle wins');
  assert.deepEqual(tls('codex', 'darwin', { CODEX_CA_CERTIFICATE: '/corp/ca.pem' }, yes), {});
  assert.deepEqual(tls('codex', 'darwin', {}, () => false), {}, 'no file, no variable');
  assert.deepEqual(tls('codex', 'linux', {}, yes), {}, 'Linux: bwrap shows /etc, Codex finds the system bundle');
  assert.deepEqual(tls('codex', 'win32', {}, yes), {});
  for (const e of ['claude', 'agy', 'opencode', 'oss'] as const) assert.deepEqual(tls(e, 'darwin', {}, yes), {}, e);
});

test('the guarded engine env carries it to the master’s and the workers’ Codex (CodexSession takes guard.env)', () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'server', 'engineguard.ts'), 'utf8');
  // Only where the engine process itself is wrapped (the Seatbelt engine plan), merged into the env it returns.
  assert.match(src, /enginePlanFile = path\.join[\s\S]*?env: \{ \.\.\.guardEnv, \.\.\.engineTlsEnv\(ctx\.engine, process\.platform, env\) \}/);
  const codex = fs.readFileSync(path.join(import.meta.dirname, '..', 'server', 'codex.ts'), 'utf8');
  assert.match(codex, /engineGuard\(\{ engine: 'codex'[\s\S]*?Object\.assign\(sessionEnv, guard\.env\)/);
  // Off the native runtime (the container's kriya-jail) the guard adds nothing.
  assert.deepEqual(guard.engineGuard({ engine: 'codex', name: 'x', cwd: '/tmp', addDirs: [], stateDir: '/tmp' }, { KRIYA_RUNTIME: 'container' } as NodeJS.ProcessEnv).env, {});
});
