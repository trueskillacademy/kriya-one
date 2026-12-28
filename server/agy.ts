import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { STEPS_FILE, turnRecorder } from './enginesteps.ts';
import { AGY_AUTH_ENV, agyHomeEnv, agyContextPct, agyContextTokens, agyContextWindow, agyEffortArg, AgyParser, agyRunEffort, EXIT_NO_AGY, isAgyTokenFile, mcpConfig, promptLine, ruleFiles, sessionHome, turnOutcome, turnScript } from './agyproto.ts';
import { copyFileIn, linksForbidden, removeLinks, syncFileBack } from './nolinks.ts';
import { consoleMetaLine, consoleScreen } from './engineconsole.ts';
import type { SessionView } from './bus.ts';
import { followTurn } from './codexproto.ts';
import { apiUrl, config, paths, readSecretsFile } from './config.ts';
import { AGENT, agyProven, agyVersionOf, lockMode, lockSettings, prepareLocked, seenOk, type AgyLock } from './agylock.ts';
import { lockAgyHome } from './engineconf.ts';
import { resolveBin } from './engineinstall.ts';
import { userSecrets } from './safeenv.ts';
import type { SessionSpec, StatusFile, TurnResult } from './session.ts';
import { engineGuard, engineToolServers } from './engineguard.ts';
import { getSessionHost } from './sessionhost.ts';
import { portEnv } from './sessionports.ts';
import { atomicWrite, store, type SessionRecord } from './store.ts';
import { hasSession, killSession, newSession } from './tmux.ts';
import { slim } from './toolset.ts';
import type { TranscriptEvent } from './transcript.ts';

// A session on Google's Antigravity CLI (harness.ts, docs/HARNESSES.md), a worker's or the whole agent's. No TUI: each
// turn is one `agy --input-format stream-json --output-format stream-json --print=` in tmux, as the session user,
// reading the prompt (prompt.jsonl) and writing its NDJSON events to turn.jsonl, which this follows; turn.exit marks
// the end; the next turn passes `--conversation <id>`. agy runs with HOME = <state folder>/agy, whose
// .gemini/config/mcp_config.json (the upa server with this session's token, the worker's tools) and .gemini/GEMINI.md
// (the worker rules) are this session's; the rest of that HOME links to the real one (agyproto.ts turnScript).

/** The upa MCP server as a stdio command for agy (JAIL2): this server's Node and the bridge in this checkout/image. */
export const upaBridge = (url: string) => ({ command: process.execPath, args: [paths.mcpStdio, url] });

/**
 * A session's (or the probe's) agy HOME, made before each start. macOS and Linux: the real home's entries as symlinks
 * (all but .gemini), and the real ~/.gemini's in its .gemini (all but its config and rule files): the sign-in,
 * conversations and settings agy reads (the tmux path: turnScript).
 *
 * NAT-WIN4 · Windows: no link at all (nolinks.ts: agy under kriya-win-guard may not cross a junction the server made,
 * "untrusted mount point"). The HOME gets copies of what agy needs from the real profile: the top-level files of
 * ~/.gemini/antigravity-cli (its file sign-in, `*oauth-token`, which AGY_CLI_FORCE_FILE_TOKEN_STORAGE makes the only
 * store; installation_id; its own small settings; not a run's csrf token), ~/.gemini/settings.json and ~/.gitconfig.
 * agy's folders there (conversations, builtin docs, mcp) are the session's own. A token agy refreshes goes back after
 * the turn (syncAgyHomeBack, also run first here); a sign-out (the real token file gone) removes the copies. Links
 * an earlier build left are removed, never followed. The probe is made by this same function (NAT-AGY6 parity).
 */
