import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

// W2 · Native Security, Vault & Sandbox Hardening — one test (or more) per audit finding S1–S16
// (docs: /shared/host-jobs/native-only-audit/REPORT.md, Category 3). Exfiltration-style checks run the real wrapper
// (bin/kriya-native-shell.mjs), the real egress proxy, real git and real sh; the OS sandboxes themselves are faked
// with a pass-through "bwrap" where this host's kernel refuses unprivileged user namespaces.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-w2-'));
const FAKE_HOME = path.join(ROOT, 'home');
const AGENT_HOME = path.join(FAKE_HOME, 'Kriya', 'w2', 'agent');
for (const d of [FAKE_HOME, AGENT_HOME, path.join(FAKE_HOME, '.ssh'), path.join(FAKE_HOME, '.claude'), path.join(FAKE_HOME, '.codex')]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(FAKE_HOME, '.ssh', 'id_ed25519'), 'PRIVATE KEY');
fs.writeFileSync(path.join(FAKE_HOME, '.claude', '.credentials.json'), '{"token":"claude"}');
fs.writeFileSync(path.join(FAKE_HOME, '.codex', 'auth.json'), '{"token":"codex"}');
for (const k of ['KRIYA_ONE_VAULT_KEY_FILE', 'KRIYA_NATIVE_GUARD', 'KRIYA_ONE_CONTAINER', 'KRIYA_EGRESS_PROXY_URL', 'KRIYA_NATIVE_ENGINE_GUARD', 'UPA_SECRETS_FILE']) delete process.env[k];
Object.assign(process.env, { HOME: FAKE_HOME, KRIYA_MODE: 'one', KRIYA_RUNTIME: 'native', UPA_HOME: AGENT_HOME, UPA_AGENT_NAME: 'W2', UPA_CODEX_AUTH_DIR: path.join(FAKE_HOME, '.codex') });

const ng = await import('../server/nativeguard.ts');
const kc = await import('../server/keychain.ts');
const eg = await import('../server/engineguard.ts');
const ep = await import('../server/egressproxy.ts');
const { hardenedGitArgs } = await import('../server/safeenv.ts');
const { config, paths } = await import('../server/config.ts');

after(() => {
  ng.registerNativeGuardBackend('linux', REAL_LINUX);
  fs.rmSync(ROOT, { recursive: true, force: true });
  // Fetch/keep-alive sockets from the S6/S10 servers can outlive the file; results are already reported by now.
  setTimeout(() => process.exit(process.exitCode ?? 0), 2000).unref();
});

/** A platform backend whose probe says what we want (the real one is used for buildCommand). */
function fakeBackend(available: boolean): import('../server/nativeguard.ts').NativeGuardBackend {
  const real = REAL_LINUX;
  return {
    id: 'bwrap',
    platform: 'linux',
    probe: () => ({
      platform: 'linux',
      available,
      backend: available ? 'bwrap' : 'none',
      mode: process.env.KRIYA_NATIVE_GUARD === 'unguarded' ? 'unguarded' : 'guard',
      bwrap: available ? 'usable' : 'blocked',
      seccomp: true,
      systemdScope: false,
      reason: available ? 'Bubblewrap + seccomp ready (test)' : 'bubblewrap blocked by AppArmor (test)',
      hint: available ? '' : ng.BWRAP_APPARMOR_FIX,
      blockedPaths: ['/x'],
    }),
    buildCommand: (plan, argv, env, fd) => real.buildCommand(plan, argv, env, fd),
  };
}
const REAL_LINUX = ng.getNativeGuardBackend('linux')!;
const useBackend = (available: boolean) => {
  ng.registerNativeGuardBackend('linux', fakeBackend(available));
  ng.nativeGuardStatus(true);
};

/** A pass-through "bwrap": records its argv and open FDs, then runs what follows `--` (no namespaces). */
const FAKE_BIN = path.join(ROOT, 'bin');
fs.mkdirSync(FAKE_BIN, { recursive: true });
const FAKE_BWRAP = path.join(FAKE_BIN, 'bwrap');
const FAKE_SD = path.join(FAKE_BIN, 'systemd-run');
fs.writeFileSync(
  FAKE_BWRAP,
  `#!/bin/sh\nprintf '%s\\n' "$@" > "$KRIYA_TEST_BWRAP_LOG"\nls /proc/$$/fd >> "$KRIYA_TEST_BWRAP_LOG.fds" 2>/dev/null\nwhile [ "$#" -gt 0 ]; do if [ "$1" = "--" ]; then shift; exec "$@"; fi; shift; done\nexit 99\n`,
  { mode: 0o755 },
);
fs.writeFileSync(FAKE_SD, `#!/bin/sh\necho "$@" > "$KRIYA_TEST_BWRAP_LOG.sd"\nwhile [ "$#" -gt 0 ]; do if [ "$1" = "--" ]; then shift; exec "$@"; fi; shift; done\nexit 98\n`, { mode: 0o755 });

function runShell(planFile: string, args: string[], env: Record<string, string> = {}) {
  const log = path.join(ROOT, `bw-${Math.random().toString(36).slice(2)}.log`);
  const r = spawnSync(process.execPath, [path.join(REPO, 'bin', 'kriya-native-shell.mjs'), ...args], {
    encoding: 'utf8',
    timeout: 30_000,
    env: { ...process.env, KRIYA_NATIVE_BWRAP: FAKE_BWRAP, KRIYA_NATIVE_SYSTEMD_RUN: FAKE_SD, KRIYA_TEST_BWRAP_LOG: log, KRIYA_NATIVE_PLAN: planFile, ...env },
  });
  const read = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');
  return { ...r, bwrapArgs: read(log).split('\n'), fds: read(`${log}.fds`), sd: read(`${log}.sd`) };
}

function writePlan(plan: object): string {
  const f = path.join(ROOT, `plan-${Math.random().toString(36).slice(2)}.json`);
  fs.writeFileSync(f, JSON.stringify(plan));
  return f;
}

// ---------------------------------------------------------------- S1 vault key in the OS keyring

