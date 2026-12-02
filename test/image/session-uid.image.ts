import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

// Session-uid hardening against the real agent image (npm run test:image; needs Docker and the image, default
// kriya-agent:local, or KRIYA_TEST_IMAGE). One throwaway container with random platform secrets in /run/upa: the
// server (user upa) reads them, and nothing running as the session user (agent) can, not from the file, not from the
// environment of any of its processes, not from the server's process, and not through sudo.

const IMAGE = process.env.KRIYA_TEST_IMAGE || 'kriya-agent:local';
const NAME = `kriya-uidtest-${process.pid}`;
const docker = (...args: string[]) => spawnSync('docker', args, { encoding: 'utf8', timeout: 120_000 });
const hasImage = docker('image', 'inspect', IMAGE).status === 0;
const hasSplit = hasImage && docker('run', '--rm', '--network', 'none', '--entrypoint', 'id', IMAGE, 'upa').status === 0;
const skip = !hasImage ? `no image ${IMAGE}` : !hasSplit ? `${IMAGE} has no server user (built before the uid split)` : false;

const rnd = () => crypto.randomBytes(18).toString('base64url');
const SECRETS = { UPA_PASSWORD: rnd(), UPA_SSO_KEY: rnd(), UPA_LAUNCHPAD_TOKEN: rnd(), UPA_INBOUND_TOKEN: rnd(), GH_TOKEN: rnd() };
const SERVICE_TOKEN = rnd();
const PLATFORM = ['UPA_PASSWORD', 'UPA_SSO_KEY', 'UPA_LAUNCHPAD_TOKEN', 'UPA_INBOUND_TOKEN'] as const;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-uidtest-'));

/** Run a shell command in the container as `user`. */
const sh = (user: string, cmd: string) => docker('exec', '-u', user, NAME, 'bash', '-c', cmd);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  if (skip) return;
  for (const d of ['data', 'home', 'run']) fs.mkdirSync(path.join(dir, d), { mode: d === 'run' ? 0o700 : 0o775 });
  fs.writeFileSync(path.join(dir, 'run', 'secrets.json'), JSON.stringify(SECRETS), { mode: 0o600 });
  // The services view with a service token (launchpad services.ts writes it 0600 like the secrets).
  fs.writeFileSync(path.join(dir, 'run', 'services.json'), JSON.stringify({ schema: 1, services: { asr: { kind: 'asr', label: 'ASR', url: 'http://127.0.0.1:1', token: SERVICE_TOKEN } } }), { mode: 0o600 });
  const r = docker(
    'run', '-d', '--name', NAME, '--cap-add', 'DAC_READ_SEARCH',
    '-e', 'UPA_HOST_PORTS=all', '-e', 'UPA_AGENT_ID=uidtest', '-e', 'UPA_SECRETS_FILE=/run/upa/secrets.json', '-e', 'UPA_SERVICES_FILE=/run/upa/services.json', '-e', 'UPA_HOST=0.0.0.0', '-e', 'UPA_TOOLS=none',
    '-v', `${dir}/data:/agent`, '-v', `${dir}/home:/home/agent`, '-v', `${dir}/run:/run/upa:ro`,
    IMAGE,
  );
  assert.equal(r.status, 0, r.stderr);
  for (let i = 0; i < 90; i++) {
    if (sh('agent', 'curl -fsS http://127.0.0.1:7800/healthz').status === 0) break;
    await sleep(1000);
  }
  // The master session starts with the server; wait for its tmux server (as agent).
  for (let i = 0; i < 30 && sh('agent', 'pgrep -u agent tmux').status !== 0; i++) await sleep(1000);
});