export function prepareAgyHome(realHome: string, home: string, platform: NodeJS.Platform = process.platform, fsApi: typeof fs = fs) {
  if (linksForbidden(platform)) return copyAgyHome(realHome, home, fsApi);
  const linkEntries = (from: string, to: string, skip: Set<string>) => {
    if (!fsApi.existsSync(from)) return;
    fsApi.mkdirSync(to, { recursive: true });
    for (const ent of fsApi.readdirSync(from, { withFileTypes: true })) {
      if (skip.has(ent.name)) continue;
      const dst = path.join(to, ent.name);
      if (fsApi.existsSync(dst)) continue;
      const src = path.join(from, ent.name);
      try {
        fsApi.symlinkSync(src, dst);
      } catch {
        /* best effort */
      }
    }
  };
  fsApi.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true });
  fsApi.mkdirSync(path.join(realHome, '.gemini', 'antigravity-cli'), { recursive: true });
  linkEntries(realHome, home, new Set(['.gemini']));
  linkEntries(path.join(realHome, '.gemini'), path.join(home, '.gemini'), new Set(['config', 'GEMINI.md', 'AGENTS.md']));
}

/** NAT-WIN4: which top-level files of the real ~/.gemini/antigravity-cli a Windows session HOME gets a copy of. */
export const agyCopiedFile = (name: string) => !/csrf|\.(lock|pid|tmp)$|\.kriya-tmp-/i.test(name);
const AGY_COPY_MAX = 1 << 20;

const agyAuthDir = (home: string) => path.join(home, '.gemini', 'antigravity-cli');

function copyAgyHome(realHome: string, home: string, fsApi: typeof fs) {
  const removed = removeLinks(home, 3, fsApi);
  if (removed.length) console.log(`agy: ${removed.length} link(s) from an earlier build removed from ${home} (NAT-WIN4: the guarded agy can't cross them)`);
  const realAuth = agyAuthDir(realHome);
  const auth = agyAuthDir(home);
  for (const d of [path.join(home, '.gemini', 'config'), auth, realAuth]) fsApi.mkdirSync(d, { recursive: true });
  syncAgyHomeBack(realHome, home, 'win32', fsApi);
  const files = (dir: string) => {
    try {
      return fsApi.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);
    } catch {
      return [];
    }
  };
  for (const n of files(realAuth)) {
    if (!agyCopiedFile(n)) continue;
    const src = path.join(realAuth, n);
    try {
      if (fsApi.statSync(src).size <= AGY_COPY_MAX) copyFileIn(src, path.join(auth, n), fsApi);
    } catch {}
  }
  // Signed out (or the file moved): no copy keeps the session signed in.
  for (const n of files(auth)) if (isAgyTokenFile(n) && !fsApi.existsSync(path.join(realAuth, n))) fsApi.rmSync(path.join(auth, n), { force: true });
  copyFileIn(path.join(realHome, '.gemini', 'settings.json'), path.join(home, '.gemini', 'settings.json'), fsApi);
  copyFileIn(path.join(realHome, '.gitconfig'), path.join(home, '.gitconfig'), fsApi);
}

/**
 * NAT-WIN4 · After a Windows agy run: a sign-in agy refreshed in the session's copy goes back to the real file (only
 * while it is there: a sign-out is never undone), and an installation_id first made in a session becomes the one every
 * session shares. True when anything went back. Nothing to do on macOS and Linux (the files are the real ones).
 */
export function syncAgyHomeBack(realHome: string, home: string, platform: NodeJS.Platform = process.platform, fsApi: typeof fs = fs): boolean {
  if (!linksForbidden(platform)) return false;
  const realAuth = agyAuthDir(realHome);
  const auth = agyAuthDir(home);
  let back = false;
  let names: string[] = [];
  try {
    names = fsApi.readdirSync(auth);
  } catch {
    return false;
  }
  for (const n of names) {
    try {
      if (isAgyTokenFile(n)) back = syncFileBack(path.join(auth, n), path.join(realAuth, n), fsApi) || back;
      else if (n === 'installation_id' && !fsApi.existsSync(path.join(realAuth, n))) back = copyFileIn(path.join(auth, n), path.join(realAuth, n), fsApi) || back;
    } catch (e) {
      console.error(`agy: could not keep ${n} from ${home}: ${(e as Error).message}`);
    }
  }
  return back;
}

