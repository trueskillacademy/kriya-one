import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';

import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { killTracked, spawnTracked } from './harness.ts';

// No secret on a command line: every process's command line is in `ps` (/proc/<pid>/cmdline) for every process in
// the container, so user secrets (GH_TOKEN), tool secrets and session tokens must reach the sessions, workers, tool
// MCP servers and app backends through their environment only. The server starts them as another user
// (UPA_SESSION_USER) through a stand-in sudo that behaves like sudo here (env_reset unless --preserve-env, PATH from
// secure_path), and a stand-in tmux; both log their command lines. A sampler scans /proc/*/cmdline the whole time.

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-cmdline-'));
const BIN = path.join(tmp, 'bin');
const HOME = path.join(tmp, 'home');
const ARGV_LOG = path.join(tmp, 'argv.log');
const HITS = path.join(tmp, 'hits.log');
const secret = (what: string) => `${what}-${crypto.randomBytes(12).toString('hex')}`;
const GH_TOKEN = secret('gh');
const TOOL_KEY = secret('toolkey');
const PLATFORM = secret('platform');
const DB_PASSWORD = secret('dbpw');
const realTmux = ['/usr/bin/tmux', '/usr/local/bin/tmux', '/bin/tmux'].find((p) => fs.existsSync(p))!;

fs.mkdirSync(BIN, { recursive: true });
fs.writeFileSync(
  path.join(BIN, 'sudo'),
  `#!/bin/bash
# Like sudo -n [--preserve-env] -u <user> -- cmd…: without --preserve-env only PATH survives (env_reset); PATH comes
# from secure_path; SUDO_* are added.
printf '%s\\n' "sudo $*" >> ${JSON.stringify(ARGV_LOG)}
keep=0
while [ $# -gt 0 ]; do
  case $1 in -n) shift ;; -u) shift 2 ;; --preserve-env|-E) keep=1; shift ;; --) shift; break ;; *) echo "sudo: $1?" >&2; exit 1 ;; esac
done
export SUDO_COMMAND="$*" SUDO_USER="$(id -un)" SUDO_UID="$(id -u)" SUDO_GID="$(id -g)"
if [ $keep = 1 ]; then PATH=/usr/sbin:/usr/bin:/sbin:/bin exec "$@"; fi
exec env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin "$@"
`,
  { mode: 0o755 },
);
fs.writeFileSync(path.join(BIN, 'tmux'), `#!/bin/bash\nprintf '%s\\n' "tmux $*" >> ${JSON.stringify(ARGV_LOG)}\nexec ${realTmux} "$@"\n`, { mode: 0o755 });
// The session's claude: records what it got, draws an idle input box.
fs.writeFileSync(
  path.join(BIN, 'fake-claude.mjs'),
  `#!/usr/bin/env node
import fs from 'node:fs';
process.title = 'claude';
fs.writeFileSync(process.env.UPA_STATE + '/claude-env.json', JSON.stringify(process.env));
const rule = '─'.repeat(60);
process.stdout.write(' Claude Code (fake)\\n\\n' + rule + '\\n❯ \\n' + rule + '\\n');
setInterval(() => {}, 1000);
`,
  { mode: 0o755 },
);
// The sampler: its secrets come in its environment, so its own command line is clean.
const SAMPLER = path.join(tmp, 'sampler.mjs');
fs.writeFileSync(
  SAMPLER,
  `import fs from 'node:fs';
const secrets = JSON.parse(process.env.SECRETS);
const out = process.env.HITS;
let scans = 0;
const scan = () => {
  for (const pid of fs.readdirSync('/proc')) {
    if (!/^\\d+$/.test(pid)) continue;
    let cmd = '';
    try { cmd = fs.readFileSync('/proc/' + pid + '/cmdline', 'latin1'); } catch { continue; }
    for (const [name, v] of Object.entries(secrets)) if (cmd.includes(v)) fs.appendFileSync(out, pid + ' ' + name + ' ' + cmd.split(v).join('<' + name + '>').replace(/\\0/g, ' ') + '\\n');
  }
  scans++;
};
process.on('SIGTERM', () => { fs.appendFileSync(out, 'scans ' + scans + '\\n'); process.exit(0); });
const loop = () => { scan(); setImmediate(loop); };
loop();
`,
);

// A user tool with an MCP server and an app backend, needing the tool's secret.
function writeTool(slug: string, manifest: Record<string, unknown>) {
  const dir = path.join(HOME, 'tools', slug);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ slug, name: slug, description: 'x', mcp: { command: 'node', args: ['mcp.mjs'] }, app: { start: 'start.sh' }, ...manifest }));
  fs.writeFileSync(
    path.join(dir, 'mcp.mjs'),
    `import fs from 'node:fs';
fs.writeFileSync(${JSON.stringify(path.join(tmp, `${slug}-mcp-env.json`))}, JSON.stringify(process.env));
process.stdin.on('data', (d) => { for (const l of String(d).split('\\n').filter(Boolean)) { const m = JSON.parse(l); setTimeout(() => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'x', version: '1' } } }) + '\\n'), 300); } });
`,
  );
  fs.writeFileSync(
    path.join(dir, 'start.sh'),
    `#!/bin/bash\nexec node -e 'require("fs").writeFileSync(${JSON.stringify(path.join(tmp, `${slug}-app-env.json`))}, JSON.stringify(process.env)); require("http").createServer((q, s) => s.end("ok")).listen(process.env.PORT, "127.0.0.1")'\n`,
    { mode: 0o755 },
  );
}
writeTool('sec-tool', { secrets: ['MY_TOOL_KEY'] });

