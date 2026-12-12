import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// 0.5.0 blocker (seen on the real Mac on fe49720): at startup "codex unknown, agy unknown". The agy and Codex sign-in
// probes used `state/sessions/.{agy,codex}-probe` as their cwd. That folder sits inside `<agentHome>/state`, which
// alwaysBlockedPaths always blocks, so resolveNativeGuardPlan threw "worker folder … is inside a blocked secret path",
// the probe took the C7 refusal, and Settings said "can't check" on a working machine.
//
// This test uses NO mocked plan: the real engineGuard → resolveNativeGuardPlan with the real blocked-path list for a
// real agent home, then runs the probe through the real kriya-native-shell --plan --exec. Only the OS sandbox binary is
// replaced when the host can't run it (Ubuntu 24.04 without Kriya's profile: bwrap blocked by AppArmor's userns restriction): the stand-in
// honours --chdir and execs the command, so what is checked is Kriya's plan, not the kernel. On a Mac it is the real
// Seatbelt; on a Linux host where bwrap works, the real bwrap.

const ROOT = tmpDir('upa-rc050-probe-');
const AGENT = path.join(ROOT, 'Kriya', 'probe-test');
const BIN = path.join(ROOT, 'bin');
const REAL_AGY_HOME = path.join(ROOT, 'real-home');
const CODEX_AUTH = path.join(ROOT, 'codex-auth');
fs.mkdirSync(BIN, { recursive: true });
fs.mkdirSync(path.join(REAL_AGY_HOME, '.gemini'), { recursive: true });
fs.mkdirSync(CODEX_AUTH, { recursive: true });
fs.writeFileSync(path.join(CODEX_AUTH, 'auth.json'), '{"chatgpt":true}');

// A fake engine CLI: says where it runs and with which HOME / CODEX_HOME.
const fakeEngine = (name: string) => {
  const f = path.join(BIN, name);
  fs.writeFileSync(f, `#!/bin/sh\nprintf '{"engine":"${name}","cwd":"%s","home":"%s","codexHome":"%s"}\\n' "$(pwd -P)" "$HOME" "$CODEX_HOME"\n`, { mode: 0o755 });
  return f;
};
const AGY = fakeEngine('agy');
const CODEX = fakeEngine('codex');

process.env.KRIYA_RUNTIME = 'native';
process.env.UPA_HOME = AGENT;
process.env.UPA_AGY_HOME = REAL_AGY_HOME;
process.env.UPA_CODEX_AUTH_DIR = CODEX_AUTH;
process.env.KRIYA_NATIVE_NO_SCOPE = '1';
delete process.env.KRIYA_NATIVE_GUARD;
delete process.env.KRIYA_NATIVE_ENGINE_GUARD;

const ng = await import('../server/nativeguard.ts');
if (process.platform === 'linux' && !ng.nativeGuardStatus(true).available) {
  const bw = path.join(ROOT, 'sandbox-bin', 'bwrap');
  fs.mkdirSync(path.dirname(bw), { recursive: true });
  fs.writeFileSync(
    bw,
    '#!/bin/sh\ncd_to=\nwhile [ $# -gt 0 ]; do case "$1" in --) shift; break;; --chdir) cd_to=$2; shift 2;; *) shift;; esac; done\n' +
      '[ $# -eq 0 ] && exit 0\n[ -n "$cd_to" ] && { cd "$cd_to" || exit 97; }\nexec "$@"\n',
    { mode: 0o755 },
  );
  process.env.KRIYA_NATIVE_BWRAP = bw;
}
const { paths } = await import('../server/config.ts');
const agy = await import('../server/agy.ts');
const engines = await import('../server/enginelogin.ts');
const { sessionHome } = await import('../server/agyproto.ts');

const guardUsable = ng.nativeGuardStatus(true).available;
const skip = !['linux', 'darwin'].includes(process.platform) || !guardUsable ? 'needs a usable native guard (Linux or macOS)' : false;

function checkPlan(stateDir: string) {
  const plan = JSON.parse(fs.readFileSync(path.join(stateDir, 'conf', 'native-guard-engine.json'), 'utf8'));
  const state = fs.realpathSync(paths.state);
  assert.ok(plan.blocked.includes(state), `the real blocked list has ${state}`);
  assert.ok(!ng.isBlockedPath(plan.cwd, plan.blocked), `the probe's cwd ${plan.cwd} is not blocked`);
  assert.ok(plan.runtimeRw.includes(fs.realpathSync(stateDir)), 'its session state folder is bound, as a session’s');
  return plan;
}

function run(l: { file: string; args: string[]; env: Record<string, string> }) {
  const r = spawnSync(l.file, l.args, { encoding: 'utf8', env: { ...process.env, ...l.env }, timeout: 60_000 });
  assert.equal(r.status, 0, `the guarded probe ran: ${r.stderr}`);
  return JSON.parse(r.stdout.trim().split('\n').pop()!);
}

test('rc050: the agy probe runs under the real guard plan (not refused), HOME and state as a session, cwd outside state/', { skip }, () => {
  const l = agy.agyProbe(AGY, ['models']);
  assert.equal(l.refused, undefined, `refused: ${l.refused}`);
  assert.equal(l.guarded, true);
  const dir = paths.session('.agy-probe');
  const plan = checkPlan(dir);
  assert.equal(plan.cwd, fs.realpathSync(paths.probeCwd('agy')));
  const out = run(l);
  assert.equal(out.cwd, fs.realpathSync(paths.probeCwd('agy')));
  assert.equal(out.home, sessionHome(dir), 'the HOME a session of this engine gets');
});

test('rc050: the Codex probe runs under the real guard plan (not refused), CODEX_HOME as a session, cwd outside state/', { skip }, () => {
  const l = engines.codexProbe(CODEX, ['login', 'status']);
  assert.equal(l.refused, undefined, `refused: ${l.refused}`);
  assert.equal(l.guarded, true);
  const dir = paths.session('.codex-probe');
  checkPlan(dir);
  const out = run(l);
  assert.equal(out.cwd, fs.realpathSync(paths.probeCwd('codex')));
  assert.equal(out.codexHome, path.join(dir, 'codex'));
});

test('rc050: a cwd inside state/ is still refused by the real plan (the guard rule the probes must respect)', { skip }, () => {
  const dir = paths.session('.agy-probe');
  assert.throws(
    () => ng.resolveNativeGuardPlan({ id: 'x', cwd: dir, progs: [] }, { role: 'engine' }),
    /inside a blocked secret path/,
  );
});