/** agy's own env in a session or a probe: Kriya's auth env, the session HOME (USERPROFILE on Windows). */
export const agyRunEnv = (home: string): Record<string, string> => ({ ...AGY_AUTH_ENV, ...agyHomeEnv(home) });

/** What a probe runs (or, refused, why it can't run as a session would). */
/** NAT-PRB2: `cwd` is where the probe starts: the cwd its guard plan grants (macOS Seatbelt keeps the spawn's cwd). */
/** NAT-WIN4: `after` runs once the probe has exited (Windows: a sign-in agy refreshed goes back to the real file). */
export type ProbeLaunch = { file: string; args: string[]; env: Record<string, string>; guarded: boolean; refused?: string; cwd?: string; after?: () => void };

/**
 * NAT-AGY2 · How Kriya asks agy about its sign-in (`agy models`, `agy -p /usage`): exactly as a session runs it, so the
 * answer is what the master and the workers will see. The same HOME layout (a probe HOME in the state folder whose
 * entries link the real one), the same env (AGY_AUTH_ENV: agy's file store) and the same native guard (the engine
 * plan of an agy session: on macOS a Seatbelt profile with no Keychain).
 * NAT-AGY6 (C7): a guard that can't start (S4) is no answer about the sign-in, and agy run unguarded could read a
 * sign-in no session can: the probe is then refused (`refused`: why), never run outside the guard, and Settings says it
 * can't check rather than "signed in".
 */
