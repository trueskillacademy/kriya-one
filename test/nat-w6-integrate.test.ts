import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { configToml } from '../server/codexproto.ts';
import { engineTlsEnv } from '../server/engineguard.ts';

// Wave 6 integration: a Codex session started on a guarded Mac needs BOTH Workstream A's TLS fix (NAT-CDX1:
// SSL_CERT_FILE in the engine env) and Workstream B's file store (NAT-CDX2: cli_auth_credentials_store = "file" in
// its config.toml). Each workstream tested its own half; this checks they meet in the same CodexSession.runTurn.

const SRC = (f: string) => fs.readFileSync(path.join(import.meta.dirname, '..', 'server', f), 'utf8');

test('a Codex session gets the file store in config.toml and SSL_CERT_FILE in its env (macOS guard)', () => {
  const toml = configToml({ model: 'gpt-5.5', effort: 'medium', sandbox: 'danger-full-access', upaUrl: 'http://127.0.0.1:1/mcp', tokenEnv: 'UPA_TOKEN' });
  assert.match(toml, /^cli_auth_credentials_store = "file"$/m, 'B: the sign-in Kriya links in is a file');
  assert.deepEqual(engineTlsEnv('codex', 'darwin', {}, () => true), { SSL_CERT_FILE: '/etc/ssl/cert.pem' }, 'A: the CA bundle under Seatbelt');
  // An open-source engine behind Codex keeps its key in env, not a ChatGPT sign-in: no store line.
  const own = configToml({ sandbox: 'danger-full-access', upaUrl: 'u', tokenEnv: 'T', provider: { name: 'x', baseUrl: 'http://x', envKey: 'K' } });
  assert.doesNotMatch(own, /cli_auth_credentials_store/);

  // Both land in the same turn: the config is written, then the guard's env (with engineTlsEnv) joins the session env.
  const codex = SRC('codex.ts');
  const run = codex.slice(codex.indexOf('async runTurn('));
  const written = run.indexOf('this.writeConfig(spec, lock)');
  const guarded = run.indexOf('Object.assign(sessionEnv, guard.env)');
  assert.ok(written > 0 && guarded > written, 'writeConfig, then the guarded env, in CodexSession.runTurn');
  assert.match(codex, /private writeConfig[\s\S]*?configToml\(/);
  assert.match(SRC('engineguard.ts'), /env: \{ \.\.\.guardEnv, \.\.\.engineTlsEnv\(ctx\.engine, process\.platform, env\) \}/);
});
