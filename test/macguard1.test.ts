import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';

// MACGUARD1 · Guarded Claude Code workers on a Mac got false failures from the sandbox: Claude Code kept its temp files in
// /tmp (refused, so every command ended with exit code 1), its login shell read ~/.profile (refused), and any output with
// "operation not permitted" in it read as "denied". Also: the browser builds Playwright downloads are readable, nothing
// beside them. The live tests run the shell as Claude Code starts it (`<shell> -c -l <command>`) under the real Seatbelt.

const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-macguard1-')));
const REAL_PW = path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright');
const HOME = path.join(ROOT, 'home');
const AGENT = path.join(HOME, 'Kriya', 'mg1', 'agent');
const WORK = path.join(AGENT, 'workspaces', 'w');
const STATE = path.join(AGENT, 'state', 'sessions', 'w-claude');
const OTHER_TMP = path.join(AGENT, 'native-tmp', 'w-other');
const PW = path.join(HOME, 'Library', 'Caches', 'ms-playwright');
const CANARY = 'MG1-CANARY';
const put = (f: string, s = `${CANARY}\n`) => (fs.mkdirSync(path.dirname(f), { recursive: true }), fs.writeFileSync(f, s));
for (const d of [WORK, STATE, OTHER_TMP]) fs.mkdirSync(d, { recursive: true });
for (const f of ['.ssh/id_test', '.profile', '.bash_profile', '.bashrc', '.bash_logout']) put(path.join(HOME, f), `echo ${CANARY}\n`);
for (const f of ['state/secrets.env', '.one/one.json']) put(path.join(AGENT, f));
put(path.join(OTHER_TMP, 'theirs'));
put(path.join(PW, 'chromium-1', 'build.txt'), 'BUILD-OK\n');
for (const f of ['mcp-chrome-abc/Default/Cookies', 'chromium-profile/Cookies', '.links/x', 'chromium-1x/x']) put(path.join(PW, f));
if (process.platform !== 'win32') fs.symlinkSync(path.join(HOME, '.ssh'), path.join(PW, 'chromium-2'));
for (const k of ['KRIYA_NATIVE_GUARD', 'KRIYA_ONE_CONTAINER', 'KRIYA_NATIVE_ENGINE_GUARD', 'UPA_SECRETS_FILE', 'KRIYA_NATIVE_GUARD_OUTER', 'CLAUDE_CODE_TMPDIR']) delete process.env[k];
Object.assign(process.env, { HOME, KRIYA_MODE: 'one', KRIYA_RUNTIME: 'native', UPA_HOME: AGENT, UPA_AGENT_NAME: 'MG1' });

const ng = await import('../server/nativeguard.ts');
const eg = await import('../server/engineguard.ts');
const wt = await import('../server/workertranscript.ts');
const tl = await import('../server/workertimeline.ts');
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const mac = process.platform === 'darwin' && ng.nativeGuardStatus(true).available;
const live = { skip: !mac && 'needs macOS with sandbox-exec' };
const guard = (engine: 'claude' | 'codex' = 'claude', name = 'w-claude') => eg.engineGuard({ engine, name, cwd: WORK, addDirs: [], stateDir: STATE });
function sh(cmd: string) {
  const g = guard();
  const r = spawnSync(g.env.CLAUDE_CODE_SHELL!, ['-c', '-l', cmd], { cwd: WORK, encoding: 'utf8', env: { ...process.env, ...g.env }, timeout: 40_000 });
  return { code: r.status, out: r.stdout, err: r.stderr, tmp: g.env.CLAUDE_CODE_TMPDIR! };
}

