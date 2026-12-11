// NAT-FV1 test helpers: a real Kriya Native server (server/main.ts, KRIYA_RUNTIME=native) on a fresh home, for the
// model-based tests (test/formal-mbt.test.ts), the pending-chaos explorer (test/formal-pending-chaos-browser.test.ts)
// and the updater fault-injection drill (test/updater-fault-injection.test.ts). Not a test file itself.
import { spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort, killTracked, spawnTracked, tmpDir } from './harness.ts';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export type NativeServer = {
  port: number;
  base: string;
  /** <inst>: the instance folder (update-pending.json lives here: nativeupdater.ts resolveInstanceDir). */
  instDir: string;
  agentDir: string;
  proc: ChildProcess;
  out: () => string;
  /** Resolves with the exit code (or the signal) once the process is gone. */
  exited: Promise<number | string | null>;
  stop: () => Promise<void>;
};

/** The env a native test server runs with: no agents, no CLIs, no voice set-up, its own HOME and tmux socket. */
export function nativeEnv(instDir: string, port: number, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const home = path.join(instDir, 'home');
  fs.mkdirSync(home, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    KRIYA_MODE: 'one',
    KRIYA_RUNTIME: 'native',
    KRIYA_VOICE_AUTO_SETUP: '0',
    KRIYA_NATIVE_GUARD: 'unguarded',
    UPA_HOME: path.join(instDir, 'agent'),
    UPA_PORT: String(port),
    UPA_CANVAS_PORT: String(port + 1),
    KRIYA_ONE_PORT: String(port),
    UPA_COOKIE_NAME: 'kriya_one_auth',
    UPA_NO_AGENTS: '1',
    UPA_TOOLS: 'none',
    UPA_TMUX_SOCKET: `upa-fv1-${port}`,
    KRIYA_ONE_HEALTH_MS: '0',
    KRIYA_ONE_CLI: '0',
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    UPA_AGY_HOME: path.join(instDir, 'agyhome'),
    CODEX_HOME: path.join(instDir, 'codexhome'),
    PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
    ...extra,
  };
  for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'KRIYA_ONE_MODEL_URL', 'KRIYA_ONE_MODEL', 'KRIYA_ONE_CONTAINER', 'KRIYA_ONE_BIND', 'KRIYA_AGENT_ROOT', 'KRIYA_UPDATE_FAULT']) {
    if (!(k in extra)) delete env[k];
  }
  return env;
}

/**
 * Start server/main.ts. `waitFor: 'listen'` resolves once it prints its address; 'exit' resolves at once (the caller
 * awaits `exited`: a duplicate exits 78, a rollback 75).
 */
export async function startNative(opts: { instDir?: string; port?: number; env?: NodeJS.ProcessEnv; waitFor?: 'listen' | 'exit'; timeoutMs?: number } = {}): Promise<NativeServer> {
  const port = opts.port ?? (await freePort(2));
  const instDir = opts.instDir ?? tmpDir('kriya-fv1-');
  const agentDir = path.join(instDir, 'agent');
  fs.mkdirSync(agentDir, { recursive: true });
  const proc = spawnTracked(process.execPath, [path.join(REPO, 'server', 'main.ts')], { env: nativeEnv(instDir, port, opts.env), stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  proc.stdout!.on('data', (d) => (out += d));
  proc.stderr!.on('data', (d) => (out += d));
  const exited = new Promise<number | string | null>((r) => proc.once('exit', (code, sig) => r(code ?? sig)));
  const srv: NativeServer = {
    port,
    base: `http://127.0.0.1:${port}`,
    instDir,
    agentDir,
    proc,
    out: () => out,
    exited,
    stop: async () => {
      await killTracked(proc);
      spawnSync('tmux', ['-L', `upa-fv1-${port}`, 'kill-server'], { stdio: 'ignore' });
    },
  };
  if ((opts.waitFor ?? 'listen') === 'listen') {
    const deadline = Date.now() + (opts.timeoutMs ?? 30_000);
    while (!out.includes('upa: http')) {
      if (proc.exitCode !== null || proc.signalCode !== null) throw new Error(`native server exited ${proc.exitCode ?? proc.signalCode}:\n${out}`);
      if (Date.now() > deadline) throw new Error(`native server did not listen in time:\n${out}`);
      await new Promise((r) => setTimeout(r, 25));
    }
  }
  return srv;
}

/** Wait until `fn` is true (polling), or throw with `what`. */
export async function until(fn: () => boolean | Promise<boolean>, what: string, timeoutMs = 15_000, everyMs = 50): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await fn()) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, everyMs));
  }
}

/** A tiny app tree the updater can swap (package.json with a version, and server/main.ts). */
export function makeAppTree(dir: string, version: string): void {
  fs.mkdirSync(path.join(dir, 'server'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'kriya-one', version }));
  fs.writeFileSync(path.join(dir, 'server', 'main.ts'), `export const ver = ${JSON.stringify(version)};\n`);
}

/** The version of the app tree in `dir`, or 'none'. */
export function appVersion(dir: string): string {
  try {
    if (!fs.existsSync(path.join(dir, 'server', 'main.ts'))) return 'none';
    return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version;
  } catch {
    return 'none';
  }
}
