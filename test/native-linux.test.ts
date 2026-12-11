import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolveRuntime, resolveRuntimePaths } from '../server/config.ts';
import { jailWanted } from '../server/jail.ts';
import {
  AUDIT_ARCH_AARCH64,
  AUDIT_ARCH_X86_64,
  BWRAP_APPARMOR_FIX,
  SECCOMP_RET_ALLOW,
  SECCOMP_RET_EPERM,
  alwaysBlockedPaths,
  buildSeccompFilter,
  bwrapArgs,
  getNativeGuardBackend,
  nativeGuardStatus,
  prepareNativeCommand,
  probeBwrap,
  probeSystemdScope,
  reapNativeScope,
  registerNativeGuardBackend,
  resolveNativeGuardPlan,
  scopeUnitName,
  spawnNativeGuarded,
  systemdRunBin,
  systemdScopeArgs,
  validateMemoryMax,
  validateTasksMax,
  type NativeGuardBackend,
} from '../server/nativeguard.ts';
import { effectiveUrl } from '../server/one.ts';
import { sockPath } from '../server/onecli.ts';
import { shares } from '../server/oneversion.ts';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { buildNativeEnv, renderSystemdUnit } = await import(path.join(REPO, 'scripts', 'native-start.mjs'));
const { gpuWanted } = await import(path.join(REPO, 'tools', 'web-browser', 'lib', 'engine.mjs'));
const { placement: browserPlacement } = await import(path.join(REPO, 'tools', 'web-browser', 'lib', 'sockcdp.mjs'));
const { placement: devtoolsPlacement } = await import(path.join(REPO, 'tools', 'web-devtools', 'mcp.mjs'));
const { findChromium, serverEntry } = await import(path.join(REPO, 'tools', 'web-devtools', 'lib', 'devtoolsd.mjs'));
const { kriyaPorts } = await import(path.join(REPO, 'tools', 'web-devtools', 'lib', 'policy.mjs'));

/** Run a classic BPF filter buffer against a synthetic seccomp_data struct (mirrors host/sandbox_linux_test.go). */
function runBpf(buf: Buffer, arch: number, nr: number, args: bigint[] = []): number {
  const data = Buffer.alloc(64);
  data.writeUInt32LE(nr >>> 0, 0);
  data.writeUInt32LE(arch >>> 0, 4);
  for (let i = 0; i < Math.min(args.length, 6); i++) {
    data.writeBigUInt64LE(args[i]!, 16 + i * 8);
  }
  const n = buf.length / 8;
  let A = 0;
  for (let pc = 0; pc < n; pc++) {
    const code = buf.readUInt16LE(pc * 8);
    const jt = buf.readUInt8(pc * 8 + 2);
    const jf = buf.readUInt8(pc * 8 + 3);
    const k = buf.readUInt32LE(pc * 8 + 4);
    if (code === 0x20) {
      A = data.readUInt32LE(k);
    } else if (code === 0x15) {
      pc += A === k ? jt : jf;
    } else if (code === 0x35) {
      pc += A >= k ? jt : jf;
    } else if (code === 0x06) {
      return k >>> 0;
    } else {
      throw new Error(`unexpected BPF opcode 0x${code.toString(16)} at pc=${pc}`);
    }
  }
  throw new Error('fell off end of BPF program');
}

function canBind(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}

async function freePortPair(): Promise<number> {
  for (let i = 0; i < 60; i++) {
    const port = 18000 + Math.floor(Math.random() * 20000);
    if ((await canBind(port)) && (await canBind(port + 100))) return port;
  }
  throw new Error('could not find a free port pair');
}