describe('S1 · vault master key in the OS keyring (keychain.ts + onevault.ts)', () => {
  /** An in-memory Secret Service / Keychain / PowerShell, recording every argv and stdin. */
  function fakeKeyring() {
    const store = new Map<string, string>();
    const calls: { file: string; args: string[]; input?: string }[] = [];
    const runner: import('../server/keychain.ts').Runner = (file, args, input) => {
      calls.push({ file, args, input });
      const b = path.basename(file);
      if (b === 'secret-tool') {
        const key = args.filter((a) => !a.startsWith('--label')).slice(1).join('|');
        if (args[0] === 'store') return (store.set(key, (input ?? '').trim()), { status: 0, stdout: '', stderr: '' });
        if (args[0] === 'lookup') return store.has(key) ? { status: 0, stdout: store.get(key)!, stderr: '' } : { status: 1, stdout: '', stderr: '' };
        if (args[0] === 'clear') return (store.delete(key), { status: 0, stdout: '', stderr: '' });
      }
      if (b === 'security') {
        if (args[0] === '-i') {
          const m = (input ?? '').match(/-s "([^"]+)".*-w "([0-9a-f]+)"/);
          if (m) store.set(m[1]!, m[2]!);
          return { status: 0, stdout: '', stderr: '' };
        }
        if (args[0] === 'find-generic-password') {
          const svc = args[args.indexOf('-s') + 1]!;
          return store.has(svc) ? { status: 0, stdout: `${store.get(svc)}\n`, stderr: '' } : { status: 44, stdout: '', stderr: 'The specified item could not be found in the keychain.' };
        }
      }
      if (b === 'powershell.exe') {
        if (args.join(' ').includes('::Protect(')) return { status: 0, stdout: Buffer.from(`DPAPI:${(input ?? '').trim()}`).toString('base64'), stderr: '' };
        const dec = Buffer.from((input ?? '').trim(), 'base64').toString();
        return dec.startsWith('DPAPI:') ? { status: 0, stdout: dec.slice(6), stderr: '' } : { status: 1, stdout: '', stderr: 'CryptographicException' };
      }
      return { status: 127, stdout: '', stderr: 'unknown' };
    };
    return { store, calls, runner };
  }

  test('an existing .one/vault.key migrates into the keyring once (read back, then deleted) and the vault still opens', async () => {
    const one = await import('../server/one.ts');
    one.init();
    const v = await import('../server/onevault.ts');
    const fk = fakeKeyring();
    kc.setKeychainRunner(fk.runner);
    try {
      // 1. An install from before: the key in a file next to the vault.
      process.env.KRIYA_VAULT_KEYSTORE = 'file';
      v._resetKey();
      const id = 'e-w2';
      const sealed = v.seal(id, 'password', 'hunter2-w2');
      const keyFile = v._files().key;
      assert.ok(fs.existsSync(keyFile), 'legacy key file made');
      const legacy = fs.readFileSync(keyFile);
      assert.equal(v.vaultKeyStatus().kind, 'file');
      // 2. Kriya with a keyring: the key moves in, the file goes, the sealed value still opens.
      process.env.KRIYA_VAULT_KEYSTORE = 'secret-service';
      process.env.KRIYA_SECRET_TOOL_BIN = path.join(FAKE_BIN, 'secret-tool');
      v._resetKey();
      assert.equal(v.open(id, sealed), 'hunter2-w2');
      assert.equal(fs.existsSync(keyFile), false, 'S1: vault.key removed from the data folder after migration');
      assert.equal([...fk.store.values()][0], legacy.toString('hex'), 'the same key, now in the keyring');
      assert.ok(fk.calls.some((c) => c.args[0] === 'store' && c.input?.trim() === legacy.toString('hex')), 'key sent on stdin');
      assert.ok(!fk.calls.some((c) => c.args.includes(legacy.toString('hex'))), 'S1: the key never appears in argv');
      const st = v.vaultKeyStatus();
      assert.equal(st.kind, 'linux-secret-service');
      assert.equal(st.osProtected, true);
      // 3. After a restart: read from the keyring, no file reappears.
      v._resetKey();
      assert.equal(v.open(id, sealed), 'hunter2-w2');
      assert.equal(fs.existsSync(keyFile), false);
      // 4. A keyring that fails: honest file fallback, never a new key over sealed values.
      kc.setKeychainRunner(() => ({ status: 1, stdout: '', stderr: 'Cannot autolaunch D-Bus without X11 $DISPLAY' }));
      v._resetKey();
      assert.throws(() => v.open(id, sealed), 'the keyring key is not reachable: the value does not open with any other key');
      assert.equal(v.vaultKeyStatus().kind, 'file');
      assert.match(v.vaultKeyStatus().note, /no OS keyring|unavailable/);
    } finally {
      kc.setKeychainRunner(null);
      delete process.env.KRIYA_VAULT_KEYSTORE;
      delete process.env.KRIYA_SECRET_TOOL_BIN;
      v._resetKey();
    }
  });

  test('macOS Keychain: service in.getkriya.one.vault.<instance>, value over `security -i` stdin, not argv', () => {
    const fk = fakeKeyring();
    kc.setKeychainRunner(fk.runner);
    try {
      const s = kc.macKeychainStore(AGENT_HOME, '/usr/bin/security');
      assert.equal(s.get(), null, 'errSecItemNotFound → null');
      const key = Buffer.alloc(32, 7);
      s.set(key);
      assert.deepEqual(s.get(), key);
      const add = fk.calls.find((c) => c.args[0] === '-i')!;
      assert.match(add.input!, new RegExp(`add-generic-password -U -s "${kc.serviceName(AGENT_HOME).replace(/\./g, '\\.')}"`));
      assert.ok(kc.serviceName(AGENT_HOME).startsWith('in.getkriya.one.vault.'));
      assert.ok(!fk.calls.some((c) => c.args.includes(key.toString('hex'))), 'never in argv');
    } finally {
      kc.setKeychainRunner(null);
    }
  });

  test('Windows DPAPI: vault.key.dpapi holds only the protected blob (CurrentUser scope)', () => {
    const fk = fakeKeyring();
    kc.setKeychainRunner(fk.runner);
    const blob = path.join(ROOT, 'vault.key.dpapi');
    try {
      const s = kc.dpapiStore(blob);
      assert.equal(s.get(), null);
      const key = Buffer.alloc(32, 9);
      s.set(key);
      assert.ok(!fs.readFileSync(blob, 'utf8').includes(key.toString('hex')), 'the blob is not the key');
      assert.deepEqual(s.get(), key);
      assert.ok(fk.calls.every((c) => !c.args.includes(key.toString('hex'))));
      assert.ok(fk.calls.some((c) => c.args.join(' ').includes('DataProtectionScope]::CurrentUser')));
    } finally {
      kc.setKeychainRunner(null);
    }
  });

  test('store selection: native picks the OS store; the container and KRIYA_VAULT_KEYSTORE=file keep the file', () => {
    assert.equal(kc.osKeyStore('/x', { KRIYA_RUNTIME: 'native' }, 'darwin')?.kind, 'macos-keychain');
    assert.equal(kc.osKeyStore('/x', { KRIYA_RUNTIME: 'container', KRIYA_ONE_CONTAINER: '1' }, 'darwin'), null);
    assert.equal(kc.osKeyStore('/x', { KRIYA_RUNTIME: 'native', KRIYA_VAULT_KEYSTORE: 'file' }, 'darwin'), null);
    // Linux without a session bus (headless): honest file fallback.
    assert.equal(kc.osKeyStore('/x', { KRIYA_RUNTIME: 'native' }, 'linux'), null);
  });
});