const SECRETS_FILE = path.join(tmp, 'secrets.json');
fs.writeFileSync(SECRETS_FILE, JSON.stringify({ GH_TOKEN, MY_TOOL_KEY: TOOL_KEY, UPA_PASSWORD: PLATFORM }));
process.env.PATH = `${BIN}:${process.env.PATH}`;
process.env.UPA_HOME = HOME;
process.env.UPA_SECRETS_FILE = SECRETS_FILE;
process.env.UPA_CLAUDE_BIN = path.join(BIN, 'fake-claude.mjs');
process.env.UPA_TMUX_SOCKET = `upa-test-cmdline-${process.pid}`;
process.env.UPA_TOOLS = 'none';
// Not this user: everything the server starts goes through sudo (the stand-in).
process.env.UPA_SESSION_USER = 'kriya-test-session-user';
// SEC-PATH: sudo is never looked up on a PATH; the server's starter names the stand-in.
process.env.UPA_SUDO_BIN = path.join(BIN, 'sudo');

const { Session } = await import('../server/session.ts');
const { tmux } = await import('../server/tmux.ts');
const tools = await import('../server/tools.ts');
const { startCheck } = await import('../server/toolguard.ts');

let sampler: ChildProcess;
const master = new Session('master');
const worker = new Session('w-cmdline');
const sessions = [master, worker];
const SECRETS = { GH_TOKEN, TOOL_KEY, PLATFORM, DB_PASSWORD, MASTER_TOKEN: master.token, WORKER_TOKEN: worker.token };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  // Tracked: killed with this file even when a test fails or hangs (it once outlived a hung run). TMPDIR tags it for
  // the runner's sweep too.
  sampler = spawnTracked(process.execPath, [SAMPLER], { env: { PATH: process.env.PATH, TMPDIR: os.tmpdir(), HITS, SECRETS: JSON.stringify(SECRETS) }, stdio: 'ignore' });
  await sleep(300);
});

after(async () => {
  for (const s of sessions) await s.kill().catch(() => {});
  await tmux(['kill-server']);
  await killTracked(sampler);

  fs.rmSync(tmp, { recursive: true, force: true });
});

async function started(s: InstanceType<typeof Session>, mcpServers: Record<string, Record<string, unknown>>) {
  await s.ensure({ label: s.name, cwd: path.join(HOME, 'work', s.name), model: 'opus', effort: 'low', mcpServers, allowTools: [], addDirs: [] });
  const envFile = path.join(s.dir, 'claude-env.json');
  for (let i = 0; i < 100 && !fs.existsSync(envFile); i++) await sleep(100);
  return JSON.parse(fs.readFileSync(envFile, 'utf8'));
}

test('sessions (the master, a worker) get the user secrets and their token in the environment, not on a command line', async () => {
  const env = await started(master, tools.mcpServersFor(master.token, 'all'));
  assert.equal(env.GH_TOKEN, GH_TOKEN);
  assert.equal(env.UPA_TOKEN, master.token);
  assert.equal(env.UPA_PASSWORD, undefined, 'never a platform secret');
  assert.equal(env.SUDO_COMMAND, undefined, "nothing of sudo's");
  assert.ok(!fs.existsSync(path.join(master.dir, 'env')), 'the env file is removed once read');
  const wenv = await started(worker, tools.mcpServersFor(worker.token, ['sec-tool']));
  assert.equal(wenv.GH_TOKEN, GH_TOKEN);
  assert.equal(wenv.UPA_TOKEN, worker.token);
});

test("a tool's MCP server and app backend get its secret in the environment, not on a command line", async () => {
  tools.loadTools();
  const tool = tools.getTool('sec-tool')!;
  assert.ok(tool, 'the tool loads');
  assert.equal(await startCheck(tool), null);
  for (const f of ['sec-tool-mcp-env.json', 'sec-tool-app-env.json']) {
    const env = JSON.parse(fs.readFileSync(path.join(tmp, f), 'utf8'));
    assert.equal(env.MY_TOOL_KEY, TOOL_KEY, f);
    assert.equal(env.UPA_PASSWORD, undefined, f);
    assert.ok(env.PATH.startsWith(BIN), `${f}: PATH as the server set it, not sudo's secure_path`);
  }
});

test('no secret value was on any command line: the logged sudo/tmux command lines and /proc/*/cmdline throughout', async () => {
  await sleep(300);
  // SIGTERM makes it write its scan count; killTracked also copes with a sampler that already exited.
  await killTracked(sampler);
  const log = fs.readFileSync(ARGV_LOG, 'utf8');
  assert.match(log, /^sudo -n --preserve-env -u kriya-test-session-user -- \/usr\/bin\/env .*tmux .*new-session/m, 'sessions went through sudo');
  assert.match(log, /^sudo .* node .*mcp\.mjs$/m, "the tool's MCP server went through sudo");
  assert.match(log, /^sudo .* bash .*sec-tool\/start\.sh$/m, 'the app backend went through sudo');
  for (const [name, v] of Object.entries(SECRETS)) assert.ok(!log.includes(v), `${name} on a command line:\n${log.split(v).join(`<${name}>`)}`);
  const hits = fs.readFileSync(HITS, 'utf8');
  const scans = Number(hits.match(/^scans (\d+)$/m)?.[1] ?? 0);
  assert.ok(scans > 50, `the sampler ran (${scans} scans)`);
  assert.equal(hits.replace(/^scans \d+\n/m, ''), '', 'a secret in /proc/*/cmdline');
});