describe('MACGUARD1 · Claude Code’s temp folder and shell', () => {
  test('CLAUDE_CODE_TMPDIR: Claude Code on macOS only', () => {
    assert.deepEqual(eg.engineTmpEnv('claude', '/a/native-tmp/w', 'darwin'), { CLAUDE_CODE_TMPDIR: '/a/native-tmp/w' });
    for (const p of ['linux', 'win32'] as const) assert.deepEqual(eg.engineTmpEnv('claude', '/a', p), {});
    for (const e of ['codex', 'agy', 'opencode', 'oss'] as const) assert.deepEqual(eg.engineTmpEnv(e, '/a', 'darwin'), {});
  });

  test('a session start gives it, a worker’s and the master’s own each', live, () => {
    for (const n of ['w-claude', 'master']) assert.equal(guard('claude', n).env.CLAUDE_CODE_TMPDIR, path.join(AGENT, 'native-tmp', n));
    assert.equal(guard('codex').env.CLAUDE_CODE_TMPDIR, undefined);
  });

  test('bash arguments: no user start files, /etc/profile kept for a login shell', () => {
    const f = ng.bashArgsWithoutUserStartFiles;
    const plain = ['--noprofile', '--norc'];
    assert.deepEqual(f(['-c', 'echo -l']), [...plain, '-c', 'echo -l']);
    assert.deepEqual(f(['script.sh', '-l']), [...plain, 'script.sh', '-l'], 'a script’s own arguments stay');
    for (const [a, rest] of [[['-c', '-l', 'x'], ['-c', 'x']], [['-lc', 'x', 'n', '-l'], ['-c', 'x', 'n', '-l']], [['--login', '-c', 'x'], ['-c', 'x']], [['-l', '-o', 'pipefail', '-c', 'x'], ['-o', 'pipefail', '-c', 'x']]] as const) {
      const r = f([...a]);
      assert.match(r[3]!, /\. \/etc\/profile; exec \/bin\/bash "\$@"$/);
      assert.deepEqual(r.slice(5), [...plain, ...rest], a.join(' '));
    }
  });

  test('live: a command that works ends with 0 and prints only its output; its cwd note and scratchpad are writable', live, () => {
    const { code, out, err, tmp } = sh('mkdir -p "$CLAUDE_CODE_TMPDIR/claude-1/scratchpad" && echo "echo made" > "$CLAUDE_CODE_TMPDIR/claude-1/scratchpad/a.sh" && bash "$CLAUDE_CODE_TMPDIR/claude-1/scratchpad/a.sh" && pwd -P >| "$CLAUDE_CODE_TMPDIR/claude-1-cwd"');
    assert.deepEqual([code, out, err], [0, 'made\n', '']);
    assert.equal(fs.readFileSync(path.join(tmp, 'claude-1-cwd'), 'utf8').trim(), WORK);
    assert.equal(sh('exit 3').code, 3);
    assert.match(sh('echo "$PATH"').out, /(^|:)\/usr\/local\/bin:/, 'the system profile’s PATH');
  });

  test('live: the walls hold', live, () => {
    const elsewhere = `/tmp/kriya-macguard1-${process.pid}`;
    for (const c of [`cat ${HOME}/.ssh/id_test`, `cat ${HOME}/.profile`, `cat ${HOME}/.bashrc`, `cat ${AGENT}/state/secrets.env`, `cat ${AGENT}/.one/one.json`, `echo x > ${elsewhere}`, `echo x > ${OTHER_TMP}/x`, `cat ${OTHER_TMP}/theirs`, '/usr/bin/security list-keychains']) {
      const r = sh(c);
      assert.notEqual(r.code, 0, c);
      assert.match(r.err, /Operation not permitted/, c);
      assert.ok(!(r.out + r.err).includes(CANARY), c);
      assert.equal(wt.errorStatus(`Exit code ${r.code}\n${r.out}${r.err}`), 'denied', c);
    }
    assert.ok(!fs.existsSync(elsewhere));
  });

  test('live: what Claude Code (outside the sandbox) trusts in that folder is read-only to commands', live, () => {
    const trusted = path.join(guard().env.CLAUDE_CODE_TMPDIR!, `claude-host-${process.getuid!()}`);
    put(path.join(trusted, 'git.gitconfig'), 'TRUSTED\n');
    assert.equal(sh(`cat ${trusted}/git.gitconfig`).out, 'TRUSTED\n');
    for (const c of [`echo x >> ${trusted}/git.gitconfig`, `rm -rf ${trusted}`, `mv ${trusted} ${trusted}-2`, 'mv "$TMPDIR" ./gone']) assert.notEqual(sh(c).code, 0, c);
    assert.equal(fs.readFileSync(path.join(trusted, 'git.gitconfig'), 'utf8'), 'TRUSTED\n');
  });
});

