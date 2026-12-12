import path from 'node:path';
import { config, paths } from './config.ts';
import { sessionGuardPlans, type EngineGuardContext, type EngineId, type GuardPlanTarget } from './engineguard.ts';
import { within, type NativeGuardPlan } from './nativeguard.ts';

// NAT-WIN3 / NAT-PRB1 · The guard plans' invariant: nothing a plan grants or starts in lies inside a blocked path.
//
// Two real-device failures of one kind: on macOS the Codex and Antigravity sign-in probes ran in a folder inside the
// agent's state/ (always blocked), so the guard refused them and Settings said "can't check"; on Windows every
// session's tmp folder (state\native-tmp\<id>) was such a grant, and kriya-win-guard refused every chat. Simulated
// tests could not see either: they need the real layout and the real blocked list. So:
//
//   - planRefusals(): what the platform's guard would refuse in a plan (and the argv it starts): its cwd, tmp and
//     every rw/ro grant inside a blocked path; on Windows also kriya-win-guard's own defaults and its argv scan, with
//     the one opening it makes (host/cmd/kriya-win-guard/policy.go openedByRuntime): a session's own folder strictly
//     inside state/, declared as a runtime grant and inside no other blocked path (vault, secrets.env …).
//   - layoutRefusals(): every engine × {master, worker, probe}, built with sessionGuardPlans() exactly as a start
//     builds them; test/rc050-guard-invariant.test.ts runs it for darwin, linux and win32, and the server runs it for
//     its own platform at start (guardSelfCheck), loudly.

/** kriya-win-guard's own blocked list (policy.go defaultBlockedWinPaths), from the env it gets. */
export function winGuardDefaults(env: NodeJS.ProcessEnv, agentHome: string): string[] {
  const w = path.win32;
  const home = env.USERPROFILE || env.HOME || '';
  const out: string[] = [];
  if (home) {
    for (const r of ['.ssh', '.gnupg', '.aws', '.kube', '.netrc', '.git-credentials', '.config\\git\\credentials', '.cache\\git\\credential', '.git-credential-cache', '.gcm', '.claude\\.credentials.json', '.config\\claude-token.env', '.config\\gcloud', '.azure', '.pypirc', '.kriya-host', 'Kriya\\backup', 'AppData\\Local\\Google\\Chrome', 'AppData\\Local\\Microsoft\\Edge', 'AppData\\Roaming\\Mozilla\\Firefox', 'AppData\\Local\\BraveSoftware', 'AppData\\Local\\1Password', 'AppData\\Roaming\\Bitwarden']) out.push(w.join(home, r));
  }
  if (env.LOCALAPPDATA) for (const r of ['Google\\Chrome', 'Microsoft\\Edge', 'BraveSoftware', '1Password']) out.push(w.join(env.LOCALAPPDATA, r));
  if (env.APPDATA) for (const r of ['Mozilla\\Firefox', 'Bitwarden']) out.push(w.join(env.APPDATA, r));
  if (agentHome) {
    for (const r of ['state\\vault', 'state\\secrets.env', 'state\\auth.json', 'state', '.one', 'tool-data', '.provision']) out.push(w.join(agentHome, r));
    out.push(w.join(w.dirname(agentHome), 'kriya-one.env'));
  }
  return out;
}

const isAbs = (p: string) => /^(?:[A-Za-z]:[\\/]|\\\\)/.test(p) || p.startsWith('/');

