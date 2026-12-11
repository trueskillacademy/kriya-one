import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';

// Session-uid hardening, the part that runs anywhere: how the server starts what Claude or a tool controls (tmux, app
// backends) as the session user, and what the agent image sets up for it. The live proof against the real image is
// test/image/session-uid.image.ts (npm run test:image), and docker/verify/verify-session-uid.sh for a running agent.

const { asSessionUser, scrubbedEnv } = await import('../server/safeenv.ts');
const REPO = path.resolve(import.meta.dirname, '..');
const me = os.userInfo().username;

describe('asSessionUser', () => {
  test('runs directly without UPA_SESSION_USER, or when it is this user', () => {
    assert.deepEqual(asSessionUser('tmux', ['-L', 'x', 'ls'], { PATH: '/bin' }, ''), { file: 'tmux', args: ['-L', 'x', 'ls'], env: { PATH: '/bin' } });
    assert.deepEqual(asSessionUser('tmux', ['ls'], { PATH: '/bin' }, me), { file: 'tmux', args: ['ls'], env: { PATH: '/bin' } });
  });

  test('another user: sudo --preserve-env -u <user> env, the environment through sudo, never on the command line', () => {
    const c = asSessionUser('tmux', ['-L', 'upa', 'new-session'], { PATH: '/usr/bin:/bin', HOME: '/home/agent', UPA_TOKEN: 'per-session', GH_TOKEN: 'gh-0000-secret' }, 'agent');
    assert.equal(c.file, '/usr/bin/sudo');
    const unset = ['SUDO_COMMAND', 'SUDO_USER', 'SUDO_UID', 'SUDO_GID', 'SUDO_HOME', 'MAIL'].flatMap((k) => ['-u', k]);
    assert.deepEqual(c.args, ['-n', '--preserve-env', '-u', 'agent', '--', '/usr/bin/env', ...unset, 'PATH=/usr/bin:/bin', 'HOME=/home/agent', 'tmux', '-L', 'upa', 'new-session']);
    // SEC-PATH: sudo itself is started with root's PATH (and by its absolute path); the PATH above is the session's.
    assert.deepEqual(c.env, { PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', HOME: '/home/agent', UPA_TOKEN: 'per-session', GH_TOKEN: 'gh-0000-secret' });
    assert.ok(!c.args.join(' ').includes('per-session') && !c.args.join(' ').includes('gh-0000-secret'));
  });

  test('a platform secret in the server environment never reaches the command line or sudo', () => {
    const env = { PATH: '/bin', HOME: '/home/agent', UPA_PASSWORD: 'pw-0000-secret', UPA_SSO_KEY: 'sso-0000-secret', UPA_LAUNCHPAD_TOKEN: 'lp-0000-secret', UPA_INBOUND_TOKEN: 'in-0000-secret', CLAUDE_CODE_OAUTH_TOKEN: 'cc-0000-secret' };
    const c = asSessionUser('bash', ['app.sh'], scrubbedEnv(env), 'agent');
    const all = JSON.stringify(c);
    for (const v of Object.values(env).filter((v) => v.endsWith('-secret'))) assert.ok(!all.includes(v), v);
  });

  test('the user from UPA_SESSION_USER by default', () => {
    const old = process.env.UPA_SESSION_USER;
    process.env.UPA_SESSION_USER = 'someone-else';
    try {
      assert.equal(asSessionUser('tmux', [], {}).file, '/usr/bin/sudo');
    } finally {
      if (old === undefined) delete process.env.UPA_SESSION_USER;
      else process.env.UPA_SESSION_USER = old;
    }
  });
});

describe('agent image', () => {
  const df = fs.readFileSync(path.join(REPO, 'docker', 'agent.Dockerfile'), 'utf8');
  const ep = fs.readFileSync(path.join(REPO, 'docker', 'entrypoint'), 'utf8');

  test('a server user apart from the session user, and /run (the secrets) only for it', () => {
    assert.match(df, /useradd -r -M -d \/home\/agent -u \$\{SERVER_UID\} -g \$\{AGENT_GID\} -s \/usr\/sbin\/nologin upa/);
    assert.match(df, /chown upa:root \/run && chmod 0700 \/run/);
    assert.match(ep, /chown upa:root \/run && chmod 0700 \/run/);
  });

  test('sudo: the server may become the session user (env only); the sessions only apt installs', () => {
    assert.match(df, /'upa ALL=\(agent\) NOPASSWD:SETENV: \/usr\/bin\/env'/);
    assert.match(df, /'agent ALL=\(root\) NOPASSWD: \/opt\/upa\/docker\/upa-install apt \*, \/usr\/local\/bin\/upa-install apt \*, \/opt\/upa\/docker\/upa-install list, \/usr\/local\/bin\/upa-install list'/);
    assert.doesNotMatch(df, /upa-install script|NOPASSWD: ALL/);
  });

  test('the server runs as upa with only CAP_DAC_READ_SEARCH and starts sessions as agent', () => {
    assert.match(ep, /exec setpriv --bounding-set=-net_admin --reuid=upa --regid=agent --init-groups \\\n\s+--inh-caps=-all,\+dac_read_search --ambient-caps=-all,\+dac_read_search \\\n\s+env HOME=\/home\/agent USER=agent LOGNAME=agent UPA_SESSION_USER=agent node \/opt\/upa\/server\/main.ts/);
  });

  test('tmux, app backends and tool MCP servers go through asSessionUser', () => {
    const tmux = fs.readFileSync(path.join(REPO, 'server', 'tmux.ts'), 'utf8');
    const apps = fs.readFileSync(path.join(REPO, 'server', 'apps.ts'), 'utf8');
    const safeenv = fs.readFileSync(path.join(REPO, 'server', 'safeenv.ts'), 'utf8');
    assert.match(tmux, /asSessionUser\('tmux'/);
    const guard = fs.readFileSync(path.join(REPO, 'server', 'toolguard.ts'), 'utf8');
    // One way for every secret: the child's environment through sudo --preserve-env, no second channel.
    // 0.4.12 SEC1: the same environment, whether the backend runs in the command jail or not.
    assert.match(apps, /const base = \{ \.\.\.scrubbedEnv\(\), .*\.\.\.hidden \};/);
    assert.match(apps, /asSessionUser\(cmdBin, cmdArgs, base\)/);
    assert.match(apps, /asSessionUser\(jailBin\(\), \['run', '--', cmdBin, \.\.\.cmdArgs\], \{\s*\.\.\.base,/);
    assert.match(guard, /asSessionUser\(entry\.command, entry\.args, \{ \.\.\.scrubbedEnv\(\), \.\.\.entry\.env \}\)/);
    for (const src of [apps, guard, safeenv]) assert.doesNotMatch(src, /asSessionUserHidden|preamble/);
    assert.doesNotMatch(tmux, /execFileP\('tmux'/);
  });
});