function readRssKb(pid: number): number | null {
  try {
    const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
    const m = status.match(/^VmRSS:\s+(\d+)\s+kB$/m);
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

function childPids(pid: number): number[] {
  try {
    const out = spawnSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' });
    return out.stdout
      .split(/\s+/)
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0);
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------- 1. Path abstraction & native runtime mode

describe('D13 native runtime path abstraction', () => {
  test('defaults to container mode for 100% backward compatibility', () => {
    assert.equal(resolveRuntime({}), 'container');
    assert.equal(resolveRuntime({ KRIYA_RUNTIME: 'container' }), 'container');
    const c = resolveRuntimePaths({ HOME: '/home/tester', KRIYA_ONE_CONTAINER: '1' });
    assert.equal(c.runtime, 'container');
    assert.equal(c.appRoot, '/opt/upa');
    assert.equal(c.agentRoot, '/home/tester/UnifiedAssistant');
    assert.equal(c.sharedRoot, '');
  });

  test('KRIYA_RUNTIME=native eliminates /agent, /opt/upa and /shared defaults', () => {
    const p = resolveRuntimePaths({
      KRIYA_RUNTIME: 'native',
      HOME: '/home/tester',
      KRIYA_ONE_NAME: 'work',
    });
    assert.equal(p.runtime, 'native');
    assert.equal(p.appRoot, REPO);
    assert.equal(p.agentRoot, '/home/tester/Kriya/work/agent');
    assert.equal(p.sharedRoot, '/home/tester/Kriya/work/shared');
    assert.ok(!p.appRoot.startsWith('/opt/upa'));
    assert.ok(!p.agentRoot.startsWith('/agent'));
    assert.ok(!p.sharedRoot.startsWith('/shared'));

    // Explicit env overrides take precedence.
    const custom = resolveRuntimePaths({
      KRIYA_RUNTIME: 'native',
      KRIYA_APP_ROOT: '/srv/kriya-app',
      KRIYA_AGENT_ROOT: '/srv/kriya-agent',
      KRIYA_SHARED_ROOT: '/srv/kriya-shared',
    });
    assert.deepEqual(custom, {
      runtime: 'native',
      appRoot: '/srv/kriya-app',
      agentRoot: '/srv/kriya-agent',
      sharedRoot: '/srv/kriya-shared',
    });
  });

  test('native mode skips host.docker.internal rewriting and maps host.docker.internal -> 127.0.0.1', () => {
    const prev = process.env.KRIYA_RUNTIME;
    try {
      process.env.KRIYA_RUNTIME = 'native';
      assert.equal(effectiveUrl('http://localhost:11434', false), 'http://localhost:11434');
      assert.equal(effectiveUrl('http://127.0.0.1:8080/v1', false), 'http://127.0.0.1:8080/v1');
      assert.equal(effectiveUrl('http://host.docker.internal:11434', false), 'http://127.0.0.1:11434');
      assert.equal(effectiveUrl('http://gateway.docker.internal:9000', false), 'http://127.0.0.1:9000');
      // Container mode keeps localhost -> host.docker.internal
      process.env.KRIYA_RUNTIME = 'container';
      assert.equal(effectiveUrl('http://localhost:11434', true), 'http://host.docker.internal:11434');
    } finally {
      if (prev === undefined) delete process.env.KRIYA_RUNTIME;
      else process.env.KRIYA_RUNTIME = prev;
    }
  });

  test('native mode parameterizes CLI socket, jailWanted, shares, and browser/devtools placement', () => {
    assert.equal(
      sockPath({ KRIYA_RUNTIME: 'native', KRIYA_ONE_CONTAINER: '1', UPA_HOME: '/tmp/native-agent' }),
      '/tmp/native-agent/.one/cli.sock',
    );
    assert.equal(jailWanted({ KRIYA_RUNTIME: 'native', KRIYA_MODE: 'one', KRIYA_ONE_CONTAINER: '1' }), false);

    const nativeShares = shares(
      { KRIYA_RUNTIME: 'native', KRIYA_SHARED_ROOT: '/home/u/Kriya/a/shared', KRIYA_ONE_SHARES: '/home/u/Docs:docs:ro' },
      '',
    );
    assert.deepEqual(nativeShares, [{ name: 'docs', path: '/home/u/Kriya/a/shared/docs', mode: 'ro', host: '/home/u/Docs' }]);

    // web-browser & web-devtools run unprivileged without sudo in native mode
    const bp = browserPlacement('/tmp/wb-state', { KRIYA_RUNTIME: 'native', WEB_BROWSER_USER_UID: '991' });
    assert.equal(bp.isolated, false);
    assert.equal(bp.run, '/tmp/wb-state/browserd');

    const dp = devtoolsPlacement('k1', { KRIYA_RUNTIME: 'native', WEB_DEVTOOLS_STATE: '/tmp/wdt-state' });
    assert.equal(dp.isolated, false);
    assert.equal(dp.command, process.execPath);
    assert.ok(dp.workspace.startsWith('/tmp/wdt-state/'));

    // web-browser GPU auto-enables on native host when GPU + libEGL exist, falls back cleanly when absent
    assert.equal(
      gpuWanted({ KRIYA_RUNTIME: 'native' }, (p: string) => p === '/dev/dri/renderD128' || p.endsWith('libEGL.so.1')).gpu,
      true,
    );
    assert.equal(gpuWanted({ KRIYA_RUNTIME: 'native' }, () => false).gpu, false);

    // web-devtools resolves local node_modules & dynamic panel/canvas ports
    assert.ok(serverEntry({ UPA_NODE_MODULES: path.join(REPO, 'node_modules') })?.endsWith('chrome-devtools-mcp.js'));
    assert.deepEqual(kriyaPorts({ UPA_PORT: '8810' }), [8810, 8910]);
    // On hosts with Playwright or system Chromium installed, findChromium discovers it cleanly
    const found = findChromium(false, process.env);
    if (found) assert.ok(fs.existsSync(found));
  });
});

// ---------------------------------------------------------------- 2. Native guard (bwrap + seccomp + systemd cgroups + hooks)

describe('D13 nativeguard Linux sandbox & platform hooks', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-d13-guard-'));
  after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  test('alwaysBlockedPaths strictly covers SSH, GPG, cloud, git, browser, Kriya secrets & /etc/shadow', () => {
    const fakeHome = path.join(tmp, 'home');
    const fakeAgent = path.join(fakeHome, 'Kriya', 'demo', 'agent');
    fs.mkdirSync(path.join(fakeHome, '.ssh'), { recursive: true });
    fs.mkdirSync(path.join(fakeAgent, '.one'), { recursive: true });
    fs.mkdirSync(path.join(fakeAgent, 'state'), { recursive: true });
    fs.writeFileSync(path.join(fakeHome, 'Kriya', 'demo', 'kriya-one.env'), 'KRIYA_RUNTIME=native\n');

    const blocked = alwaysBlockedPaths({ HOME: fakeHome, XDG_RUNTIME_DIR: '/run/user/1000' }, 'linux', fakeAgent);
    for (const mustHide of [
      path.join(fakeHome, '.ssh'),
      path.join(fakeHome, '.gnupg'),
      path.join(fakeHome, '.aws'),
      path.join(fakeHome, '.config/gcloud'),
      path.join(fakeHome, '.kube'),
      path.join(fakeHome, '.netrc'),
      path.join(fakeHome, '.git-credentials'),
      path.join(fakeHome, '.config/google-chrome'),
      path.join(fakeHome, '.mozilla'),
      path.join(fakeAgent, '.one'),
      path.join(fakeAgent, 'state'),
      path.join(fakeAgent, 'tool-data'),
      path.join(fakeHome, 'Kriya', 'demo', 'kriya-one.env'),
      '/etc/shadow',
      '/etc/sudoers',
    ]) {
      assert.ok(blocked.includes(mustHide), `expected ${mustHide} to be in alwaysBlockedPaths`);
    }
  });

  test('resolveNativeGuardPlan rejects granting blocked secret paths directly or via symlink', () => {
    const fakeHome = path.join(tmp, 'home-sym');
    const sshDir = path.join(fakeHome, '.ssh');
    const workDir = path.join(tmp, 'work-sym');
    const sneakyLink = path.join(tmp, 'sneaky-link');
    fs.mkdirSync(sshDir, { recursive: true });
    fs.mkdirSync(workDir, { recursive: true });
    fs.symlinkSync(sshDir, sneakyLink);

    assert.throws(
      () => resolveNativeGuardPlan({ id: 'w1', cwd: workDir }, { ro: [sshDir] }, { HOME: fakeHome }, 'linux', path.join(tmp, 'ag')),
      /blocked secret path/,
    );
    assert.throws(
      () => resolveNativeGuardPlan({ id: 'w2', cwd: workDir }, { rw: [sneakyLink] }, { HOME: fakeHome }, 'linux', path.join(tmp, 'ag')),
      /blocked secret path/,
    );
    assert.throws(
      () => resolveNativeGuardPlan({ id: 'w3', cwd: sneakyLink }, {}, { HOME: fakeHome }, 'linux', path.join(tmp, 'ag')),
      /blocked secret path/,
    );
  });

  test('bwrapArgs builds strict mount/PID/IPC/UTS isolation, masks key files, and remounts $HOME ro', () => {
    const fakeHome = path.join(tmp, 'home-args');
    const workDir = path.join(fakeHome, 'project');
    const workSecret = path.join(workDir, 'secret-file');
    const tmpDir = path.join(tmp, 'w-tmp');
    fs.mkdirSync(workDir, { recursive: true });
    fs.mkdirSync(tmpDir, { recursive: true });
    fs.writeFileSync(workSecret, 'top-secret');

    const plan = resolveNativeGuardPlan(
      { id: 'worker-a', cwd: workDir, tmpDir },
      { blocked: [workSecret], useScope: false },
      { HOME: fakeHome, PATH: process.env.PATH },
      'linux',
      path.join(tmp, 'ag'),
      REPO,
    );
    const args = bwrapArgs(plan, ['/bin/sh', '-c', 'echo hi'], 3);

    assert.ok(args.includes('--die-with-parent'));
    assert.ok(args.includes('--unshare-pid'));
    assert.ok(args.includes('--unshare-ipc'));
    assert.ok(args.includes('--unshare-uts'));
    assert.ok(args.includes('--tmpfs'));
    assert.ok(args.includes('--remount-ro'));
    // $HOME mounted as empty tmpfs and remounted ro
    const homeTmpIdx = args.findIndex((a, i) => a === '--tmpfs' && args[i + 1] === fakeHome);
    const homeRoIdx = args.findIndex((a, i) => a === '--remount-ro' && args[i + 1] === fakeHome);
    assert.ok(homeTmpIdx >= 0 && homeRoIdx > homeTmpIdx, '$HOME must be tmpfs then remounted ro');
    // Worker workspace bound rw
    assert.ok(args.some((a, i) => a === '--bind-try' && args[i + 1] === fs.realpathSync(workDir)));
    // Blocked file inside bound dir masked with /dev/null
    assert.ok(args.some((a, i) => a === '--ro-bind' && args[i + 1] === '/dev/null' && args[i + 2] === fs.realpathSync(workSecret)));
    // Seccomp fd attached
    assert.ok(args.some((a, i) => a === '--seccomp' && args[i + 1] === '3'));
  });

  test('cBPF seccomp filter denies dangerous syscalls and TIOCSTI/TIOCLINUX on both arm64 and x64', () => {
    for (const [arch, auditArch, readNr, mountNr, keyctlNr, ioctlNr] of [
      ['arm64', AUDIT_ARCH_AARCH64, 63, 40, 219, 29],
      ['x64', AUDIT_ARCH_X86_64, 0, 165, 250, 16],
    ] as const) {
      const buf = buildSeccompFilter(arch);
      assert.ok(buf && buf.length > 0);
      assert.equal(runBpf(buf, auditArch, readNr), SECCOMP_RET_ALLOW, `${arch} read allowed`);
      assert.equal(runBpf(buf, auditArch, mountNr), SECCOMP_RET_EPERM, `${arch} mount denied`);
      assert.equal(runBpf(buf, auditArch, keyctlNr), SECCOMP_RET_EPERM, `${arch} keyctl denied`);
      assert.equal(runBpf(buf, auditArch, 425), SECCOMP_RET_EPERM, `${arch} io_uring_setup denied`);
      assert.equal(runBpf(buf, auditArch, ioctlNr, [0n, 0x5412n]), SECCOMP_RET_EPERM, `${arch} TIOCSTI denied`);
      assert.equal(runBpf(buf, auditArch, ioctlNr, [0n, 0x541cn]), SECCOMP_RET_EPERM, `${arch} TIOCLINUX denied`);
      assert.equal(runBpf(buf, auditArch, ioctlNr, [0n, 0x5401n]), SECCOMP_RET_ALLOW, `${arch} TCGETS allowed`);
      assert.equal(runBpf(buf, 0x40000003 /* i386 */, readNr), SECCOMP_RET_EPERM, `${arch} wrong arch denied`);
    }
  });

  test('systemd resource limit validation & unit naming match Kriya Host semantics', () => {
    assert.equal(validateTasksMax(undefined), 4096);
    assert.equal(validateTasksMax(512), 512);
    assert.throws(() => validateTasksMax(10), /between 64 and 65536/);
    assert.equal(validateMemoryMax('off'), '');
    assert.equal(validateMemoryMax('4g'), '4G');
    assert.equal(validateMemoryMax('50%'), '50%');
    assert.throws(() => validateMemoryMax('64M'), /at least 256M/);
    assert.throws(() => validateMemoryMax('5%'), /between 10% and 95%/);

    const unit = scopeUnitName('worker-1');
    assert.match(unit, /^kriya-nw-worker-1-\d+\.scope$/);
    const args = systemdScopeArgs(unit, { tasksMax: 2048, memoryMax: '2G' }, ['/usr/bin/bwrap', '--', 'true']);
    assert.ok(args.includes(`--unit=${unit}`));
    assert.ok(args.includes('TasksMax=2048'));
    assert.ok(args.includes('MemoryMax=2G'));
  });

  test('live Linux bwrap probe handles AppArmor honestly (or enforces live sandbox when usable)', async () => {
    if (process.platform !== 'linux') return;
    const probe = probeBwrap();
    const status = nativeGuardStatus(true);
    const fakeHome = path.join(tmp, 'live-home');
    const sshKey = path.join(fakeHome, '.ssh', 'id_ed25519');
    const workDir = path.join(tmp, 'live-work');
    const outsideDir = path.join(tmp, 'live-outside');
    const tmpDir = path.join(tmp, 'live-tmp');
    fs.mkdirSync(path.dirname(sshKey), { recursive: true });
    fs.writeFileSync(sshKey, 'PRIVATE-SSH-KEY-SENTINEL', { mode: 0o600 });
    fs.mkdirSync(workDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.mkdirSync(tmpDir, { recursive: true });

    if (probe.state === 'usable') {
      assert.equal(status.available, true);
      assert.equal(status.backend, 'bwrap');
      // Run real bwrap proving: workspace rw works, ~/.ssh read fails, outside write fails!
      const script = [
        `echo ok > ${JSON.stringify(path.join(workDir, 'allowed.txt'))}`,
        `cat ${JSON.stringify(path.join(workDir, 'allowed.txt'))}`,
        `if cat ${JSON.stringify(sshKey)} 2>/dev/null; then echo LEAKED_SSH; else echo BLOCKED_SSH; fi`,
        `if touch ${JSON.stringify(path.join(outsideDir, 'escaped.txt'))} 2>/dev/null; then echo ESCAPED_WRITE; else echo BLOCKED_WRITE; fi`,
      ].join('; ');
      const { child } = spawnNativeGuarded(
        { id: 'live-sec', cwd: workDir, tmpDir },
        ['/bin/sh', '-c', script],
        { PATH: process.env.PATH || '/usr/bin:/bin', HOME: fakeHome },
        { useScope: false },
        { stdio: ['ignore', 'pipe', 'pipe'] },
        { ...process.env, HOME: fakeHome },
      );
      let out = '';
      child.stdout!.on('data', (d) => (out += d.toString()));
      const code = await new Promise<number | null>((r) => child.on('exit', r));
      assert.equal(code, 0);
      assert.ok(out.includes('ok'));
      assert.ok(out.includes('BLOCKED_SSH'));
      assert.ok(!out.includes('PRIVATE-SSH-KEY-SENTINEL'));
      assert.ok(out.includes('BLOCKED_WRITE'));
      assert.equal(fs.existsSync(path.join(outsideDir, 'escaped.txt')), false);
    } else if (probe.state === 'blocked') {
      // Ubuntu 24.04 AppArmor unprivileged-userns restriction: must report honestly and never silently downgrade!
      assert.equal(status.available, false);
      assert.equal(status.bwrap, 'blocked');
      assert.equal(status.backend, 'none');
      assert.equal(status.hint, BWRAP_APPARMOR_FIX);
      assert.throws(
        () => prepareNativeCommand({ id: 'blocked-test', cwd: workDir, tmpDir }, ['/bin/true'], { PATH: process.env.PATH || '/usr/bin:/bin' }),
        /native guard unavailable.*apparmor\.d\/bwrap/s,
      );
      // Explicit KRIYA_NATIVE_GUARD=unguarded opts in honestly without silent lie.
      const unguarded = prepareNativeCommand(
        { id: 'unguarded-test', cwd: workDir, tmpDir },
        ['/bin/true'],
        { PATH: process.env.PATH || '/usr/bin:/bin' },
        { mode: 'unguarded' },
      );
      assert.equal(unguarded.plan.mode, 'unguarded');
      assert.equal(unguarded.env.KRIYA_NATIVE_GUARD, 'unguarded');
    } else {
      assert.equal(status.available, false);
      assert.ok(status.hint.includes('bubblewrap'));
    }
  });

  test('live systemd --user --scope execution and cgroup reaping leave 0 orphans', async () => {
    if (process.platform !== 'linux' || !probeSystemdScope(process.env, true)) return;
    const sd = systemdRunBin();
    assert.ok(sd);
    const unit = scopeUnitName('d13-reap-test');
    const args = systemdScopeArgs(unit, { tasksMax: 256, memoryMax: '' }, ['/bin/sh', '-c', 'sleep 30 & sleep 30']);
    const child = spawn(sd, args, { stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 350));
    await reapNativeScope(unit);
    const code = await new Promise<number | null>((r) => {
      if (child.exitCode !== null || child.signalCode !== null) return r(child.exitCode);
      const t = setTimeout(() => {
        child.kill('SIGKILL');
        r(-1);
      }, 4000);
      child.on('exit', (c) => {
        clearTimeout(t);
        r(c);
      });
    });
    assert.notEqual(code, -1, 'scoped process should exit promptly when scope is reaped');
    assert.equal(childPids(child.pid!).length, 0);
  });

  test('Phase 2 (macOS Seatbelt) and Phase 3 (Windows AppContainer) hooks are registered cleanly', () => {
    const mac = getNativeGuardBackend('darwin');
    const win = getNativeGuardBackend('win32');
    assert.equal(mac?.id, 'seatbelt');
    assert.equal(win?.id, 'appcontainer');
    assert.equal(mac?.probe().available, false);
    assert.equal(win?.probe().available, false);
    assert.match(mac!.probe().reason, /Phase 2/);
    assert.match(win!.probe().reason, /Phase 3/);

    // Verify pluggable backend registration contract
    const dummy: NativeGuardBackend = {
      id: 'seatbelt',
      platform: 'darwin',
      probe: () => ({
        platform: 'darwin',
        available: true,
        backend: 'seatbelt',
        mode: 'guard',
        bwrap: 'unsupported',
        seccomp: false,
        systemdScope: false,
        reason: 'test seatbelt',
        hint: '',
        blockedPaths: [],
      }),
      buildCommand: (plan, argv, env) => ({ file: '/usr/bin/sandbox-exec', args: ['-p', '(version 1)', ...argv], env, plan }),
    };
    try {
      registerNativeGuardBackend('darwin', dummy);
      assert.equal(getNativeGuardBackend('darwin')?.probe().available, true);
    } finally {
      if (mac) registerNativeGuardBackend('darwin', mac);
    }
  });
});

// ---------------------------------------------------------------- 3. Native launcher, systemd unit & CLI integration

describe('D13 native launcher & systemd unit generator', () => {
  test('buildNativeEnv and renderSystemdUnit contain zero /agent or /opt/upa paths', () => {
    const env = buildNativeEnv({
      name: 'demo',
      appRoot: REPO,
      instanceDir: '/tmp/kriya-test/demo',
      port: 19810,
      bind: '127.0.0.1',
      shares: ['/tmp/docs:docs:ro'],
      noAgents: true,
    });
    assert.equal(env.KRIYA_RUNTIME, 'native');
    assert.equal(env.KRIYA_APP_ROOT, REPO);
    assert.equal(env.KRIYA_AGENT_ROOT, '/tmp/kriya-test/demo/agent');
    assert.equal(env.UPA_HOME, '/tmp/kriya-test/demo/agent');
    assert.equal(env.KRIYA_SHARED_ROOT, '/tmp/kriya-test/demo/shared');
    assert.equal(env.UPA_PORT, '19810');
    assert.equal(env.UPA_CANVAS_PORT, '19910');

    const unit = renderSystemdUnit({
      name: 'demo',
      appRoot: REPO,
      instanceDir: '/tmp/kriya-test/demo',
      nodeBin: process.execPath,
      port: 19810,
      bind: '127.0.0.1',
      memoryMax: '2G',
      tasksMax: 4096,
      unguarded: false,
    });
    assert.ok(unit.includes('Environment=KRIYA_RUNTIME=native'));
    assert.ok(unit.includes('Environment=UPA_PORT=19810'));
    assert.ok(unit.includes('Environment=UPA_CANVAS_PORT=19910'));
    assert.ok(unit.includes('MemoryMax=2G'));
    assert.ok(unit.includes('TasksMax=4096'));
    assert.ok(unit.includes('KillMode=control-group'));
    assert.ok(!/=\/opt\/upa(\/|\s|$)/.test(unit), 'unit must not hardcode root /opt/upa');
    assert.ok(!/=\/agent(\/|\s|$)/.test(unit), 'unit must not hardcode root /agent');
    assert.ok(!/=\/shared(\/|\s|$)/.test(unit), 'unit must not hardcode root /shared');
  });

  test('deploy/one/kriya-native.sh lifecycle (install -> status -> logs -> stop -> uninstall --purge) works with zero Docker', async () => {
    if (process.platform !== 'linux') return;
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-d13-cli-'));
    const port = await freePortPair();
    const script = path.join(REPO, 'deploy', 'one', 'kriya-native.sh');
    const common = ['--name', 'clitest', '--port', String(port), '--bind', '127.0.0.1', '--data', tmpRoot, '--no-systemd'];
    try {
      const inst = spawnSync('sh', [script, 'install', ...common, '--no-agents'], { encoding: 'utf8', timeout: 20_000 });
      assert.equal(inst.status, 0, `install failed:\n${inst.stdout}\n${inst.stderr}`);
      assert.ok(fs.existsSync(path.join(tmpRoot, 'clitest', 'kriya-one.env')));

      const st = spawnSync('sh', [script, 'status', ...common], { encoding: 'utf8', timeout: 10_000 });
      assert.equal(st.status, 0);
      assert.ok(st.stdout.includes('runtime: native'));
      assert.ok(st.stdout.includes('"runtime":"native"'));

      const lg = spawnSync('sh', [script, 'logs', ...common], { encoding: 'utf8', timeout: 10_000 });
      assert.equal(lg.status, 0);
      assert.ok(lg.stdout.includes('kriya-native: starting'));

      const un = spawnSync('sh', [script, 'uninstall', ...common, '--purge'], { encoding: 'utf8', timeout: 10_000 });
      assert.equal(un.status, 0, `uninstall failed:\n${un.stdout}\n${un.stderr}`);
      assert.equal(fs.existsSync(path.join(tmpRoot, 'clitest')), false);
      assert.equal(await canBind(port), true, 'port released after kriya-native.sh uninstall');
    } finally {
      spawnSync('sh', [script, 'stop', ...common], { encoding: 'utf8', timeout: 5_000 });
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  test('deploy/one/install.sh --runtime native --check delegates without Docker', () => {
    if (process.platform !== 'linux') return;
    const r = spawnSync('sh', [path.join(REPO, 'deploy', 'one', 'install.sh'), '--runtime', 'native', '--check'], {
      encoding: 'utf8',
      timeout: 15_000,
    });
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    const parsed = JSON.parse(r.stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.runtime, 'native');
    assert.equal(parsed.platform, 'linux');
  });
});

// ---------------------------------------------------------------- 4. Zero-Docker E2E native server boot

describe('D13 zero-Docker E2E native server boot', () => {
  test('boots Kriya One natively on random port, serves /healthz + panel + canvas 200, RSS < 500 MB, 0 orphans', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-d13-e2e-'));
    const port = await freePortPair();
    const canvasPort = port + 100;
    const base = `http://127.0.0.1:${port}`;
    const canvasBase = `http://127.0.0.1:${canvasPort}`;

    let logs = '';
    const proc = spawn(
      process.execPath,
      [
        path.join(REPO, 'scripts', 'native-start.mjs'),
        '--name',
        'e2etest',
        '--port',
        String(port),
        '--bind',
        '127.0.0.1',
        '--data',
        tmpRoot,
        '--no-agents',
      ],
      { cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    proc.stdout!.on('data', (d) => (logs += d.toString()));
    proc.stderr!.on('data', (d) => (logs += d.toString()));

    try {
      // Wait for /healthz 200
      let hz: any = null;
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline) {
        if (proc.exitCode !== null) throw new Error(`native server exited early (${proc.exitCode}):\n${logs}`);
        try {
          const r = await fetch(`${base}/healthz`);
          if (r.status === 200) {
            hz = await r.json();
            break;
          }
        } catch {}
        await new Promise((r) => setTimeout(r, 200));
      }
      assert.ok(hz, `server did not become healthy in time:\n${logs}`);
      assert.equal(hz.ok, true);
      assert.equal(hz.runtime, 'native');

      // Panel HTML serves 200 (Kriya One first-run /setup page)
      const panelRes = await fetch(`${base}/setup`);
      assert.equal(panelRes.status, 200);
      const panelHtml = await panelRes.text();
      assert.match(panelRes.headers.get('content-type') ?? '', /text\/html/);
      assert.ok(panelHtml.includes('<html') || panelHtml.includes('<!doctype html'), 'panel HTML returned');

      // Canvas origin (port + 100) serves 200
      const canvasHello = await fetch(`${canvasBase}/_upa/hello`);
      assert.equal(canvasHello.status, 200);
      const helloJson = (await canvasHello.json()) as any;
      assert.ok(typeof helloJson.canvas === 'string' && helloJson.canvas.length > 0);

      const bridgeRes = await fetch(`${canvasBase}/_upa/bridge.js`);
      assert.equal(bridgeRes.status, 200);

      // Measure idle RSS across launcher + server process tree (must be < 500 MB)
      const kids = childPids(proc.pid!);
      const pidsToMeasure = [proc.pid!, ...kids];
      let totalRssKb = 0;
      let serverRssKb = 0;
      for (const pid of pidsToMeasure) {
        const rss = readRssKb(pid);
        if (rss !== null) {
          totalRssKb += rss;
          if (pid !== proc.pid!) serverRssKb += rss;
        }
      }
      const totalMb = Math.round((totalRssKb / 1024) * 10) / 10;
      const serverMb = Math.round((serverRssKb / 1024) * 10) / 10;
      console.log(`D13 E2E native idle RSS: server=${serverMb} MB, launcher+server total=${totalMb} MB (pids=${pidsToMeasure.join(',')})`);
      assert.ok(totalRssKb > 0, 'expected non-zero RSS reading on Linux');
      assert.ok(totalMb < 500, `expected idle RSS < 500 MB, got ${totalMb} MB`);

      // Verify clean shutdown with 0 orphan processes
      proc.kill('SIGTERM');
      const exitCode = await new Promise<number | null>((resolve) => {
        const t = setTimeout(() => {
          proc.kill('SIGKILL');
          resolve(-1);
        }, 8000);
        proc.on('exit', (c) => {
          clearTimeout(t);
          resolve(c);
        });
      });
      assert.equal(exitCode, 0, `expected clean exit 0 on SIGTERM, got ${exitCode}\n${logs}`);

      // Give kernel a brief beat and verify every child PID is gone (0 orphans)
      await new Promise((r) => setTimeout(r, 250));
      for (const pid of kids) {
        let alive = false;
        try {
          process.kill(pid, 0);
          alive = true;
        } catch {}
        assert.equal(alive, false, `orphan child process ${pid} still alive after SIGTERM`);
      }
      // Verify ports are released
      assert.equal(await canBind(port), true, 'panel port released after shutdown');
      assert.equal(await canBind(canvasPort), true, 'canvas port released after shutdown');
    } finally {
      if (proc.exitCode === null) proc.kill('SIGKILL');
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------- 5. WIN-APP1 Linux standalone --app= window launcher

describe('WIN-APP1: Linux kriya-native.sh open standalone --app= window & fallback', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-winapp1-linux-'));
  after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  test('kriya-native.sh open waits for /healthz, launches Chromium --app= with --class=KriyaOne, falls back to xdg-open, and skips headless', async () => {
    if (process.platform !== 'linux') return;
    const http = await import('node:http');
    const port = await freePortPair();
    const srv = http.createServer((req, res) => {
      if (req.url === '/healthz') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"ok":true}');
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise<void>((resolve) => srv.listen(port, '127.0.0.1', () => resolve()));

    try {
      const script = path.join(REPO, 'deploy', 'one', 'kriya-native.sh');
      const kdir = path.join(tmp, 'Kriya');
      const binWithChrome = path.join(tmp, 'bin-chrome');
      const binOnlyXdg = path.join(tmp, 'bin-xdg');
      const chromeLog = path.join(tmp, 'chrome.log');
      const xdgLog = path.join(tmp, 'xdg.log');
      fs.mkdirSync(binWithChrome, { recursive: true });
      fs.mkdirSync(binOnlyXdg, { recursive: true });

      const mkExec = (p: string, src: string) => {
        fs.writeFileSync(p, src, { mode: 0o755 });
        fs.chmodSync(p, 0o755);
      };
      mkExec(path.join(binWithChrome, 'google-chrome'), `#!/bin/sh\nprintf '%s\\n' "$@" > "${chromeLog}"\n`);
      mkExec(path.join(binWithChrome, 'xdg-open'), `#!/bin/sh\nprintf '%s\\n' "$@" > "${xdgLog}"\n`);
      mkExec(path.join(binOnlyXdg, 'xdg-open'), `#!/bin/sh\nprintf '%s\\n' "$@" > "${xdgLog}"\n`);

      // Minimal system PATH containing sh/curl/mkdir/nohup/node without real desktop browsers
      const minimalSysPath = `${path.dirname(process.execPath)}:/usr/bin:/bin`;
      const common = ['open', '--name', 'assistant', '--port', String(port), '--bind', '127.0.0.1', '--data', kdir];

      const runAsync = (args: string[], env: NodeJS.ProcessEnv) =>
        new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
          const p = spawn('sh', args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
          let stdout = '';
          let stderr = '';
          p.stdout!.on('data', (d) => (stdout += d.toString()));
          p.stderr!.on('data', (d) => (stderr += d.toString()));
          p.on('close', (status) => resolve({ status, stdout, stderr }));
        });

      // 1) Discovers google-chrome and launches --app= + --user-data-dir + --class=KriyaOne
      const r1 = await runAsync([script, ...common], { HOME: tmp, DISPLAY: ':0', PATH: `${binWithChrome}:${minimalSysPath}` });
      assert.equal(r1.status, 0, `open failed: ${r1.stderr}`);
      await new Promise((r) => setTimeout(r, 300));
      assert.ok(fs.existsSync(chromeLog), 'google-chrome must be invoked in --app= mode');
      const args1 = fs.readFileSync(chromeLog, 'utf8').trim().split('\n');
      assert.ok(args1.includes(`--app=http://127.0.0.1:${port}/`));
      assert.ok(args1.includes(`--user-data-dir=${path.join(kdir, 'assistant', 'ui-profile')}`));
      assert.ok(args1.includes('--class=KriyaOne'));
      assert.ok(args1.includes('--no-first-run'));
      assert.ok(args1.includes('--no-default-browser-check'));
      assert.equal(fs.existsSync(xdgLog), false);

      // 2) KRIYA_OPEN_BROWSER=default falls back to xdg-open
      fs.rmSync(chromeLog, { force: true });
      const r2 = await runAsync([script, ...common], {
        HOME: tmp,
        DISPLAY: ':0',
        KRIYA_OPEN_BROWSER: 'default',
        PATH: `${binWithChrome}:${minimalSysPath}`,
      });
      assert.equal(r2.status, 0, `default fallback failed: ${r2.stderr}`);
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(fs.existsSync(chromeLog), false);
      assert.equal(fs.readFileSync(xdgLog, 'utf8').trim(), `http://127.0.0.1:${port}/`);

      // 3) No Chromium browser on PATH -> falls back to xdg-open (when neither google-chrome nor chromium is in minimalSysPath)
      fs.rmSync(xdgLog, { force: true });
      const hasSysChromium = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'brave-browser', 'microsoft-edge'].some(
        (b) => fs.existsSync(`/usr/bin/${b}`) || fs.existsSync(`/bin/${b}`),
      );
      if (!hasSysChromium) {
        const r3 = await runAsync([script, ...common], { HOME: tmp, DISPLAY: ':0', PATH: `${binOnlyXdg}:${minimalSysPath}` });
        assert.equal(r3.status, 0, `xdg fallback failed: ${r3.stderr}`);
        await new Promise((r) => setTimeout(r, 300));
        assert.equal(fs.readFileSync(xdgLog, 'utf8').trim(), `http://127.0.0.1:${port}/`);
      }

      // 4) Headless (no DISPLAY and no WAYLAND_DISPLAY) -> skips browser cleanly
      fs.rmSync(chromeLog, { force: true });
      fs.rmSync(xdgLog, { force: true });
      const r4 = await runAsync([script, ...common], { HOME: tmp, PATH: `${binWithChrome}:${minimalSysPath}` });
      assert.equal(r4.status, 0, `headless open failed: ${r4.stderr}`);
      assert.equal(fs.existsSync(chromeLog), false, 'headless must not launch chrome');
      assert.equal(fs.existsSync(xdgLog), false, 'headless must not launch xdg-open');
      assert.match(r4.stdout, new RegExp(`http://127\\.0\\.0\\.1:${port}/`));
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });
});
