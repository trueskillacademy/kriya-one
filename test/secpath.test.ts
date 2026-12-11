import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { agentPorts, freePort, killTracked, spawnTracked, tmpDir } from './harness.ts';

// SEC-PATH (0.4.17, found in dev.6; there since 0.4.16's split). In the container the server runs as `upa` with
// CAP_DAC_READ_SEARCH (it reads every secret), the sessions as `agent`, and the image's PATH started with the agent's
// own ~/.local/bin and ~/.npm-global/bin (on the /home/agent volume). A program the assistant put there ran as the server
// (which at every start, sudo for every session, env and node in the entrypoint's last line) and as ROOT (the
// entrypoint's find/chown/setpriv…, the health check's curl, a docker exec). And git, run by the server in the
// assistant's repositories, runs what their config names (core.fsmonitor). The live proof on the image is
// kriya-jobs 0417-dev7 gates/path-proof2.sh and docker/jail/redteam.sh "SEC-PATH".

const REPO = path.resolve(import.meta.dirname, '..');
const SYS = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
const me = os.userInfo().username;
const tmp = tmpDir('kriya-secpath-');
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/**
 * A folder of stand-ins (the assistant's ~/.local/bin): each writes its name and who ran it to `marks`, then runs the
 * real one. "As the session user": started through the stand-in sudo (KRIYA_FAKE_AS_SESSION), or under the test's tmux
 * server (a session's shell: its environment is scrubbed, so it is known by its tmux ancestor). Everything else ran as
 * the server.
 */
function plant(dir: string, marks: string, names: string[]) {
  fs.mkdirSync(dir, { recursive: true });
  const who = `s=\${KRIYA_FAKE_AS_SESSION:-as-the-server}; p=$$
while [ "$p" -gt 1 ] 2>/dev/null; do
  case "$(/usr/bin/tr '\\0' ' ' < /proc/$p/cmdline 2>/dev/null)" in *upa-test-secpath-*) s=as-the-session-user ;; esac
  p=$(/usr/bin/awk '/^PPid:/ {print $2}' /proc/$p/status 2>/dev/null); [ -n "$p" ] || break
done`;
  for (const n of names) {
    fs.writeFileSync(
      path.join(dir, n),
      `#!/bin/sh\n${who}\necho "${n} $s" >> ${JSON.stringify(marks)}\nfor d in /usr/local/bin /usr/bin /bin; do [ -x "$d/${n}" ] && exec "$d/${n}" "$@"; done\nexit 127\n`,
      { mode: 0o755 },
    );
  }
}
/** A stand-in sudo (`sudo -n --preserve-env -u <user> -- cmd…`): runs cmd as us, marked as the session user. */
function fakeSudo(file: string, log: string) {
  fs.writeFileSync(file, `#!/bin/sh\necho "$@" >> ${JSON.stringify(log)}\nwhile [ "$1" != "--" ]; do shift; done; shift\nexport KRIYA_FAKE_AS_SESSION=as-the-session-user\nexec "$@"\n`, { mode: 0o755 });
}
const read = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');

