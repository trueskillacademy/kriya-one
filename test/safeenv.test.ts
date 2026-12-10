import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';

// The platform secrets stay in the agent server: a Claude session started through tmux.newSession (and so the tool
// MCP servers it starts) sees none of them, even when the server's own environment has them, the tmux server was
// started earlier from a full environment, or they sit in the secrets file. User secrets (GH_TOKEN) still reach it.

const HOME = tmpDir('kriya-safeenv-');
const SOCKET = `kriya-safeenv-${process.pid}`;
const rnd = () => `t-${crypto.randomBytes(9).toString('hex')}`;
const SECRETS: Record<string, string> = {
  UPA_PASSWORD: rnd(),
  UPA_SSO_KEY: rnd(),
  UPA_LAUNCHPAD_TOKEN: rnd(),
  UPA_INBOUND_TOKEN: rnd(),
  CLAUDE_CODE_OAUTH_TOKEN: rnd(),
  ANTHROPIC_API_KEY: rnd(),
};
const FILE_ONLY = { UPA_SSO_KEY: rnd(), GH_TOKEN: rnd(), IG_ACCESS_TOKEN: rnd() };
const SECRETS_FILE = path.join(HOME, 'secrets.json');
fs.writeFileSync(SECRETS_FILE, JSON.stringify(FILE_ONLY), { mode: 0o600 });
// The server process has every platform secret in its environment (tests and dev servers do).
Object.assign(process.env, SECRETS, { UPA_HOME: HOME, UPA_TMUX_SOCKET: SOCKET, UPA_SECRETS_FILE: SECRETS_FILE, UPA_TOOLS: 'none', KRIYA_TEST_UNLISTED: 'x' });

const { newSession, killSession } = await import('../server/tmux.ts');
const { userSecrets, NEVER_PASSED } = await import('../server/safeenv.ts');
const { readSecretsFile } = await import('../server/config.ts');
const { readSecrets } = await import('../server/tools.ts');

const tmux = (...args: string[]) => execFileSync('tmux', ['-L', SOCKET, ...args], { encoding: 'utf8', env: process.env });
after(() => {
  try {
    tmux('kill-server');
  } catch {}
  fs.rmSync(path.join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid!()}`, SOCKET), { force: true });
});

async function sessionEnv(name: string, env: Record<string, string>) {
  const out = path.join(HOME, `${name}.env`);
  const envFile = path.join(HOME, `${name}.session-env`);
  await newSession(name, HOME, env, `env > ${out}.tmp && mv ${out}.tmp ${out}; sleep 60`, envFile);
  const until = Date.now() + 10_000;
  while (!fs.existsSync(out) && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
  await killSession(name);
  assert.ok(!fs.existsSync(envFile), 'the env file is removed once read');
  const text = fs.readFileSync(out, 'utf8');
  return { text, vars: Object.fromEntries(text.split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])) };
}

function assertClean(text: string) {
  for (const [k, v] of [...Object.entries(SECRETS), ...Object.entries({ UPA_SSO_KEY: FILE_ONLY.UPA_SSO_KEY })]) {
    assert.ok(!text.includes(v), `${k}'s value reached the session`);
    assert.ok(!new RegExp(`^${k}=`, 'm').test(text), `${k} is set in the session`);
  }
}

test('a session started by a fresh tmux server has no platform secret or Claude credential', async () => {
  const { text, vars } = await sessionEnv('fresh', { UPA_TOKEN: 'session-token', UPA_STATE: '/tmp/x', ...userSecrets(readSecretsFile()) });
  assertClean(text);
  assert.equal(vars.UPA_TOKEN, 'session-token');
  assert.equal(vars.UPA_HOME, HOME);
  assert.equal(vars.GH_TOKEN, FILE_ONLY.GH_TOKEN, 'user secrets still reach the session');
  assert.ok(vars.PATH, 'PATH is kept');
  assert.equal(vars.KRIYA_TEST_UNLISTED, undefined, 'variables off the allow-list are dropped');
});

test('a tmux server started earlier from the full environment is scrubbed before a new session', async () => {
  try {
    tmux('kill-server');
  } catch {}
  // Started with process.env, secrets and all (retried: a server that is just shutting down refuses for a moment).
  for (let i = 0; ; i++) {
    try {
      tmux('new-session', '-d', '-s', 'pre-existing', 'sleep 60');
      break;
    } catch (e) {
      if (i >= 20) throw e;
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  assert.match(tmux('show-environment', '-g'), /^UPA_PASSWORD=/m);
  const { text } = await sessionEnv('after-pre', { UPA_TOKEN: 'session-token' });
  assertClean(text);
  assert.doesNotMatch(tmux('show-environment', '-g'), /^(UPA_PASSWORD|UPA_SSO_KEY|UPA_LAUNCHPAD_TOKEN|UPA_INBOUND_TOKEN|CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY)=/m);
});

test('tool secrets never include a platform secret or a Claude credential', () => {
  fs.writeFileSync(SECRETS_FILE, JSON.stringify({ ...FILE_ONLY, UPA_PASSWORD: rnd(), CLAUDE_CODE_OAUTH_TOKEN: rnd() }));
  const s = readSecrets();
  for (const k of NEVER_PASSED) assert.equal(s[k], undefined, k);
  assert.equal(s.IG_ACCESS_TOKEN, FILE_ONLY.IG_ACCESS_TOKEN);
  const u = userSecrets({ GH_TOKEN: 'a', UPA_INBOUND_TOKEN: 'b', UPA_OTHER: 'c', ANTHROPIC_API_KEY: 'd', lower: 'e' });
  assert.deepEqual(u, { GH_TOKEN: 'a' });
});

test("a tool's database password goes through the environment like every other secret, never a command line", async () => {
  const { asSessionUser } = await import('../server/safeenv.ts');
  const pw = `p'w ${rnd()} $HOME "x"`;
  const env = { PATH: process.env.PATH!, KEEP: 'plain', PGPASSWORD: pw, DATABASE_URL: `postgres://u:${encodeURIComponent(pw)}@db:5432/x` };
  const c = asSessionUser(process.execPath, ['-e', 'process.stdout.write(JSON.stringify([process.env.PGPASSWORD, process.env.DATABASE_URL, process.env.KEEP]))'], env, 'someone-else');
  assert.equal(c.file, '/usr/bin/sudo');
  assert.ok(c.args.includes('--preserve-env'));
  assert.ok(!c.args.join(' ').includes(pw) && !c.args.join(' ').includes(encodeURIComponent(pw)), 'not in the arguments');
  // Run what sudo would run (everything after --) with the environment sudo passes on.
  const sudoRuns = c.args.slice(c.args.indexOf('--') + 1);
  const out = execFileSync(sudoRuns[0]!, sudoRuns.slice(1), { env: c.env, encoding: 'utf8' });
  assert.deepEqual(JSON.parse(out), [pw, env.DATABASE_URL, 'plain']);
});
