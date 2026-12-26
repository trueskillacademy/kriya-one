import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// NAT-PRB2 · the real Mac on the 0.5.0 RC (mac-rc050-verify REPORT.md, 3a/3b): `engines checked (start): claude signed
// in, codex unknown, agy signed in`, and Settings offered "Sign in with ChatGPT" to a Codex that was signed in. The
// probe's guard plan starts in workspaces/.probe/codex (NAT-PRB1), but enginelogin.ts run() started the process in
// paths.master, which that plan doesn't grant. macOS Seatbelt (sandbox-exec) doesn't change directory: the process
// stays in the cwd it was spawned in, so Codex said
//   Error loading configuration: Operation not permitted (os error 1)        (rc=1)
// and readCodexStatus answered null ("unknown"). Run from the probe's cwd, the same command said
//   Logged in using ChatGPT                                                  (rc=0)
//
// The plan here is the REAL one (engineGuard → resolveNativeGuardPlan, the real blocked list for a real agent home),
// written by the real codexProbe; the OS sandbox is a stand-in that behaves as Seatbelt does with the cwd (inherits it,
// ignores bwrap's --chdir), and the fake Codex enforces the plan's file grants on its cwd as Seatbelt did.

// Each in its own folder: a grant for the CLI's or the sign-in's folder must not cover the agent's master folder.
const ROOT = tmpDir('upa-prb2-');
const AGENT = path.join(tmpDir('upa-prb2-agent-'), 'Kriya', 'assistant', 'agent');
const BIN = path.join(tmpDir('upa-prb2-bin-'), 'bin');
const CODEX_AUTH = path.join(tmpDir('upa-prb2-auth-'), 'codex-auth');
fs.mkdirSync(BIN, { recursive: true });
fs.mkdirSync(CODEX_AUTH, { recursive: true });
fs.writeFileSync(path.join(CODEX_AUTH, 'auth.json'), '{"tokens":"test"}');

// The Mac's real outputs (REPORT.md, "FAIL root cause").
const MAC_DENIED = 'Error loading configuration: Operation not permitted (os error 1)';
const MAC_SIGNED_IN = 'Logged in using ChatGPT';
const CODEX = path.join(BIN, 'codex');
fs.writeFileSync(
  CODEX,
  `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path');
const plan = JSON.parse(fs.readFileSync(path.join(process.env.CODEX_HOME, '..', 'conf', 'native-guard-engine.json'), 'utf8'));
let cwd = '';
try { cwd = fs.realpathSync(process.cwd()); } catch {}
const under = (p, d) => !!d && (p === d || p.startsWith(d + path.sep));
const granted = [plan.cwd, ...plan.rw, ...plan.ro, ...plan.runtimeRw, ...plan.runtimeRo].some((d) => under(cwd, d));
fs.appendFileSync(${JSON.stringify(path.join(ROOT, 'codex-cwds.txt'))}, cwd + '\\n');
if (!granted) { console.error(${JSON.stringify(MAC_DENIED)}); process.exit(1); }
console.log(${JSON.stringify(MAC_SIGNED_IN)});
`,
  { mode: 0o755 },
);
// Seatbelt-like: the command runs in the cwd it was started in (sandbox-exec has no --chdir).
const SANDBOX = path.join(ROOT, 'sandbox-bin', 'bwrap');
fs.mkdirSync(path.dirname(SANDBOX), { recursive: true });
fs.writeFileSync(SANDBOX, '#!/bin/sh\nwhile [ $# -gt 0 ]; do case "$1" in --) shift; break;; *) shift;; esac; done\n[ $# -eq 0 ] && exit 0\nexec "$@"\n', { mode: 0o755 });

process.env.KRIYA_RUNTIME = 'native';
process.env.UPA_HOME = AGENT;
process.env.UPA_CODEX_AUTH_DIR = CODEX_AUTH;
process.env.UPA_CODEX_BIN = CODEX;
process.env.KRIYA_NATIVE_NO_SCOPE = '1';
process.env.KRIYA_NATIVE_BWRAP = SANDBOX;
process.env.KRIYA_NATIVE_NPROC = '0'; // no user namespace in the stand-in: a cap would count every thread of this user
delete process.env.KRIYA_NATIVE_GUARD;
delete process.env.KRIYA_NATIVE_ENGINE_GUARD;

const ng = await import('../server/nativeguard.ts');
const { paths } = await import('../server/config.ts');
const engines = await import('../server/enginelogin.ts');
const agy = await import('../server/agy.ts');
const skip = process.platform !== 'linux' || !ng.nativeGuardStatus(true).available ? 'needs the Linux guard path (the sandbox is a stand-in)' : false;

test('NAT-PRB2: every probe launch carries its cwd, the one its real guard plan starts in, which the plan grants', { skip }, () => {
  for (const [engine, l, dir] of [
    ['codex', engines.codexProbe(CODEX, ['login', 'status']), paths.session('.codex-probe')],
    ['agy', agy.agyProbe(CODEX, ['models']), paths.session('.agy-probe')],
  ] as const) {
    assert.equal(l.refused, undefined, `${engine}: ${l.refused}`);
    assert.equal(l.cwd, paths.probeCwd(engine), `${engine}: the launch says where to start`);
    const plan = JSON.parse(fs.readFileSync(path.join(dir, 'conf', 'native-guard-engine.json'), 'utf8'));
    assert.equal(plan.cwd, fs.realpathSync(l.cwd!), `${engine}: the plan starts there`);
    assert.ok(!ng.isBlockedPath(plan.cwd, plan.blocked), `${engine}: and it isn't blocked`);
    // What made the bug: the master folder is no grant of the probe's plan.
    const master = fs.realpathSync((fs.mkdirSync(paths.master, { recursive: true }), paths.master));
    const under = (p: string, d: string) => p === d || p.startsWith(d + path.sep);
    assert.ok(![plan.cwd, ...plan.rw, ...plan.ro, ...plan.runtimeRw, ...plan.runtimeRo].some((d: string) => under(master, d)), `${engine}: paths.master is not granted to the probe`);
  }
});

test('NAT-PRB2: codexStatus asks Codex from the probe’s cwd, so a signed-in Codex is “signed in”, not “unknown”', { skip }, async () => {
  fs.rmSync(path.join(ROOT, 'codex-cwds.txt'), { force: true });
  // The real codexProbe; only the stand-in sandbox is handed on (run() gives a session's env, not this test's).
  engines.setCodexProbeLaunch((bin, args) => {
    const l = engines.codexProbe(bin, args);
    return { ...l, env: { ...l.env, KRIYA_NATIVE_BWRAP: SANDBOX, KRIYA_NATIVE_NO_SCOPE: '1' } };
  });
  const s = await engines.codexStatus(true);
  engines.setCodexProbeLaunch(null);
  const cwds = fs.readFileSync(path.join(ROOT, 'codex-cwds.txt'), 'utf8').trim().split('\n');
  assert.equal(cwds[0], fs.realpathSync(paths.probeCwd('codex')), 'run() started Codex in the probe’s cwd');
  assert.equal(s.signedIn, true, `signed in (the Mac: ${MAC_SIGNED_IN}), not null`);
  assert.equal(s.account, 'ChatGPT account');
});

test('the Mac’s real outputs read as before: denied → unknown (null), “Logged in using ChatGPT” → signed in', () => {
  assert.deepEqual(engines.readCodexStatus(1, MAC_DENIED), { signedIn: null, account: null });
  assert.deepEqual(engines.readCodexStatus(0, MAC_SIGNED_IN), { signedIn: true, account: 'ChatGPT account' });
});