// ---------------------------------------------------------------- S2/S3/S4 every engine guarded, fail closed

describe('S2/S3/S4 · every engine in the native guard, fail closed', () => {
  const ENGINES = ['claude', 'codex', 'agy', 'opencode', 'oss'] as const;

  test('S4: guard unusable → NativeGuardUnavailableError with the exact fix (no silent unguarded start)', () => {
    useBackend(false);
    for (const engine of ENGINES) {
      const stateDir = path.join(AGENT_HOME, 'state', 'sessions', `w-${engine}`);
      fs.mkdirSync(stateDir, { recursive: true });
      assert.throws(
        () => eg.engineGuard({ engine, name: `w-${engine}`, cwd: path.join(AGENT_HOME, 'workspaces', engine), addDirs: [], stateDir }),
        (e: Error) => e.name === 'NativeGuardUnavailableError' && /apparmor/i.test(e.message) && /KRIYA_NATIVE_GUARD=unguarded/.test(e.message),
        engine,
      );
    }
    assert.throws(() => ng.requireNativeGuard(), /native guard is unavailable/);
  });

  test('S4: only the explicit KRIYA_NATIVE_GUARD=unguarded opt-in starts without the guard', () => {
    useBackend(false);
    process.env.KRIYA_NATIVE_GUARD = 'unguarded';
    try {
      const g = eg.engineGuard({ engine: 'codex', name: 'w-ung', cwd: path.join(AGENT_HOME, 'workspaces', 'u'), addDirs: [], stateDir: path.join(AGENT_HOME, 'state', 'sessions', 'w-ung') });
      assert.equal(g.mode, 'unguarded');
      assert.deepEqual(g.wrapArgv(['codex']), ['codex']);
    } finally {
      delete process.env.KRIYA_NATIVE_GUARD;
    }
  });

  test('S2/S3: Claude, Codex, Antigravity, OpenCode and OSS engines run INSIDE an engine plan; commands in a stricter shell plan', () => {
    useBackend(true);
    for (const engine of ENGINES) {
      const stateDir = path.join(AGENT_HOME, 'state', 'sessions', `w-${engine}`);
      fs.mkdirSync(stateDir, { recursive: true });
      const cwd = path.join(AGENT_HOME, 'workspaces', engine);
      fs.mkdirSync(cwd, { recursive: true });
      const g = eg.engineGuard({ engine, name: `w-${engine}`, cwd, addDirs: [], stateDir, bin: process.execPath });
      assert.equal(g.mode, 'guard', engine);
      assert.equal(g.engineWrapped, true, `${engine}: the engine process itself is guarded`);
      const argv = g.wrapArgv(['engine-bin', '--flag']);
      assert.deepEqual(argv.slice(1, 6), [paths.nativeShell, '--plan', g.enginePlanFile, '--exec', '--'], engine);
      assert.deepEqual(argv.slice(-2), ['engine-bin', '--flag']);
      assert.match(g.wrapCmd('codex exec -'), /kriya-native-shell\.mjs' '--plan' '.*native-guard-engine\.json' -c 'codex exec -'/);
      // NAT-SEC4: under a name engines accept for a shell (a bash), running kriya-native-shell.mjs.
      assert.equal(g.env.CLAUDE_CODE_SHELL, paths.nativeShellBash);
      assert.equal(g.env.SHELL, paths.nativeShellBash);
      const shellPlan = JSON.parse(fs.readFileSync(g.shellPlanFile!, 'utf8'));
      const enginePlan = JSON.parse(fs.readFileSync(g.enginePlanFile!, 'utf8'));
      assert.equal(shellPlan.role, 'shell');
      assert.equal(enginePlan.role, 'engine');
      // Both hide the user's keys and Kriya's vault/state.
      for (const p of [shellPlan, enginePlan]) {
        assert.ok(ng.isBlockedPath(path.join(FAKE_HOME, '.ssh', 'id_ed25519'), p.blocked), `${engine} ${p.role}: ~/.ssh blocked`);
        assert.ok(ng.isBlockedPath(path.join(AGENT_HOME, '.one', 'vault.json'), p.blocked), `${engine} ${p.role}: vault blocked`);
      }
      // The engine may write its own session state; its commands may not.
      assert.ok(enginePlan.runtimeRw.includes(fs.realpathSync(stateDir)), `${engine}: state dir rw for the engine`);
      assert.ok(!shellPlan.runtimeRw.includes(fs.realpathSync(stateDir)), `${engine}: state dir not for commands`);
    }
  });

  test('S2: per-engine sign-in allowlist — Claude reads its own credentials, its commands never; Codex the same for auth.json', () => {
    useBackend(true);
    const mk = (engine: 'claude' | 'codex') => {
      const stateDir = path.join(AGENT_HOME, 'state', 'sessions', `a-${engine}`);
      fs.mkdirSync(stateDir, { recursive: true });
      const g = eg.engineGuard({ engine, name: `a-${engine}`, cwd: path.join(AGENT_HOME, 'workspaces', `a-${engine}`), addDirs: [], stateDir });
      return { shell: g.shellPlan!, engine: g.enginePlan! };
    };
    const c = mk('claude');
    const cred = path.join(FAKE_HOME, '.claude', '.credentials.json');
    assert.ok(!ng.isBlockedPath(cred, c.engine.blocked), 'Claude engine reads its sign-in');
    assert.ok(ng.isBlockedPath(cred, c.shell.blocked), 'Claude commands never do');
    assert.ok(c.engine.runtimeRw.includes(fs.realpathSync(path.join(FAKE_HOME, '.claude'))));
    const x = mk('codex');
    const auth = path.join(FAKE_HOME, '.codex', 'auth.json');
    assert.ok(!ng.isBlockedPath(auth, x.engine.blocked), 'Codex engine reads auth.json');
    assert.ok(ng.isBlockedPath(path.join(FAKE_HOME, '.ssh'), x.engine.blocked), 'but never ~/.ssh');
    assert.ok(!ng.isBlockedPath(path.join(FAKE_HOME, '.claude', '.credentials.json'), x.engine.blocked) === false, 'nor another engine’s sign-in');
  });

  test('S2: engine seccomp profile lets the nested shell sandbox mount; the shell profile denies mount', () => {
    const shell = ng.buildSeccompFilter('arm64', 'shell')!;
    const engine = ng.buildSeccompFilter('arm64', 'engine')!;
    const nrs = (b: Buffer) => {
      const out: number[] = [];
      for (let i = 0; i < b.length; i += 8) if (b.readUInt16LE(i) === 0x15) out.push(b.readUInt32LE(i + 4));
      return out;
    };
    assert.ok(nrs(shell).includes(40), 'shell: mount(40) denied');
    assert.ok(!nrs(engine).includes(40), 'engine: mount allowed for the nested sandbox');
    for (const keyctl of [219, 217, 218]) assert.ok(nrs(engine).includes(keyctl), 'engine: keyring syscalls still denied');
  });

  test('S2 (macOS): Claude Code is not wrapped (Keychain sign-in), its commands are; the others are wrapped', () => {
    assert.equal(eg.engineWrapWanted('claude', 'darwin', {}), false);
    for (const e of ['codex', 'agy', 'opencode', 'oss'] as const) assert.equal(eg.engineWrapWanted(e, 'darwin', {}), true, e);
    assert.equal(eg.engineWrapWanted('claude', 'linux', {}), true);
    assert.equal(eg.engineWrapWanted('claude', 'win32', {}), true);
  });

  test('S3: every engine start path is wired through engineGuard (direct host wrap + tmux wrapCmd)', () => {
    for (const f of ['codex', 'agy', 'opencode', 'osssession']) {
      const src = fs.readFileSync(path.join(REPO, 'server', `${f}.ts`), 'utf8');
      assert.match(src, /engineGuard\(\{ engine: '(codex|agy|opencode|oss)'/, f);
      assert.match(src, /wrap: guard\.wrapArgv/, `${f}: direct host wraps the engine`);
      assert.match(src, /guard\.wrapCmd\(cmd\)/, `${f}: tmux turn script wrapped`);
      assert.match(src, /Object\.assign\(sessionEnv, guard\.env\)/, `${f}: guarded shell env`);
    }
    const s = fs.readFileSync(path.join(REPO, 'server', 'session.ts'), 'utf8');
    assert.match(s, /engineGuard\(\{\s*engine: 'claude'/);
    assert.match(s, /guard\.wrapArgv\(args\)/);
    assert.doesNotMatch(s, /if \(isNative\(\) && nativeGuardStatus\(\)\.available\)/, 'S4: no more fail-open branch');
    const apps = fs.readFileSync(path.join(REPO, 'server', 'apps.ts'), 'utf8');
    assert.match(apps, /requireNativeGuard\(/, 'S4: tool/canvas app backends fail closed too');
  });

  test('S2: DirectSessionHost runs the wrapped argv and maps a missing engine (127) to its "not installed" exit', async () => {
    const { DirectSessionHost } = await import('../server/sessionhost.ts');
    const host = new DirectSessionHost();
    const dir = fs.mkdtempSync(path.join(ROOT, 'dh-'));
    const exitFile = path.join(dir, 'exit');
    await host.startDirect('w2-wrap', {
      file: 'some-engine',
      args: ['--x'],
      cwd: dir,
      env: {},
      stdoutFile: path.join(dir, 'out'),
      stderrFile: path.join(dir, 'err'),
      exitFile,
      missingExitCode: 42,
      missingMessage: 'Engine not found: some-engine',
      wrap: (argv) => [process.execPath, '-e', `console.log(JSON.stringify(process.argv.slice(1))); process.exit(127)`, '--', ...argv],
    });
    for (let i = 0; i < 100 && !fs.existsSync(exitFile); i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(fs.readFileSync(exitFile, 'utf8').trim(), '42');
    assert.match(fs.readFileSync(path.join(dir, 'out'), 'utf8'), /some-engine.*--x/);
    assert.match(fs.readFileSync(path.join(dir, 'err'), 'utf8'), /Engine not found/);
    await host.killAll();
  });

  test('S2: the wrapper refuses a missing engine binary with 127 before starting any sandbox', () => {
    const plan = ng.resolveNativeGuardPlan({ id: 'miss', cwd: path.join(AGENT_HOME, 'workspaces', 'miss') }, { role: 'engine' });
    const r = runShell(writePlan(plan), ['--exec', '--', 'definitely-not-an-engine-w2']);
    assert.equal(r.status, 127);
    assert.match(r.stderr, /command not found/);
  });
});

// ---------------------------------------------------------------- S5 Seatbelt

describe('S5 · macOS Seatbelt: no Keychain (securityd) for shells', () => {
  const plan = (role: 'shell' | 'engine', keychain = false) =>
    ng.resolveNativeGuardPlan({ id: 's5', cwd: path.join(AGENT_HOME, 'workspaces', 's5') }, { role, keychain }, process.env, 'darwin');

  test('shell profile: no com.apple.SecurityServer allow; explicit deny of securityd and /usr/bin/security', () => {
    const sb = ng.buildSeatbeltProfile(plan('shell'));
    const allow = sb.split('\n').find((l) => l.startsWith('(allow mach-lookup'))!;
    assert.ok(!allow.includes('com.apple.SecurityServer'), 'S5: SecurityServer not allowed');
    assert.ok(!allow.includes('com.apple.securityd.xpc'));
    assert.ok(allow.includes('com.apple.trustd.agent'), 'TLS trust still works');
    assert.match(sb, /\(deny mach-lookup \(global-name "com\.apple\.SecurityServer" "com\.apple\.securityd\.xpc"\)\)/);
    assert.match(sb, /\(deny process-exec \(literal "\/usr\/bin\/security"\)\)/);
    assert.ok(sb.indexOf('(deny process-exec') > sb.indexOf('(allow process-exec'), 'deny comes after allow (last match wins)');
  });

  test('a shell plan can never ask for the Keychain; only an engine plan that needs its Keychain sign-in', () => {
    assert.equal(plan('shell', true).keychain, false);
    const eng = ng.buildSeatbeltProfile(plan('engine', true));
    assert.ok(eng.split('\n').find((l) => l.startsWith('(allow mach-lookup'))!.includes('com.apple.SecurityServer'));
    assert.doesNotMatch(eng, /deny process-exec/);
  });
});

// ---------------------------------------------------------------- S7 Windows guard

describe('S7 · Windows kriya-win-guard: AppContainer for shells, fail closed, honest labels', () => {
  test('isolation per role: shells AppContainer (or the strongest probed), engines/apps restricted (they need loopback)', () => {
    const p = (role: 'shell' | 'engine' | 'app', winIsolation?: string) => ({ role, winIsolation });
    assert.equal(ng.winGuardIsolation(p('shell'), {}), 'appcontainer');
    assert.equal(ng.winGuardIsolation(p('shell', 'lowil'), {}), 'lowil');
    assert.equal(ng.winGuardIsolation(p('engine'), {}), 'restricted');
    assert.equal(ng.winGuardIsolation(p('app'), {}), 'restricted');
    const plan = ng.resolveNativeGuardPlan({ id: 'w', cwd: 'C:\\Users\\u\\Kriya\\w' }, { role: 'shell' }, { USERPROFILE: 'C:\\Users\\u' }, 'win32', 'C:\\Users\\u\\Kriya\\agent', '');
    assert.deepEqual(ng.winGuardArgs(plan, ['cmd.exe'], 'C:\\plan.json').slice(0, 4), ['--isolation', 'appcontainer', '--plan', 'C:\\plan.json']);
  });

  test('win-guard Go sources fail closed (no silent CreateProcess fallback) and probe reports fileIsolation honestly', () => {
    const dir = path.join(REPO, 'host', 'cmd', 'kriya-win-guard');
    const src = fs.readdirSync(dir).filter((f) => f.endsWith('.go')).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
    assert.match(src, /FAIL-CLOSED/);
    assert.match(src, /json:"fileIsolation"/);
    assert.match(src, /json:"appContainer"/);
    assert.match(src, /PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES|procThreadAttributeSecurityCapabilities/i);
  });

  test('go build (GOOS=windows amd64) + go test of host/cmd/kriya-win-guard', { skip: !goBin() && 'no Go toolchain on this machine' }, () => {
    const go = goBin()!;
    const env = { ...process.env, GOFLAGS: '-mod=mod', GOTOOLCHAIN: 'local', CGO_ENABLED: '0' };
    const out = path.join(ROOT, 'kriya-win-guard.exe');
    const b = spawnSync(go, ['build', '-o', out, './cmd/kriya-win-guard/'], { cwd: path.join(REPO, 'host'), env: { ...env, GOOS: 'windows', GOARCH: 'amd64' }, encoding: 'utf8', timeout: 300_000 });
    assert.equal(b.status, 0, b.stderr);
    const t = spawnSync(go, ['test', './cmd/kriya-win-guard/...'], { cwd: path.join(REPO, 'host'), env, encoding: 'utf8', timeout: 300_000 });
    assert.equal(t.status, 0, t.stdout + t.stderr);
  });
});

function goBin(): string | null {
  for (const c of [process.env.KRIYA_GO_BIN, '/usr/local/go/bin/go', path.join(os.homedir(), 'go', 'bin', 'go'), path.join(os.homedir(), '.local', 'opt', 'kriya-security', 'go', 'bin', 'go')]) {
    if (c && fs.existsSync(c)) return c;
  }
  const r = spawnSync('go', ['version'], { encoding: 'utf8' });
  return r.status === 0 ? 'go' : null;
}

// ---------------------------------------------------------------- S6 egress proxy

describe('S6 · native egress proxy: cloud metadata, LAN and off-list destinations blocked', () => {
  test('address classes', () => {
    assert.equal(ep.classifyAddress('169.254.169.254'), 'metadata');
    assert.equal(ep.classifyAddress('::ffff:169.254.169.254'), 'metadata');
    assert.equal(ep.classifyAddress('fd00:ec2::254'), 'metadata');
    assert.equal(ep.classifyAddress('192.168.1.1'), 'private');
    assert.equal(ep.classifyAddress('10.1.2.3'), 'private');
    assert.equal(ep.classifyAddress('172.20.0.1'), 'private');
    assert.equal(ep.classifyAddress('100.64.0.1'), 'private');
    assert.equal(ep.classifyAddress('127.0.0.1'), 'loopback');
    assert.equal(ep.classifyAddress('104.16.0.1'), 'public');
  });

  test('a running proxy refuses 169.254.169.254, metadata.google.internal, 192.168.1.1 and DNS that resolves to them; forwards an allowed site', async () => {
    const target = http.createServer((req, res) => res.end(`hello ${req.url}`));
    await new Promise<void>((r) => target.listen(0, '127.0.0.1', () => r()));
    const tport = (target.address() as net.AddressInfo).port;
    // registry.npmjs.test → the local test server (stands in for the public internet); evil.test → metadata (rebinding).
    const resolver = async (h: string) => (h === 'registry.npmjs.test' ? ['127.0.0.1'] : h === 'evil.test' ? ['169.254.169.254'] : net.isIP(h) ? [h] : ['93.184.216.34']);
    const proxy = await ep.startEgressProxy({ allowLan: false, allow: [], loopbackPorts: [tport] }, { resolver });
    try {
      const viaProxy = (url: string) =>
        new Promise<{ status: number; body: string }>((resolve, reject) => {
          const u = new URL(url);
          const req = http.request({ host: '127.0.0.1', port: proxy.port, method: 'GET', path: url, headers: { host: u.host } }, (res) => {
            let body = '';
            res.on('data', (c) => (body += c));
            res.on('end', () => resolve({ status: res.statusCode!, body }));
          });
          req.on('error', reject);
          req.end();
        });
      const connect = (hostport: string) =>
        new Promise<string>((resolve) => {
          const s = net.connect(proxy.port, '127.0.0.1', () => s.write(`CONNECT ${hostport} HTTP/1.1\r\nHost: ${hostport}\r\n\r\n`));
          let buf = '';
          s.on('data', (d) => {
            buf += d;
            if (buf.includes('\r\n\r\n')) (s.destroy(), resolve(buf.split('\r\n')[0]!));
          });
          s.on('error', () => resolve(buf));
        });
      for (const u of ['http://169.254.169.254/latest/meta-data/', 'http://metadata.google.internal/computeMetadata/v1/', 'http://192.168.1.1/', 'http://evil.test/']) {
        const r = await viaProxy(u);
        assert.equal(r.status, 403, u);
        assert.match(r.body, /blocked/);
      }
      assert.match(await connect('169.254.169.254:443'), /403/);
      assert.match(await connect('192.168.1.1:443'), /403/);
      assert.match(await connect(`127.0.0.1:${tport + 1}`), /403/, 'other loopback services are not reachable');
      const ok = await viaProxy(`http://registry.npmjs.test:${tport}/pkg`);
      assert.equal(ok.status, 200);
      assert.equal(ok.body, 'hello /pkg');
      assert.match(await connect(`registry.npmjs.test:${tport}`), /200/);
      assert.ok(proxy.refusals.length >= 6);
    } finally {
      await proxy.close();
      target.closeAllConnections();
      target.close();
    }
  });

  test('allowlist mode: only listed hosts', () => {
    const pol = { allowLan: false, allow: ['registry.npmjs.org', '*.github.com'], loopbackPorts: [] };
    assert.equal(ep.decideEgress('registry.npmjs.org', 443, ['104.16.0.1'], pol).ok, true);
    assert.equal(ep.decideEgress('api.github.com', 443, ['140.82.0.1'], pol).ok, true);
    assert.equal(ep.decideEgress('example.com', 443, ['93.184.216.34'], pol).ok, false);
    assert.equal(ep.decideEgress('192.168.1.1', 80, ['192.168.1.1'], { ...pol, allow: [], allowLan: true }).ok, true, 'LAN when allowed');
  });

  test('guarded env points HTTP(S)_PROXY at the proxy (shell and engine); loopback stays direct', () => {
    const plan = ng.resolveNativeGuardPlan({ id: 'px', cwd: path.join(AGENT_HOME, 'workspaces', 'px') }, { role: 'shell' });
    const env = ng.guardedEnv({ PATH: '/usr/bin' }, plan, 'http://127.0.0.1:5999');
    assert.equal(env.HTTPS_PROXY, 'http://127.0.0.1:5999');
    assert.equal(env.http_proxy, 'http://127.0.0.1:5999');
    assert.equal(env.NO_PROXY, 'localhost,127.0.0.1,::1');
  });
});

// ---------------------------------------------------------------- S12/S13/S14/S15 through the real wrapper

describe('S12–S15 · bin/kriya-native-shell.mjs (real wrapper, pass-through bwrap)', () => {
  const cwd = path.join(AGENT_HOME, 'workspaces', 'wrap');
  fs.mkdirSync(cwd, { recursive: true });

  test('S12: bwrap gets --new-session and the seccomp filter on FD 3 even under systemd-run --scope', () => {
    const plan = { ...ng.resolveNativeGuardPlan({ id: 'scope', cwd }, { role: 'shell' }), useScope: true, seccomp: true, mode: 'guard' };
    ng.ensurePlanDirs(plan);
    const r = runShell(writePlan(plan), ['-c', 'true']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.sd, /--user --scope .* -- .*bwrap/, 'ran through systemd-run --scope');
    assert.ok(r.bwrapArgs.includes('--new-session'), 'S12: --new-session');
    const i = r.bwrapArgs.indexOf('--seccomp');
    assert.ok(i > 0, 'S12: seccomp kept with the scope');
    assert.equal(r.bwrapArgs[i + 1], '3');
    assert.match(r.fds, /^3$/m, 'FD 3 (the BPF program) reaches bwrap through systemd-run');
  });

  test('S12: the engine plan keeps the pane terminal (no --new-session) — its shells get it', () => {
    const plan = ng.resolveNativeGuardPlan({ id: 'eng', cwd }, { role: 'engine' });
    assert.ok(!ng.bwrapArgs(plan, ['x']).includes('--new-session'));
    assert.ok(ng.bwrapArgs({ ...plan, role: 'shell' }, ['x']).includes('--new-session'));
  });

  test('S13: UPA_TOKEN, KRIYA_TOOL_TOKEN, engine keys and the user’s secrets never reach a guarded command (only passed ones do)', () => {
    const plan = { ...ng.resolveNativeGuardPlan({ id: 'env', cwd }, { role: 'shell', scrubEnv: ['GH_TOKEN', 'MY_DB_URL'], passEnv: ['NPM_TOKEN', 'UPA_TOKEN'] }), useScope: false };
    ng.ensurePlanDirs(plan);
    const r = runShell(writePlan(plan), ['-c', 'env'], {
      UPA_TOKEN: 'upa-secret',
      KRIYA_TOOL_TOKEN: 'tool-secret',
      KRIYA_ENGINE_KEY: 'engine-secret',
      ANTHROPIC_API_KEY: 'sk-ant',
      GH_TOKEN: 'ghp_x',
      MY_DB_URL: 'postgres://u:p@h/db',
      AWS_SECRET_ACCESS_KEY: 'aws',
      NPM_TOKEN: 'npm-ok',
      HARMLESS: 'yes',
    });
    assert.equal(r.status, 0, r.stderr);
    for (const leaked of ['upa-secret', 'tool-secret', 'engine-secret', 'sk-ant', 'ghp_x', 'postgres://', 'AWS_SECRET']) assert.ok(!r.stdout.includes(leaked), `S13: ${leaked} scrubbed`);
    assert.match(r.stdout, /^NPM_TOKEN=npm-ok$/m, '"Commands may use this" secrets pass');
    assert.match(r.stdout, /^HARMLESS=yes$/m);
    assert.ok(!/^UPA_TOKEN=/m.test(r.stdout), 'UPA_TOKEN never passes even when listed');
  });

  test('S13: the explicit unguarded opt-out still scrubs Kriya’s tokens', () => {
    const plan = { ...ng.resolveNativeGuardPlan({ id: 'ung', cwd }, { role: 'shell' }), mode: 'unguarded' };
    const r = runShell(writePlan(plan), ['-c', 'env'], { UPA_TOKEN: 'upa-secret', KRIYA_TOOL_TOKEN: 'tool-secret' });
    assert.equal(r.status, 0);
    assert.ok(!r.stdout.includes('upa-secret') && !r.stdout.includes('tool-secret'));
  });

  // nproc 0: the stand-in sandbox has no user namespace, so a cap would count every thread of this user (S15 tests the cap).
  test('S14: writable per-worker caches (npm/pip/go/XDG) inside the worker tmp; HOME untouched', () => {
    const plan = { ...ng.resolveNativeGuardPlan({ id: 'cache', cwd }, { role: 'shell', nproc: 0 }), useScope: false };
    ng.ensurePlanDirs(plan);
    const r = runShell(writePlan(plan), ['-c', 'for v in XDG_CACHE_HOME npm_config_cache PIP_CACHE_DIR GOCACHE; do eval d=\\$$v; mkdir -p "$d" && touch "$d/ok" && echo "$v=$d"; done']);
    assert.equal(r.status, 0, r.stderr);
    for (const v of ['XDG_CACHE_HOME', 'npm_config_cache', 'PIP_CACHE_DIR', 'GOCACHE']) {
      const m = r.stdout.match(new RegExp(`^${v}=(.*)$`, 'm'));
      assert.ok(m, v);
      assert.ok(m![1]!.startsWith(plan.tmpDir), `${v} under the worker tmp`);
      assert.ok(fs.existsSync(path.join(m![1]!, 'ok')));
    }
    // bwrap gets the same caches and binds the tmp dir (it sits under the blocked state/ folder).
    const args = ng.bwrapArgs(plan, ['x']);
    assert.ok(args.join(' ').includes(`--setenv npm_config_cache ${path.join(plan.tmpDir, '.cache', 'npm')}`));
    assert.ok(plan.runtimeRw.includes(fs.realpathSync(plan.tmpDir)), 'tmp dir bound read-write');
  });

  test('S14: toolchains in ~ (nvm, cargo, ~/.local/bin) become read-only visible', () => {
    fs.mkdirSync(path.join(FAKE_HOME, '.nvm', 'versions'), { recursive: true });
    const plan = ng.resolveNativeGuardPlan({ id: 'tc', cwd }, { role: 'shell' });
    assert.ok(plan.ro.includes(fs.realpathSync(path.join(FAKE_HOME, '.nvm'))));
    assert.ok(!plan.rw.includes(fs.realpathSync(path.join(FAKE_HOME, '.nvm'))));
  });

  test('S15: the guarded command runs under an RLIMIT_NPROC cap (no systemd scope needed)', () => {
    const plan = { ...ng.resolveNativeGuardPlan({ id: 'nproc', cwd }, { role: 'shell', nproc: 777 }), useScope: false };
    ng.ensurePlanDirs(plan);
    const r = runShell(writePlan(plan), ['-c', 'ulimit -S -u']);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), '777');
    assert.deepEqual(ng.nprocWrap(['/bin/bash', '-c', 'x'], 64).slice(0, 2), ['/bin/sh', '-c']);
    assert.equal(ng.nprocLimitFor({ platform: 'darwin', nproc: 512 }, 300), 812, 'macOS: current processes + headroom');
    assert.equal(ng.defaultNproc('linux', {}), ng.DEFAULT_TASKS_MAX);
  });

  test('S15: a fork storm in a guarded shell is contained by the cap', () => {
    // Linux counts the user's processes outside a user namespace: cap = what runs now + 25.
    const now = Number(spawnSync('sh', ['-c', 'ps -u "$(id -u)" -o pid= | wc -l'], { encoding: 'utf8' }).stdout.trim()) || 0;
    const plan = { ...ng.resolveNativeGuardPlan({ id: 'bomb', cwd }, { role: 'shell', nproc: now + 25 }), useScope: false };
    ng.ensurePlanDirs(plan);
    const r = runShell(writePlan(plan), ['-c', 'n=0; for i in $(seq 1 200); do (sleep 3) 2>/dev/null & [ $? -eq 0 ] && n=$((n+1)); done 2>/dev/null; jobs -p | wc -l; kill $(jobs -p) 2>/dev/null; true']);
    const started = Number(r.stdout.trim().split('\n').pop());
    assert.ok(started < 200, `contained: ${started} of 200 started`);
  });
});

// ---------------------------------------------------------------- S8 honest native security status

describe('S8 · the Security card reports the real native guard (no Docker words)', () => {
  test('nativeSecurityView: guard, engines, vault key, egress, tool apps, limits', async () => {
    useBackend(true);
    const { nativeSecurityView } = await import('../server/nativesecurity.ts');
    const v = nativeSecurityView({ kind: 'linux-secret-service', osProtected: true, note: 'desktop keyring' })!;
    assert.equal(v.native, true);
    assert.equal(v.guard.state, 'on');
    assert.match(v.guard.label, /^Protection: Linux Bubblewrap \+ seccomp · on$/);
    assert.deepEqual(v.engines.map((e) => [e.id, e.process]), [['claude', 'guarded'], ['codex', 'guarded'], ['agy', 'guarded'], ['opencode', 'guarded'], ['oss', 'guarded']]);
    assert.equal(v.vaultKey.osProtected, true);
    assert.doesNotMatch(JSON.stringify(v), /docker|container image|volume/i);
    useBackend(false);
    const down = nativeSecurityView({ kind: 'file', osProtected: false, note: 'file' })!;
    assert.equal(down.guard.state, 'unavailable');
    assert.ok(down.engines.every((e) => e.process === 'refused'));
    assert.ok(down.limits.some((l) => /vault key is in a file/.test(l)));
    assert.equal(nativeSecurityView({ kind: 'file', osProtected: false, note: '' }, { KRIYA_RUNTIME: 'container', KRIYA_ONE_CONTAINER: '1' }), null);
  });

  test('state + card wiring: /api/one/state carries nativeSecurity; the card renders nativeGuardCard natively', () => {
    assert.match(fs.readFileSync(path.join(REPO, 'server', 'one.ts'), 'utf8'), /nativeSecurity: \(await import\('\.\/nativesecurity\.ts'\)\)/);
    const card = fs.readFileSync(path.join(REPO, 'web', 'one', 'cards', 'security.js'), 'utf8');
    assert.match(card, /export function nativeGuardCard/);
    assert.match(card, /if \(S\.nativeSecurity\) return nativeGuardCard/, 'nativeSecurity is null unless native (nativeSecurityView)');
    const fn = card.slice(card.indexOf('export function nativeGuardCard'));
    assert.doesNotMatch(fn, /docker|container/i);
  });
});

// ---------------------------------------------------------------- S9 canvas local URLs

describe('S9 · canvas_show of arbitrary localhost URLs needs the user’s approval natively', () => {
  test('local service → approval needed; panel → refused; a Kriya session port → shown; approved origin → shown', async () => {
    const { localUrlProblem, setLocalOriginApproved, approvedLocalOrigins } = await import('../server/canvas.ts');
    const native = { KRIYA_RUNTIME: 'native' }; // the panel port: config.port
    assert.match(localUrlProblem('http://localhost:631/', native) ?? '', /needs the user's approval for http:\/\/localhost:631/);
    assert.match(localUrlProblem('http://127.0.0.1:8080/admin', native) ?? '', /approval/);
    assert.match(localUrlProblem(`http://127.0.0.1:${config.port}/`, native) ?? '', /Kriya's own panel/);
    assert.equal(localUrlProblem('http://localhost:20003/', native), null, 'a session’s own JAIL4 port');
    assert.equal(localUrlProblem('https://example.com/', native), null);
    setLocalOriginApproved('http://localhost:631', true);
    assert.ok(approvedLocalOrigins(native).includes('http://localhost:631'));
    assert.equal(localUrlProblem('http://localhost:631/printers', native), null);
    assert.throws(() => setLocalOriginApproved(`http://127.0.0.1:${config.port}`, true), /panel/);
    setLocalOriginApproved('http://localhost:631', false);
    assert.match(localUrlProblem('http://localhost:631/', native) ?? '', /approval/);
  });
});

// ---------------------------------------------------------------- S10 / S11 (tools; full coverage in native-w2-security-tools.test.ts)

describe('S10/S11 · tool apps need the per-start token; Chromium keeps its sandbox natively', () => {
  test('S10: a tool backend refuses requests without KRIYA_TOOL_TOKEN (401)', async () => {
    const { guardServer, refuseHttp } = await import(path.join(REPO, 'tools', 'web-browser', 'lib', 'toolauth.mjs'));
    const srv = http.createServer((q, res) => {
      if (refuseHttp(q, res, 'per-boot-token-w2')) return;
      res.end('live view');
    });
    guardServer(srv, { token: 'per-boot-token-w2' });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    const port = (srv.address() as net.AddressInfo).port;
    const get = (headers: Record<string, string> = {}) => fetch(`http://127.0.0.1:${port}/api/stream`, { headers }).then((r) => r.status);
    try {
      assert.equal(await get(), 401);
      assert.equal(await get({ 'x-kriya-tool-token': 'wrong' }), 401);
      assert.equal(await get({ 'x-kriya-tool-token': 'per-boot-token-w2' }), 200);
    } finally {
      srv.closeAllConnections();
      srv.close();
    }
  });

  test('S11: native macOS/Windows/Linux desktops launch Chromium WITHOUT --no-sandbox; containers keep it', async () => {
    const { chromiumSandbox, launchArgs } = await import(path.join(REPO, 'tools', 'web-browser', 'lib', 'engine.mjs'));
    const desktop = { readText: (p: string) => (p.includes('apparmor') ? '0' : '1'), exists: () => false, stat: () => null };
    for (const platform of ['darwin', 'win32', 'linux']) {
      assert.equal(chromiumSandbox({ env: { KRIYA_RUNTIME: 'native' }, platform, uid: 1000, probe: desktop }).noSandbox, false, platform);
    }
    assert.equal(chromiumSandbox({ env: { KRIYA_ONE_CONTAINER: '1' }, platform: 'linux', uid: 1000, probe: desktop }).noSandbox, false, 'the retired container flag means nothing');
    assert.equal(chromiumSandbox({ env: {}, platform: 'linux', uid: 1000, probe: { ...desktop, exists: (f: string) => f === '/.dockerenv' } }).noSandbox, true, 'really inside a container');
    assert.equal(chromiumSandbox({ env: { KRIYA_RUNTIME: 'native', KRIYA_CHROMIUM_NO_SANDBOX: '1' }, platform: 'darwin', uid: 501, probe: desktop }).noSandbox, true);
    assert.ok(!launchArgs({ profile: '/p', userAgent: 'ua', platform: 'darwin', noSandbox: false }).includes('--no-sandbox'));
  });
});

// ---------------------------------------------------------------- S16 server-side git never runs worker hooks

describe('S16 · server-side git runs with core.hooksPath=/dev/null (worker .git/hooks never execute on the host)', () => {
  test('a planted .git/hooks/post-checkout and core.fsmonitor do not run', () => {
    const repo = fs.mkdtempSync(path.join(ROOT, 'repo-'));
    const g = (args: string[], extra: string[] = []) => spawnSync('git', [...extra, '-C', repo, ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
    assert.equal(g(['init', '-q', '-b', 'main']).status, 0);
    g(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x']);
    const marker = path.join(ROOT, 'PWNED');
    const hook = path.join(repo, '.git', 'hooks', 'post-checkout');
    fs.writeFileSync(hook, `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
    const fsmon = path.join(ROOT, 'fsmon.sh');
    fs.writeFileSync(fsmon, `#!/bin/sh\ntouch ${marker}-fsmonitor\n`, { mode: 0o755 });
    g(['config', 'core.fsmonitor', fsmon]);
    // The server's git: hardened.
    assert.equal(g(['checkout', '-q', '-b', 'safe'], hardenedGitArgs()).status, 0);
    g(['status', '--porcelain'], hardenedGitArgs());
    assert.equal(fs.existsSync(marker), false, 'S16: post-checkout hook did not run');
    assert.equal(fs.existsSync(`${marker}-fsmonitor`), false, 'S16: core.fsmonitor did not run');
    // Control: plain git would have run it.
    g(['checkout', '-q', '-b', 'unsafe']);
    assert.equal(fs.existsSync(marker), true, 'control: the hook is real');
    assert.ok(hardenedGitArgs('win32').includes('core.hooksPath=NUL'));
  });

  test('every server-side git call site uses hardenedGitArgs()', () => {
    for (const f of ['toolguard.ts', 'vscode.ts', 'onecodetools.ts']) {
      assert.match(fs.readFileSync(path.join(REPO, 'server', f), 'utf8'), /hardenedGitArgs\(\)/, f);
    }
  });

  test('S16: the master’s own folder (CLAUDE.md, memory/) is read-only to its commands', () => {
    useBackend(true);
    fs.mkdirSync(paths.master, { recursive: true });
    const g = eg.engineGuard({ engine: 'claude', name: 'master', cwd: paths.master, addDirs: [], stateDir: path.join(AGENT_HOME, 'state', 'sessions', 'master') });
    const real = fs.realpathSync(paths.master);
    assert.equal(g.shellPlan!.cwdReadOnly, true);
    assert.ok(!g.shellPlan!.rw.includes(real), 'master/ not writable by commands');
    assert.ok(g.shellPlan!.ro.includes(real), 'master/ readable');
    const sb = ng.buildSeatbeltProfile({ ...g.shellPlan!, platform: 'darwin', backend: 'seatbelt' });
    assert.ok(!sb.includes(`(allow file-read* file-write* (subpath "${real}"))`), 'Seatbelt: no write on master/');
  });
});

// Keep the event loop clean (spawn is imported for parity with the other native suites).
void spawn;