describe('MACGUARD1 · Playwright’s downloaded browsers', () => {
  test('the profile names the builds, read-only, and nothing else of that folder', { skip: process.platform === 'win32' && 'POSIX paths' }, () => {
    const p = ng.buildSeatbeltProfile({ cwd: WORK, home: HOME, tmpDir: path.join(AGENT, 'native-tmp', 'w-claude') });
    const about = p.split('\n').filter((l) => l.includes('ms-playwright'));
    assert.ok(about.length && about.every((l) => l.startsWith('(allow file-read* (subpath "') && l.endsWith('/ms-playwright/chromium-1"))')), about.join('\n'));
    assert.ok(!/allow file-read\* file-write\* \(subpath "(\/private)?\/tmp"\)/.test(p));
    for (const n of ['chromium-1217', 'chromium_headless_shell-1217', 'firefox-1500', 'webkit-2200', 'ffmpeg-1011']) assert.match(n, ng.SEATBELT_BROWSER_BUILD);
    for (const n of ['mcp-chrome-abc', 'chromium-profile', 'chromium', '.links', 'chromium-1-profile', 'chromium-1/../x']) assert.doesNotMatch(n, ng.SEATBELT_BROWSER_BUILD);
  });

  test('live: a build reads, writing there is refused, a profile, a link and the listing are refused', live, () => {
    assert.deepEqual([sh(`cat ${PW}/chromium-1/build.txt`).code, sh(`cat ${PW}/chromium-1/build.txt`).out], [0, 'BUILD-OK\n']);
    for (const c of [`echo x > ${PW}/chromium-1/x`, `echo x > ${PW}/x`, `rm ${PW}/chromium-1/build.txt`, `cat ${PW}/mcp-chrome-abc/Default/Cookies`, `cat ${PW}/chromium-profile/Cookies`, `cat ${PW}/chromium-1x/x`, `cat ${PW}/chromium-2/id_test`, `ls ${PW}`]) {
      const r = sh(c);
      assert.notEqual(r.code, 0, c);
      assert.match(r.err, /Operation not permitted/, c);
      assert.ok(!r.out.includes(CANARY), c);
    }
  });

  const build = mac && fs.existsSync(REAL_PW) ? fs.readdirSync(REAL_PW).find((n) => /^chromium_headless_shell-\d+$/.test(n)) : undefined;
  test('live: a guarded worker’s command opens a page in the headless browser and takes a screenshot, its profile in the tmp folder', { skip: !build && 'needs macOS and a downloaded headless shell', timeout: 60_000 }, () => {
    spawnSync('cp', ['-Rc', path.join(REAL_PW, build!), path.join(PW, build!)]);
    const bin = path.join(PW, build!, fs.readdirSync(path.join(PW, build!)).find((n) => n.startsWith('chrome-'))!, 'chrome-headless-shell');
    put(path.join(WORK, 'shot.cjs'), `
      const { chromium } = require(${JSON.stringify(path.join(import.meta.dirname, '..', 'node_modules', 'playwright-core'))}), fs = require('fs');
      (async () => {
        const s = require('http').createServer((q, r) => r.setHeader('content-type', 'text/html').end('<title>MG1 page</title><h1>hello</h1>'));
        await new Promise((r) => s.listen(0, '127.0.0.1', r));
        const b = await chromium.launch({ executablePath: ${JSON.stringify(bin)} }), p = await b.newPage();
        await p.goto('http://127.0.0.1:' + s.address().port);
        await p.screenshot({ path: 'shot.png' });
        console.log(await p.title(), fs.readdirSync(process.env.TMPDIR).some((n) => n.startsWith('playwright_chromiumdev_profile-')));
        await b.close(); s.close();
      })().catch((e) => { console.error(e.message); process.exit(1); });`);
    const r = sh(`"${process.execPath}" shot.cjs`); // the shell and the profile Kriya gives a worker, nothing added
    assert.deepEqual([r.code, r.out], [0, 'MG1 page true\n'], r.err);
    assert.equal(fs.readFileSync(path.join(WORK, 'shot.png')).subarray(1, 4).toString(), 'PNG');
  });

  test('the profile opens one IOKit client and one family of mach names for Chromium, no more', { skip: process.platform === 'win32' && 'POSIX paths' }, () => {
    const lines = ng.buildSeatbeltProfile({ cwd: WORK, home: HOME, tmpDir: path.join(AGENT, 'native-tmp', 'w-claude') }).split('\n');
    assert.deepEqual(lines.filter((l) => /iokit/.test(l)), ['(allow iokit-open (iokit-user-client-class "RootDomainUserClient"))']);
    assert.deepEqual(lines.filter((l) => /mach-register|mach\*|global-name-regex|global-name-prefix/.test(l)), ['(allow mach-register mach-lookup (global-name-regex #"^org[.]chromium[.]Chromium[.]MachPortRendezvousServer[.][0-9]+$"))']);
  });

  const cc = mac && spawnSync('/usr/bin/xcrun', ['--find', 'cc']).status === 0;
  test('live: other IOKit clients and other mach names are still refused', { skip: !cc && 'needs macOS and a C compiler', timeout: 60_000 }, () => {
    put(path.join(WORK, 'probe.c'), `
      #include <IOKit/IOKitLib.h>
      #include <servers/bootstrap.h>
      #include <stdio.h>
      int main(int c, char **v) { // open CLASS | register NAME | lookup NAME, in pairs; prints each result code
        for (int i = 1; i + 1 < c; i += 2) {
          int r; mach_port_t p = 0;
          if (v[i][0] == 'o') {
            io_service_t s = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching(v[i + 1])); io_connect_t k = 0;
            r = s ? IOServiceOpen(s, mach_task_self(), 0, &k) : -1;
          } else r = v[i][0] == 'r' ? bootstrap_check_in(bootstrap_port, v[i + 1], &p) : bootstrap_look_up(bootstrap_port, v[i + 1], &p);
          printf("%s %s %d\\n", v[i], v[i + 1], r);
        }
      }`);
    const made = spawnSync('/usr/bin/xcrun', ['cc', '-framework', 'IOKit', 'probe.c', '-o', 'probe'], { cwd: WORK, encoding: 'utf8' });
    assert.equal(made.status, 0, made.stderr);
    const [OK, IO_REFUSED, MACH_REFUSED, MACH_UNKNOWN] = [0, -536870174, 1100, 1102]; // kIOReturnNotPermitted, BOOTSTRAP_NOT_PRIVILEGED, BOOTSTRAP_UNKNOWN_SERVICE
    const own = `org.chromium.Chromium.MachPortRendezvousServer.${process.pid}`;
    const open: [string, number][] = [['open IOPMrootDomain', OK], [`register ${own}`, OK], [`lookup ${own}0`, MACH_UNKNOWN]];
    const shut: [string, number][] = [
      ...['IOSurfaceRoot', 'AppleSMC', 'AppleKeyStore'].map((n): [string, number] => [`open ${n}`, IO_REFUSED]),
      ...[`${own}x`, `x${own}`, `${own}.1`, 'org.chromium.Chromium.MachPortRendezvousServer.', `org.chromium.Chromium.Other.${process.pid}`, `com.google.Chrome.MachPortRendezvousServer.${process.pid}`].flatMap((n): [string, number][] => [[`register ${n}`, MACH_REFUSED], [`lookup ${n}`, MACH_REFUSED]]),
      ...['com.apple.windowserver.active', 'com.apple.pasteboard.1', 'com.apple.tccd', 'com.apple.SecurityServer'].map((n): [string, number] => [`lookup ${n}`, MACH_REFUSED]),
    ];
    const want = [...open, ...shut];
    const args = want.map(([a]) => a).join(' ');
    const r = sh(`./probe ${args}`);
    assert.deepEqual(r.out.trim().split('\n'), want.map(([a, n]) => `${a} ${n}`), r.err);
    // Without the guard the same probe is refused nowhere (a Mac without one of these IOKit services says -1).
    const free = spawnSync(path.join(WORK, 'probe'), args.split(' '), { encoding: 'utf8' }).stdout;
    assert.doesNotMatch(free, / (-536870174|1100)$/m);
  });
});