after(() => {
  if (skip) return;
  docker('rm', '-f', NAME);
  // Some files are root's or the server user's: clear them from a throwaway root container.
  docker('run', '--rm', '--network', 'none', '-u', '0', '--entrypoint', 'rm', '-v', `${dir}:/x`, IMAGE, '-rf', '/x/data', '/x/home', '/x/run');
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('session uid', { skip }, () => {
  test('the server runs as upa, the tmux server and sessions as agent', () => {
    const server = sh('root', "ps -eo user=,args= | grep '[s]erver/main.ts'").stdout.trim();
    assert.match(server, /^upa\s/, server);
    // (sudo, briefly starting a tmux command for the server, is root's and is left out)
    const tmux = sh('root', "ps -eo user=,args= | grep '[t]mux' | awk '$2 != \"sudo\" {print $1}'").stdout.trim().split('\n').filter(Boolean);
    assert.ok(tmux.length > 0, 'no tmux server');
    for (const u of tmux) assert.equal(u.trim(), 'agent');
  });

  test('the server read the secrets: its login takes the password from the file', () => {
    const r = sh('agent', `printf %s '${SECRETS.UPA_PASSWORD}' | curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -X POST --data-urlencode password@- http://127.0.0.1:7800/login`);
    assert.match(r.stdout, /^303 .*\/$/, r.stdout + r.stderr);
    const bad = sh('agent', "curl -s -o /dev/null -w '%{redirect_url}' -X POST -d password=wrong http://127.0.0.1:7800/login");
    assert.match(bad.stdout, /\/login\?failed=1$/, 'a wrong password goes back to the login page');
  });

  test('agent can’t read the secrets or the services file, list /run, or open them by another path', () => {
    for (const cmd of ['cat /run/upa/secrets.json', 'cat /run/upa/services.json', 'ls /run', 'ls /run/upa', 'cat /proc/1/root/run/upa/secrets.json']) {
      const r = sh('agent', cmd);
      assert.notEqual(r.status, 0, `${cmd} worked`);
      assert.match(r.stderr, /Permission denied/, cmd);
    }
  });

  test('no process of agent has a platform secret in its environment, and the server’s is closed to it', () => {
    const env = sh('agent', 'for p in $(pgrep -u agent); do cat /proc/$p/environ 2>/dev/null | tr "\\0" "\\n"; done');
    assert.ok(env.stdout.includes('HOME=/home/agent'), 'read no environments at all');
    for (const k of PLATFORM) {
      assert.ok(!env.stdout.includes(SECRETS[k]), `${k} value in a session environment`);
      assert.doesNotMatch(env.stdout, new RegExp(`^${k}=`, 'm'), k);
    }
    assert.ok(!env.stdout.includes(SERVICE_TOKEN), 'a service token in a session environment');
    const pid = sh('root', "pgrep -u upa -f 'server/main.ts' | head -1").stdout.trim();
    assert.ok(pid, 'no server pid');
    for (const f of ['environ', 'mem', 'cmdline']) {
      if (f === 'cmdline') continue; // world-readable on Linux, and it holds no secret
      const r = sh('agent', `cat /proc/${pid}/${f} >/dev/null`);
      assert.notEqual(r.status, 0, `/proc/<server>/${f} readable`);
    }
  });

  test('agent has no capabilities and may sudo only upa-install apt/list', () => {
    assert.match(sh('agent', 'grep CapEff /proc/self/status').stdout, /CapEff:\s+0+$/m);
    const pid = sh('root', 'pgrep -u agent tmux | head -1').stdout.trim();
    assert.match(sh('root', `grep CapEff /proc/${pid}/status`).stdout, /CapEff:\s+0+$/m);
    const l = sh('agent', 'sudo -n -l').stdout;
    assert.match(l, /upa-install apt \*/);
    assert.doesNotMatch(l, /\(ALL\)|\(root\) NOPASSWD: ALL|upa-install script|\/usr\/bin\/env/);
    for (const cmd of ['sudo -n upa-install script x < /dev/null', 'sudo -n cat /run/upa/secrets.json', 'sudo -n -u upa true', 'sudo -n bash -c id']) {
      assert.notEqual(sh('agent', cmd).status, 0, `${cmd} worked`);
    }
  });

  test('the server keeps CAP_DAC_READ_SEARCH only', () => {
    const pid = sh('root', "pgrep -u upa -f 'server/main.ts' | head -1").stdout.trim();
    const st = sh('root', `grep -E 'Cap(Eff|Amb)' /proc/${pid}/status`).stdout;
    assert.match(st, /CapEff:\s+0+4$/m, st);
    assert.match(st, /CapAmb:\s+0+4$/m, st);
  });
});