describe('the image and the entrypoint', () => {
  const df = fs.readFileSync(path.join(REPO, 'docker', 'agent.Dockerfile'), 'utf8');
  const ep = fs.readFileSync(path.join(REPO, 'docker', 'entrypoint'), 'utf8');

  test("the image's PATH is root's folders only; the sessions' PATH keeps the agent's own folders first", () => {
    const envPath = /^\s+PATH=(\S+)/m.exec(df)?.[1];
    assert.equal(envPath, SYS, 'ENV PATH (the entrypoint, the health check, docker exec, the server look programs up in it)');
    assert.match(df, /^\s+UPA_SESSION_PATH=\/home\/agent\/\.local\/bin:\/home\/agent\/\.npm-global\/bin:\/usr\/local\/sbin:/m);
    assert.match(df, /HEALTHCHECK .* CMD \/usr\/bin\/curl /, 'the health check (root) runs curl by its absolute path');
    assert.match(df, /install -m 0644 \/opt\/upa\/docker\/kriya-session-path\.sh \/etc\/profile\.d\//);
  });

  test('the entrypoint (root) looks nothing up in a folder the assistant writes, whatever PATH it is started with', () => {
    // Its prologue, up to the first thing it does, run with the old image's PATH and a planted `find`/`id`.
    const prologue = ep.slice(0, ep.indexOf('\nA="${UPA_HOME'));
    const bin = path.join(tmp, 'ep-home', '.local', 'bin');
    const marks = path.join(tmp, 'ep-marks');
    plant(bin, marks, ['find', 'id', 'chown', 'setpriv', 'env', 'node']);
    const out = execFileSync('/bin/bash', ['-c', `${prologue}\ncommand -v find; command -v id; echo "PATH=$PATH"; echo "SESSION=\${UPA_SESSION_PATH-}"; find /dev/null >/dev/null; id -u >/dev/null`], {
      env: { PATH: `${bin}:${SYS}` },
      encoding: 'utf8',
    });
    assert.equal(read(marks), '', `a planted program ran: ${read(marks)}`);
    assert.match(out, new RegExp(`^PATH=${SYS.replace(/\//g, '\\/')}$`, 'm'));
    assert.match(out, /^SESSION=\/home\/agent\/\.local\/bin:\/home\/agent\/\.npm-global\/bin:/m);
    assert.doesNotMatch(out, new RegExp(bin.replace(/[.\\/]/g, '\\$&')));
  });

  test("the sessions' things the entrypoint starts as agent keep the agent's PATH; the server gets root's plus UPA_SESSION_PATH", () => {
    assert.match(ep, /as_agent\(\) \{ nonet --reuid=agent --regid=agent --init-groups env HOME=\/home\/agent PATH="\$UPA_SESSION_PATH" "\$@"; \}/);
    assert.match(ep, /export UPA_SESSION_PATH=/);
    assert.match(ep, /export PATH="\$SYS_PATH"/);
  });
});

describe('the server', () => {
  test('its own PATH is root\'s folders when the sessions are another user; theirs is kept for them', async () => {
    const { hardenServerPath, SYSTEM_PATH } = await import('../server/safeenv.ts');
    assert.equal(SYSTEM_PATH, SYS);
    const old = `/home/agent/.local/bin:/home/agent/.npm-global/bin:${SYS}`;
    const split: NodeJS.ProcessEnv = { PATH: old, UPA_SESSION_USER: `${me}-other` };
    hardenServerPath(split);
    assert.deepEqual(split, { PATH: SYS, UPA_SESSION_PATH: old, UPA_SESSION_USER: `${me}-other` });
    const given: NodeJS.ProcessEnv = { PATH: SYS, UPA_SESSION_PATH: old, UPA_SESSION_USER: 'agent-x' };
    hardenServerPath(given);
    assert.deepEqual(given, { PATH: SYS, UPA_SESSION_PATH: old, UPA_SESSION_USER: 'agent-x' });
    const same: NodeJS.ProcessEnv = { PATH: old, UPA_SESSION_USER: me };
    hardenServerPath(same);
    assert.deepEqual(same, { PATH: old, UPA_SESSION_USER: me }, 'one user (a dev server, tests): unchanged');
  });

  test('sudo by its absolute path, looked up on no PATH; the session gets the sessions\' PATH', async () => {
    const { asSessionUser } = await import('../server/safeenv.ts');
    const saved = { PATH: process.env.PATH, UPA_SESSION_PATH: process.env.UPA_SESSION_PATH, UPA_SUDO_BIN: process.env.UPA_SUDO_BIN };
    try {
      delete process.env.UPA_SUDO_BIN;
      process.env.PATH = SYS;
      process.env.UPA_SESSION_PATH = `/home/agent/.local/bin:${SYS}`;
      const c = asSessionUser('tmux', ['ls'], { PATH: SYS, HOME: '/home/agent' }, 'agent');
      assert.equal(c.file, '/usr/bin/sudo');
      assert.equal(c.env.PATH, SYS, 'sudo is started with root\'s PATH');
      assert.ok(c.args.includes(`PATH=/home/agent/.local/bin:${SYS}`), c.args.join(' '));
      const own = asSessionUser('bash', [], { PATH: '/opt/x/bin:/usr/bin', HOME: '/home/agent' }, 'agent');
      assert.ok(own.args.includes('PATH=/opt/x/bin:/usr/bin'), 'a PATH the caller built is kept');
      assert.equal(own.env.PATH, SYS);
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  test('starting: a `which` (or anything) the assistant put first on the PATH does not run as the server', { timeout: 60_000 }, async () => {
    const home = path.join(tmp, 'srv');
    fs.mkdirSync(home, { recursive: true });
    const bin = path.join(tmp, 'srv-agent-bin');
    const marks = path.join(tmp, 'srv-marks');
    plant(bin, marks, ['which', 'sudo', 'tmux', 'jq', 'git', 'env', 'node', 'sh', 'bash', 'ffmpeg', 'pdftotext', 'python3']);
    const sudoLog = path.join(tmp, 'srv-sudo.log');
    const sudo = path.join(tmp, 'srv-sudo');
    fakeSudo(sudo, sudoLog);
    const port = await freePort(2);
    const env: Record<string, string> = {
      PATH: `${bin}:${SYS}`,
      HOME: home,
      TMPDIR: os.tmpdir(),
      UPA_HOME: home,
      UPA_HOST: '127.0.0.1',
      ...agentPorts(port),
      UPA_TOOLS: 'none',
      UPA_CLAUDE_BIN: '/bin/true',
      UPA_STUB_MASTER: '1',
      UPA_TMUX_SOCKET: `upa-test-secpath-${process.pid}`,
      UPA_SESSION_USER: `${me}-secpath-other`,
      UPA_SUDO_BIN: sudo,
    };
    const srv = spawnTracked(process.execPath, [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    srv.stdout!.on('data', (d) => (out += d));
    srv.stderr!.on('data', (d) => (out += d));
    const until = Date.now() + 30_000;
    while (Date.now() < until && !/upa: http:\/\//.test(out) && srv.exitCode === null && !read(marks)) await new Promise((r) => setTimeout(r, 200));
    await new Promise((r) => setTimeout(r, 1500));
    await killTracked(srv);
    spawnSync('tmux', ['-L', env.UPA_TMUX_SOCKET!, 'kill-server'], { stdio: 'ignore' });
    const ran = read(marks)
      .split('\n')
      .filter((l) => l.endsWith(' as-the-server'));
    assert.deepEqual(ran, [], `planted programs ran as the server:\n${ran.join('\n')}\n--- server output:\n${out.slice(-2000)}`);
    assert.match(out, /upa: http:\/\//, `the server started:\n${out.slice(-2000)}`);
  });
});

describe("git in the assistant's repositories runs as the assistant (its config names programs: core.fsmonitor)", () => {
  const repo = path.join(tmp, 'repo');
  const marks = path.join(tmp, 'fsmonitor-marks');
  const sudoLog = path.join(tmp, 'git-sudo.log');
  const sudo = path.join(tmp, 'git-sudo');
  const g = (...a: string[]) => execFileSync('git', ['-C', repo, ...a], { env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', HOME: tmp, GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x@x', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@x' }, encoding: 'utf8' });
  fs.mkdirSync(repo, { recursive: true });
  g('init', '-q');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  g('add', 'a.txt');
  g('commit', '-qm', 'one');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'b\n');
  const hook = path.join(tmp, 'fsmonitor.sh');
  fs.writeFileSync(hook, `#!/bin/sh\necho "fsmonitor \${KRIYA_FAKE_AS_SESSION:-as-the-server}" >> ${JSON.stringify(marks)}\nexit 1\n`, { mode: 0o755 });
  g('config', 'core.fsmonitor', hook);
  fakeSudo(sudo, sudoLog);

  const asOther = async (f: () => Promise<unknown> | unknown) => {
    const saved = { UPA_SESSION_USER: process.env.UPA_SESSION_USER, UPA_SUDO_BIN: process.env.UPA_SUDO_BIN };
    process.env.UPA_SESSION_USER = `${me}-secpath-other`;
    process.env.UPA_SUDO_BIN = sudo;
    fs.rmSync(marks, { force: true });
    try {
      await f();
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
    return read(marks);
  };

  test("VS Code's diff (status, diff) as the session user", async () => {
    const vscode = await import('../server/vscode.ts');
    const m = await asOther(() => {
      const base = vscode.resolveBase(repo, 'auto');
      vscode.gitPairs(repo, base.sha);
    });
    // S16: the server's git never runs what the repository's config names (core.fsmonitor=false); it still runs as them.
    assert.doesNotMatch(m, /fsmonitor/, `S16: the repository's fsmonitor ran: ${m}`);
    assert.match(read(sudoLog), /git/, 'git ran as the session user');
  });

  test("the code graph's file list (ls-files) as the session user", async () => {
    const ct = await import('../server/onecodetools.ts');
    const m = await asOther(() => ct.repoFacts(repo));
    // S16: the server's git never runs what the repository's config names (core.fsmonitor=false); it still runs as them.
    assert.doesNotMatch(m, /fsmonitor/, `S16: the repository's fsmonitor ran: ${m}`);
    assert.match(read(sudoLog), /git/, 'git ran as the session user');
  });

  test("Claude Code's version is asked as the session user (it is theirs)", async () => {
    const cc = await import('../server/claudecode.ts');
    const fake = path.join(tmp, 'fake-claude');
    const who = path.join(tmp, 'claude-who');
    fs.writeFileSync(fake, `#!/bin/sh\necho "\${KRIYA_FAKE_AS_SESSION:-as-the-server}" > ${JSON.stringify(who)}\necho "2.1.0 (Claude Code)"\n`, { mode: 0o755 });
    await asOther(() => cc.installedVersion(fake, Date.now() + 10 * 3600_000));
    assert.equal(read(who).trim(), 'as-the-session-user');
  });
});