/** The path-like parts of one argument, as the Windows guard's argv scan reads them (absolute ones). */
function argPaths(a: string): string[] {
  const raw = [a];
  const eq = a.indexOf('=');
  if (eq > 0 && eq < a.length - 1) raw.push(a.slice(eq + 1));
  if (/[\s;"'|&<>]/.test(a)) raw.push(...a.split(/[\s;"'|&<>]+/));
  return [...new Set(raw.map((s) => s.replace(/^["']|["']$/g, '')).filter((s) => s && isAbs(s)))];
}

/** What the platform's guard would refuse in this plan and argv (empty: it starts). */
export function planRefusals(plan: NativeGuardPlan, argv: string[] = [], env: NodeJS.ProcessEnv = process.env, agentHome: string = paths.home): string[] {
  const win = plan.platform === 'win32';
  const blocked = [...plan.blocked, ...(win ? winGuardDefaults(env, agentHome) : [])];
  const hit = (p: string) => blocked.find((b) => within(p, b));
  const out: string[] = [];
  const strict = (what: string, p: string) => {
    const b = p && hit(p);
    if (b) out.push(`${plan.role ?? 'shell'} plan ${plan.id}: ${what} ${p} is inside the blocked ${b}`);
  };
  strict('cwd', plan.cwd);
  strict('tmp', plan.tmpDir);
  for (const g of plan.rw) strict('rw grant', g);
  for (const g of plan.ro) strict('ro grant', g);
  // What a runtime grant opens (the session's own folders): on Windows only state/, as kriya-win-guard does.
  const state = win ? path.win32.join(agentHome, 'state') : path.join(agentHome, 'state');
  const opens = (p: string, b: string) =>
    (plan.runtimeRw ?? []).some((g) => {
      if (!within(p, g) || !within(g, b) || within(b, g)) return false;
      if (!win) return true;
      return within(b, state) && within(state, b) && !blocked.some((o) => !(within(o, state) && within(state, o)) && within(g, o));
    });
  for (const a of argv) {
    for (const p of argPaths(a)) {
      const b = blocked.find((x) => within(p, x) && !opens(p, x));
      if (b) out.push(`${plan.role ?? 'shell'} plan ${plan.id}: argument ${p} is inside the blocked ${b}`);
    }
  }
  return out;
}

export type SessionKind = 'master' | 'worker' | 'probe';

/** The guard context and argv of each kind of session start, in the layout under `agentHome` (server/config.ts paths). */
export function layoutContexts(engine: EngineId, kind: SessionKind, agentHome: string, platform: NodeJS.Platform): { ctx: EngineGuardContext; argv: string[]; target: GuardPlanTarget } {
  const pm = platform === 'win32' ? path.win32 : path.posix;
  const session = (n: string) => pm.join(agentHome, 'state', 'sessions', n);
  const masterDir = pm.join(agentHome, 'master');
  const name = kind === 'master' ? 'master' : kind === 'worker' ? 'w-check' : `${engine}-probe`;
  const stateDir = kind === 'probe' ? session(`.${engine}-probe`) : session(name);
  // The probe's cwd: paths.probeCwd (NAT-PRB1), not its state folder.
  const cwd = kind === 'master' ? masterDir : kind === 'worker' ? pm.join(agentHome, 'workspaces', 'w-check') : pm.join(agentHome, 'workspaces', '.probe', engine);
  const engineDirs = engine === 'agy' ? [pm.join(stateDir, 'agy')] : engine === 'codex' ? [pm.join(stateDir, 'codex')] : [];
  // What each engine is started with that names a path: Claude Code its --settings / --mcp-config (in its state).
  const argv = engine === 'claude' ? ['claude', '--settings', pm.join(stateDir, 'conf', 'settings.json'), '--mcp-config', pm.join(stateDir, 'conf', 'mcp.json'), '--plugin-dir', pm.join(agentHome, 'skills-plugin')] : [engine];
  const shellRw = kind === 'master' ? ['workspaces', 'canvas', 'tools', 'uploads', 'public'].map((d) => pm.join(agentHome, d)).concat(pm.join(masterDir, 'drafts')) : [cwd];
  return {
    ctx: { engine, name, cwd, addDirs: [], stateDir, engineDirs, master: kind === 'master' },
    argv,
    target: { platform, agentHome, masterDir, shellRw, existing: (ps) => ps },
  };
}

const ENGINES: EngineId[] = ['claude', 'codex', 'agy'];
const KINDS: SessionKind[] = ['master', 'worker', 'probe'];

/** Every engine × kind on one platform: what its guard would refuse (or the plan builder threw). */
export function layoutRefusals(platform: NodeJS.Platform, agentHome: string, env: NodeJS.ProcessEnv, home: string): string[] {
  const out: string[] = [];
  for (const engine of ENGINES) {
    for (const kind of KINDS) {
      const { ctx, argv, target } = layoutContexts(engine, kind, agentHome, platform);
      try {
        const { shellPlan, enginePlan } = sessionGuardPlans(ctx, env, { ...target, home });
        out.push(...planRefusals(shellPlan, [], env, agentHome).map((r) => `${engine} ${kind}: ${r}`));
        if (enginePlan) out.push(...planRefusals(enginePlan, argv, env, agentHome).map((r) => `${engine} ${kind}: ${r}`));
      } catch (e) {
        out.push(`${engine} ${kind}: the plan could not be built: ${(e as Error).message}`);
      }
    }
  }
  return out;
}

/** At start (native): this machine's layout through the invariant; a refusal is logged loudly, once per start. */
export function guardSelfCheck(log: (s: string) => void = (s) => console.error(s)): string[] {
  const r = layoutRefusals(process.platform, paths.home, process.env, process.platform === 'win32' ? process.env.USERPROFILE || '' : process.env.HOME || '');
  if (r.length) {
    log(`!!! NATIVE GUARD SELF-CHECK FAILED (${r.length}): these session starts would be refused by the guard on this machine (NAT-WIN3):`);
    for (const l of r) log(`!!!   ${l}`);
  } else console.log(`native guard self-check: ok (${ENGINES.length} engines × master, worker, probe; ${config.appRoot ? 'app' : 'dev'} layout)`);
  return r;
}