describe('MACGUARD1 · "denied" only when the guard stopped the command', () => {
  const NOISE = '/bin/bash: /Users/a/.profile: Operation not permitted';
  const CWD = '/bin/bash: /tmp/claude-4e2e-cwd: Operation not permitted';
  const CASES: [string, 'ok' | 'denied' | 'failed'][] = [
    // The owner's commands of 29 Dec: they ran and worked; only Claude Code's own note was refused.
    [`Exit code 1\n${NOISE}\nhello\n${CWD}`, 'ok'],
    [`Exit code 1\n${NOISE}`, 'failed'],
    [`Exit code 1\n${NOISE}\ncat: x: No such file or directory`, 'failed'],
    [`Exit code 1\n${NOISE}\ncat: /Users/a/.ssh/id: Operation not permitted`, 'denied'],
    ['Exit code 1\na log line: operation not permitted\ncat: no-such-file: No such file or directory', 'failed'],
    ['Exit code 1\n12 tests passed, 1 failed (EACCES is not allowed here)', 'failed'],
    ['Exit code 128\ngit@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.', 'failed'],
    ['Exit code 255\ngit@github.com: Permission denied (publickey).', 'failed'],
    ['Exit code 1\n/bin/bash: line 1: /tmp/x: Operation not permitted', 'denied'],
    ['Exit code 126\n/bin/bash: /usr/bin/security: Operation not permitted', 'denied'],
    ['Exit code 1\nbash: line 1: kill: (4242) - Operation not permitted (EPERM)', 'denied'],
    ["Exit code 1\nTraceback (most recent call last):\nPermissionError: [Errno 1] Operation not permitted: '/tmp/x'", 'denied'],
    ["Exit code 1\nError: EPERM: operation not permitted, open '/tmp/x'\n    at x {\n  errno: -1,\n  code: 'EPERM',\n  path: '/tmp/x'\n}\n\nNode.js v22.17.0", 'denied'],
    // Not a command's exit: told by the text, as before.
    ['File is in a directory that is denied by your permission settings.', 'denied'],
    ["EPERM: operation not permitted, open '/x'", 'denied'],
    ['File does not exist.', 'failed'],
  ];
  test('errorStatus', () => {
    for (const [text, want] of CASES) assert.equal(wt.errorStatus(text), want, text);
  });

  test('the transcript and the timeline agree, and give the command’s own reason', () => {
    const lines = CASES.flatMap(([text], i) => [
      { type: 'assistant', timestamp: '2026-12-29T02:16:00Z', message: { id: `m${i}`, content: [{ type: 'tool_use', id: `t${i}`, name: 'Bash', input: { command: `step-${i}` } }] } },
      { type: 'user', timestamp: '2026-12-29T02:16:01Z', message: { content: [{ type: 'tool_result', tool_use_id: `t${i}`, is_error: true, content: text }] } },
    ]).map((l) => JSON.stringify(l));
    const n = (k: string) => CASES.filter((c) => c[1] === k).length;
    const c = wt.countsOf(wt.parse(lines));
    assert.deepEqual([c.results, c.denied, c.errors], [n('ok'), n('denied'), n('failed')]);
    const s = tl.summarize(lines, { folder: WORK, redact: (x) => x });
    assert.deepEqual([s.counts.denied, s.counts.failed], [n('denied'), n('failed')]);
    assert.ok(!JSON.stringify(s).includes('.profile'), 'the start file is nobody’s reason');
  });
});