export function agyProbe(bin: string, args: string[], realHome = config.agyHome, guardOf: typeof engineGuard = engineGuard): ProbeLaunch {
  const dir = paths.session('.agy-probe');
  // As a session: state + HOME under state/sessions/, the cwd a work folder outside state/ (the guard refuses a cwd there).
  const cwd = paths.probeCwd('agy');
  fs.mkdirSync(cwd, { recursive: true });
  const home = sessionHome(dir);
  fs.mkdirSync(dir, { recursive: true });
  prepareAgyHome(realHome, home);
  const env: Record<string, string> = agyRunEnv(home);
  const after = () => void syncAgyHomeBack(realHome, home);
  try {
    const guard = guardOf({ engine: 'agy', name: 'agy-probe', cwd, addDirs: [], stateDir: dir, engineDirs: [home], bin });
    const argv = guard.wrapArgv([bin, ...args]);
    return { file: argv[0]!, args: argv.slice(1), env: { ...guard.env, ...env }, guarded: guard.engineWrapped, cwd, after };
  } catch (e) {
    const why = (e as Error).message.split('\n')[0]!;
    console.log(`agy probe: the native guard is not usable (${why}): not asking agy outside it`);
    return { file: bin, args, env, guarded: false, refused: why };
  }
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

export class AgySession {
  readonly harness = 'agy' as const;
  readonly name: string;
  readonly tmuxName: string;
  readonly dir: string;
  private busy = false;
  private cancelled = false;

  constructor(name: string) {
    this.name = name;
    this.tmuxName = `upa-${name}`;
    this.dir = paths.session(name);
    fs.mkdirSync(this.dir, { recursive: true });
  }

  get home() {
    return sessionHome(this.dir);
  }

  get record(): SessionRecord {
    let r = store.state.sessions[this.name];
    if (!r) r = store.update((s) => (s.sessions[this.name] = { sessionId: crypto.randomUUID(), token: crypto.randomBytes(24).toString('hex'), configHash: null, turn: null, threadId: null }));
    return r;
  }

  get token() {
    return this.record.token;
  }

  get isBusy() {
    return this.busy;
  }

  /** NAT-SW6: status.json is shared by every engine of the session folder: only this engine's own counts. */
  status(): StatusFile | null {
    const st = readJson<StatusFile & { harness?: string }>(path.join(this.dir, 'status.json'));
    return st?.harness === 'agy' ? st : null;
  }

  async view(): Promise<SessionView> {
    const st = this.status();
    const live = this.busy || (await hasSession(this.tmuxName));
    // NAT-AGY1: the context % of the last turn's last model call (writeStatus), as Claude Code's statusline gives it.
    const pct = st?.context_window?.used_percentage;
    return { name: this.name, status: live ? 'working' : 'idle', activity: null, waitingFor: null, model: st?.model?.display_name ?? null, contextPct: typeof pct === 'number' && Number.isFinite(pct) ? pct : null, costUsd: null, rateLimits: null };
  }

  /**
   * NAT-AGY4 · The Agent console (there is no TUI to capture): every turn Kriya kept, verbose (engineconsole.ts), the
   * running one as it streams; its last `lines` lines.
   */
  async screen(lines = 400) {
    const m = this.status()?.model?.id;
    return consoleScreen(this.dir, { harness: 'agy', model: m && m !== 'Antigravity default' ? m : null, live: this.busy, lines });
  }

  /**
   * Companion's own session, and a session without tools of its own (the Meeting Coach, an app's worker: noTools; the
   * servers in its spec are all it may call): agylock.ts. Every other session runs as before.
   */
  private lock(spec: SessionSpec): AgyLock | null {
    const servers = Object.keys(spec.mcpServers).filter((n) => /^[A-Za-z0-9_-]+$/.test(n) && n !== 'upa');
    return spec.companion ? { use: 'companion', servers: ['upa', ...servers] } : spec.noTools ? { use: 'none', servers } : null;
  }

  private writeConfig(spec: SessionSpec) {
    const g = path.join(this.home, '.gemini');
    // JAIL2: the session HOME, its .gemini and .gemini/config the server's and sticky (agy, as agent, adds its own
    // files and links there but can't replace mcp_config.json: `agy mcp add` would), made again after an upgrade.
    if (lockAgyHome(this.dir)) console.log(`agy ${this.name}: its session home from before 0.4.14 was moved aside (JAIL2)`);
    // No token in it (JAIL2): upa is the stdio bridge, which takes UPA_TOKEN from agy's environment. 0640 all the same
    // (a tool's http headers may carry a secret).
    atomicWrite(path.join(g, 'config', 'mcp_config.json'), mcpConfig({ upaUrl: `${apiUrl()}/mcp`, token: this.token, bridge: upaBridge(`${apiUrl()}/mcp`), tools: engineToolServers('agy', spec.mcpServers), ...(spec.noTools && !spec.companion ? { noUpa: true } : {}) }), 0o640);
    // The instructions: GEMINI.md, and rules/ files when they are longer than agy reads from one file.
    fs.rmSync(path.join(g, 'config', 'rules'), { recursive: true, force: true });
    for (const r of ruleFiles(spec.appendSystemPrompt ?? '')) atomicWrite(path.join(g, r.file), r.content);
  }

  async runTurn(spec: SessionSpec, prompt: string | null, opts: { onEvent?: (e: TranscriptEvent) => void; timeoutMs?: number } = {}): Promise<TurnResult> {
    if (this.busy) return { ok: false, sent: false, text: '', reason: 'error', error: 'session busy' };
    this.busy = true;
    this.cancelled = false;
    const rec = this.record;
    const file = (n: string) => path.join(this.dir, n);
    let sent = false;
    try {
      let sentAt: number;
      if (prompt === null && rec.turn) {
        sentAt = rec.turn.sentAt;
        sent = true;
      } else {
        if (prompt === null) return { ok: false, sent, text: '', reason: 'error', error: 'no turn to resume' };
        this.writeConfig(spec);
        if (await hasSession(this.tmuxName)) await killSession(this.tmuxName);
        for (const n of ['turn.exit', 'turn.jsonl', 'turn.err']) fs.rmSync(file(n), { force: true });
        atomicWrite(file('prompt.jsonl'), promptLine(prompt), 0o640);
        fs.mkdirSync(spec.cwd, { recursive: true });
        const agyBin = !config.agyBin.includes('/') && !config.agyBin.includes('\\') ? (resolveBin('agy') ?? config.agyBin) : config.agyBin;
        // A locked session only on an agy its protection was tried on: asked of the program that is about to run.
        const lock = this.lock(spec);
        if (lock) {
          const p = agyProven(agyVersionOf(agyBin));
          if (!p.ok) return { ok: false, sent, text: '', reason: 'error', error: p.why! };
          prepareLocked(lock, this.home, config.agyHome);
        }
        const lockedDirs = lock?.use === 'companion' ? spec.addDirs.filter((d) => fs.existsSync(d)) : [];
        const sessionEnv: Record<string, string> = {
          // NAT-AGY2: agy's sign-in in its file store (the guard has no Keychain), as the Settings probe reads it.
          ...AGY_AUTH_ENV,
          // The same environment as a Claude worker (safeenv.ts); HOME is the session's own only for agy itself.
          ...userSecrets(readSecretsFile()),
          UPA_STATE: this.dir,
          UPA_SESSION: this.name,
          ...portEnv(this.name), // JAIL4: its own localhost ports (sessionports.ts)
          UPA_LABEL: spec.label,
          UPA_API: apiUrl(),
          UPA_TOKEN: this.token,
          UPA_HOME: paths.home,
          // SEC1: the engine's commands go through its shell, the command jail.
        };
        // W2 (S3/S4): the engine and its commands in the native guard (fail closed when it is unusable).
        const guard = engineGuard({ engine: 'agy', name: this.name, cwd: spec.cwd, addDirs: spec.addDirs, stateDir: this.dir, engineDirs: [this.home], bin: agyBin, shellToken: slim(spec.toolset) });
        Object.assign(sessionEnv, guard.env);
        sentAt = Date.now();
        store.update(() => (rec.turn = { sentAt, transcriptOffset: 0 }));
        store.flush();
        sent = true;
        const host = getSessionHost();
        if (host.kind === 'direct') {
          if (!lock) prepareAgyHome(config.agyHome, this.home);
          const eff = agyEffortArg(spec.model || undefined, spec.effort);
          const args = [
            '--output-format', 'stream-json',
            '--input-format', 'stream-json',
            // The user's folders, for agy's own file tools.
            ...(lock ? ['--agent', AGENT[lock.use], '--settings', lockSettings(lock), ...lockedDirs.flatMap((d) => ['--add-dir', d])] : ['--dangerously-skip-permissions']),
            ...(spec.model ? ['--model', spec.model] : []),
            ...(eff ? ['--effort', eff] : []),
            ...(rec.threadId ? ['--conversation', rec.threadId] : []),
            '--print=',
          ];
          await host.startDirect(this.tmuxName, {
            wrap: guard.wrapArgv,
            file: agyBin,
            args,
            cwd: spec.cwd,
            env: { ...sessionEnv, ...agyRunEnv(this.home) },
            stdinFile: file('prompt.jsonl'),
            stdoutFile: file('turn.jsonl'),
            stderrFile: file('turn.err'),
            exitFile: file('turn.exit'),
            missingExitCode: EXIT_NO_AGY,
            missingMessage: `Antigravity CLI not found: ${agyBin}`,
            // NAT-WIN4: on Windows a sign-in agy refreshed in the session's copy goes back to the real file.
            onExit: () => void syncAgyHomeBack(config.agyHome, this.home),
          });
        } else {
          const cmd = turnScript({ bin: agyBin, dir: this.dir, cwd: spec.cwd, realHome: config.agyHome, conversationId: rec.threadId ?? null, model: spec.model || undefined, effort: spec.effort, install: !agyBin.includes('/'), ...(lock ? { agent: AGENT[lock.use], settings: lockSettings(lock), addDirs: lockedDirs } : {}) });
          await newSession(this.tmuxName, spec.cwd, sessionEnv, guard.wrapCmd(cmd), file('env'));
        }
      }

      // WT3: every turn's events kept, with when each was seen (How it was done, the Transcript).
      const record = turnRecorder(path.join(this.dir, STEPS_FILE), sentAt, prompt);
      // NAT-AGY4: the engine and model first in the turn, for the console (kept again on a resume: the recorder skips it).
      record.line(consoleMetaLine({ engine: 'agy', model: spec.model || '', effort: agyRunEffort(spec.model, spec.effort) }));
      const locked = this.lock(spec);
      const parser = new AgyParser(locked ? { mode: lockMode(locked), allowed: (tool) => seenOk(locked, tool) } : undefined);
      const f = await followTurn({
        dir: this.dir,
        record,
        alive: () => hasSession(this.tmuxName),
        cancelled: () => this.cancelled || !!parser.breach,
        deadline: sentAt + (opts.timeoutMs ?? 60 * 60_000),
        kill: () => killSession(this.tmuxName),
        onEvent: (e) => opts.onEvent?.(e as TranscriptEvent),
        parser,
      });
      const p = f.parser;
      if (p.breach) {
        // Something this session may not do was seen: the turn is over, and the next one starts a new conversation.
        await killSession(this.tmuxName);
        console.error(`agy ${this.name}: stopped: ${p.breach}`);
        store.update(() => (rec.threadId = null));
        return { ok: false, sent, text: '', reason: 'error', error: 'Stopped: Antigravity did something Kriya does not allow here.' };
      }
      if (p.threadId && p.threadId !== rec.threadId) store.update(() => (rec.threadId = p.threadId));
      this.writeStatus(spec, p);
      const o = turnOutcome(f);
      // A usage limit is a turn that ended (the worker waits for the reset); its text carries what limits.ts reads.
      const reason: TurnResult['reason'] = o.ok ? 'done' : o.kind === 'signed-out' || o.kind === 'cancelled' || o.kind === 'exited' || o.kind === 'timeout' ? o.kind : 'error';
      // agy ends a turn without a word when it was refused a file or a command at the end.
      if (o.ok && !o.text && locked?.use === 'companion') o.text = 'Antigravity stopped without an answer: something it tried is not allowed here. Ask again, or say it another way.';
      return { ok: o.ok, sent: sent && o.reached, text: o.text, reason, ...(o.error ? { error: o.error } : {}) };
    } catch (e) {
      return { ok: false, sent, text: '', reason: 'error', error: (e as Error).message };
    } finally {
      fs.rmSync(file('prompt.jsonl'), { force: true });
      store.update(() => (rec.turn = null));
      this.busy = false;
    }
  }

  private writeStatus(spec: SessionSpec, p: AgyParser) {
    const prev = this.status();
    const usage = p.usage ? { input_tokens: (prev?.usage?.input_tokens ?? 0) + p.usage.input_tokens, output_tokens: (prev?.usage?.output_tokens ?? 0) + p.usage.output_tokens } : prev?.usage;
    const model = spec.model || 'Antigravity default';
    // NAT-AGY1: the context used, from the turn's last model call against the model's window (agyproto.ts); a turn
    // with no call (failed before the model) keeps the last one. No cost or plan quota: print mode doesn't say them.
    const pct = agyContextPct(p.lastCall, spec.model);
    const context_window = pct !== null && p.lastCall ? { used_percentage: pct, used_tokens: agyContextTokens(p.lastCall), context_window_size: agyContextWindow(spec.model) } : prev?.context_window;
    atomicWrite(path.join(this.dir, 'status.json'), JSON.stringify({ harness: 'agy', session_id: this.record.threadId ?? undefined, model: { id: model, display_name: model }, ...(usage ? { usage } : {}), ...(context_window ? { context_window } : {}) }));
  }

  async interrupt() {
    this.cancelled = true;
    await killSession(this.tmuxName);
  }

  /** Compaction: the next turn starts a new conversation. */
  async reset() {
    await this.kill();
    const rec = this.record;
    store.update(() => {
      rec.threadId = null;
      rec.configHash = null;
      rec.turn = null;
    });
    fs.rmSync(path.join(this.dir, 'status.json'), { force: true });
  }

  async kill() {
    this.cancelled = true;
    await killSession(this.tmuxName);
  }
}
