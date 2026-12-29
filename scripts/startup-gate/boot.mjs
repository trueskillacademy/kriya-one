// Starts a throwaway Kriya One of a checkout (temp HOME and data, own port) with a recorder in place of `claude`, and
// returns the exact command line, environment and folder Kriya starts its master session with. No model is called.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { seed } from './fixture.mjs';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const free = (p) =>
  new Promise((r) => {
    const s = net.createServer();
    s.once('error', () => r(false));
    s.listen(p, '127.0.0.1', () => s.close(() => r(true)));
  });

const recorder = (rec) => `import fs from 'node:fs';
const a = process.argv.slice(2);
if (a.includes('--version')) { console.log('2.1.358 (Claude Code)'); process.exit(0); }
const rec = ${JSON.stringify(rec)};
if (!a.includes('-p') && process.env.UPA_SESSION === 'master' && !fs.existsSync(rec)) {
  fs.writeFileSync(rec + '.tmp', JSON.stringify({ args: a, env: process.env, cwd: process.cwd() }), { mode: 0o600 });
  fs.renameSync(rec + '.tmp', rec);
}
process.exit(1); // never a session: a worker the test asks for ends here too
`;

export async function boot(repo, root, { model, firstPort = 19800, fixture = true } = {}) {
  fs.rmSync(root, { recursive: true, force: true });
  for (const d of ['home/.claude', 'agent/.one', 'bin', 'shared', 'tmux', 'hosthome', 'la', 'tmp']) fs.mkdirSync(path.join(root, d), { recursive: true, mode: 0o700 });
  let port = firstPort;
  while (!((await free(port)) && (await free(port + 1)))) port += 2;
  const rec = path.join(root, 'recorded.json');
  const log = path.join(root, 'server.log');
  const bin = path.join(root, 'bin', 'claude');
  fs.writeFileSync(path.join(root, 'bin', 'recorder.mjs'), recorder(rec));
  fs.writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${root}/bin/recorder.mjs" "$@"\n`, { mode: 0o755 });
  // Kriya only looks whether a sign-in file is there. This one is a dummy in the throwaway's own HOME.
  fs.writeFileSync(path.join(root, 'home/.claude/.credentials.json'), '{"claudeAiOauth":{"accessToken":"dummy-for-a-throwaway"}}\n', { mode: 0o600 });
  // The throwaway's own first-run state, with a random password nobody knows.
  const salt = crypto.randomBytes(16).toString('base64url');
  const N = 16384;
  const hash = crypto.scryptSync(crypto.randomBytes(24).toString('hex'), salt, 32, { N, r: 8, p: 1 }).toString('base64url');
  fs.writeFileSync(path.join(root, 'agent/.one/one.json'), JSON.stringify({ setupDone: true, name: 't2-0512-gate', password: { scrypt: { salt, N, hash } }, engine: { id: 'claude', model, effort: 'medium' } }), { mode: 0o600 });
  if (fixture) seed(path.join(root, 'agent'));
  // The list the user's stock skill reads.
  if (fixture) fs.writeFileSync(path.join(root, 'shared/stock.csv'), 'paper,in_stock,minimum\nOyster White 300 g,120,200\nRecycled Grey 120 g,800,300\nKraft 250 g,90,150\nBright White 90 g,2500,1000\nCream Laid 100 g,400,400\n');
  // Nothing inherited: no KRIYA_*, UPA_* or CLAUDE* variable of the session that runs this.
  const env = {
    PATH: `${path.dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`, LANG: 'C.UTF-8', TZ: 'UTC',
    HOME: path.join(root, 'home'), TMPDIR: path.join(root, 'tmp'), TMUX_TMPDIR: path.join(root, 'tmux'),
    CLAUDE_CONFIG_DIR: path.join(root, 'home/.claude'),
    KRIYA_HOST_HOME: path.join(root, 'hosthome'), KRIYA_LAUNCH_AGENTS_DIR: path.join(root, 'la'), KRIYA_DIR: path.join(root, 'home/Kriya'),
    KRIYA_MODE: 'one', KRIYA_RUNTIME: 'native', KRIYA_SESSION_HOST: 'direct', KRIYA_NATIVE_GUARD: 'unguarded', KRIYA_VOICE_AUTO_SETUP: '0',
    KRIYA_ONE_PORT: String(port), KRIYA_ONE_BIND: '127.0.0.1', KRIYA_ONE_HEALTH_MS: '0', KRIYA_ONE_CLI: '0',
    UPA_HOME: path.join(root, 'agent'), UPA_SHARED_DIR: path.join(root, 'shared'), UPA_AGENT_NAME: 't2-0512-gate', UPA_TOOLS: 'all',
    UPA_PORT: String(port), UPA_CANVAS_PORT: String(port + 1), UPA_CLAUDE_BIN: bin, UPA_ENGINE_INSTALL: '0', UPA_TMUX_SOCKET: `t2-0512-gate-${port}`,
  };
  const out = fs.openSync(log, 'w');
  const p = spawn(process.execPath, [path.join(repo, 'server/main.ts')], { env, cwd: repo, stdio: ['ignore', out, out], detached: true });
  const stop = async () => {
    for (const sig of ['SIGTERM', 'SIGKILL']) {
      try {
        process.kill(-p.pid, sig);
      } catch {
        return;
      }
      await wait(1500);
    }
  };
  const tail = () => fs.readFileSync(log, 'utf8').slice(-2000);
  for (let i = 0; i < 150 && !fs.existsSync(rec); i++) {
    if (p.exitCode !== null) throw new Error(`the throwaway ended (${p.exitCode}):\n${tail()}`);
    await wait(300);
  }
  if (!fs.existsSync(rec)) {
    await stop();
    throw new Error(`the throwaway never started its master session:\n${tail()}`);
  }
  return { ...JSON.parse(fs.readFileSync(rec, 'utf8')), root, port, stop };
}
