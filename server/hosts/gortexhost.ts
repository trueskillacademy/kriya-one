import { GORTEX_VERSION, gortexReady, selectedRepos, setMachineSavings, type MachineSavings, type Savings } from '../onecodetools.ts';
import * as hostlink from './hostlink.ts';

// Kriya One 0.4.14 GX: gortex (the code graph) for host workers on machines joined with Kriya Host. Before, a host worker
// there had no gortex at all (unless its owner had installed one), so "use the code-graph" in a brief did nothing.
// - Installed per machine by its Kriya Host, the way the harnesses are (host/gortex.go, op `gortex`): kriya-host knows
//   the pinned version's sha256 per OS and CPU itself; Kriya sends only the version. It is installed by itself while the
//   code graph is on here, when a host worker starts there.
// - Its own gortex HOME there, its daemon supervised by Kriya Host (GOMEMLIMIT, an RSS hard limit, restart with backoff).
// - The workers' MCP config gets `kriya-host gortex-mcp` (a proxy like server/gortexproxy.mjs: "warming up /
//   unavailable" at once), for Claude Code, OpenCode, Pi and Qwen Code alike.
// - Only the repos the user selected here: Kriya sends their origins; the machine tracks the job's checkout only when
//   its origin is one of them (a worktree of one included), at most a few at once.
// - Savings: each machine's ledger by repo (op gortex savings), in Settings → Assistant → Code graph savings.

type Joined = NonNullable<ReturnType<typeof hostlink.find>>;

/** The selected repos' origins (host/owner/name): how a machine tells its clone of one. */
export const selectedRemotes = () => [...new Set(selectedRepos().map((r) => r.remote).filter((r): r is string => !!r))];

/** gortex there as Kriya Host reports it (an older Kriya Host: none). */
export const gortexOn = (j: Pick<Joined, 'caps'> | null | undefined) => j?.caps?.harnessSetup?.gortexSetup ?? null;

/**
 * The MCP server a host worker there gets for the code graph: the proxy argv Kriya Host reports (`kriya-host
 * gortex-mcp`), only while the code graph is on here and some repo is selected; else null (no code-graph tool).
 */
export function codeGraphServer(j: Joined | null | undefined, base: string | null): { command: string; args: string[]; env: Record<string, string> } | null {
  const g = gortexOn(j);
  if (!gortexReady() || !selectedRepos().length || !g?.path || !g.mcp?.length) return null;
  return { command: g.mcp[0]!, args: g.mcp.slice(1), env: base ? { KRIYA_HOST_HOME: base } : {} };
}

const installing = new Set<string>();
/** The code graph is on here and the machine has no gortex of Kriya's yet: install the pinned one (in the background). */
export function ensureInstalled(j: Joined): void {
  const g = gortexOn(j);
  if (!gortexReady() || !g || !g.supported || installing.has(j.id)) return;
  if (g.path && g.version === GORTEX_VERSION) return;
  if (g.install?.state === 'running') return;
  installing.add(j.id);
  hostlink
    .call(j.id, 'gortex', { action: 'install', version: GORTEX_VERSION }, 30_000)
    .catch((e) => console.error(`gortex: install on ${j.label}: ${(e as Error).message}`))
    .finally(() => setTimeout(() => installing.delete(j.id), 60_000).unref());
}

/**
 * The job's checkout on that machine: tracked there when it is a clone or worktree of a selected repo. Answers at
 * once (the machine indexes in the background); { tracked: false, why } otherwise.
 */
export async function trackOn(j: Joined, folder: string): Promise<{ tracked: boolean; note: string }> {
  if (!gortexReady()) return { tracked: false, note: 'the code graph (gortex) is off in Kriya (Settings → Code & files → Code tools)' };
  const remotes = selectedRemotes();
  if (!remotes.length) return { tracked: false, note: 'no repo is selected for the code graph (Settings → Code tools → Repos gortex indexes)' };
  if (!gortexOn(j)?.path) {
    ensureInstalled(j);
    return { tracked: false, note: `gortex is being installed on ${j.label}: try again in a minute` };
  }
  const r = await hostlink.call<{ ok: boolean; tracked: boolean; why?: string; note?: string }>(j.id, 'gortex', { action: 'track', folder, repos: remotes }, 25_000);
  return { tracked: !!r.tracked, note: r.tracked ? (r.note ?? 'indexing in the background') : (r.why ?? 'not tracked') };
}

/** Each online machine's savings by repo (its own ledger), a few seconds at most each, at the same time. */
async function machineSavings(): Promise<MachineSavings[]> {
  const list = hostlink.all().filter((j) => !j.revokedAt && hostlink.online(j.id) && gortexOn(j)?.path);
  return Promise.all(
    list.map(async (j) => {
      try {
        const s = await hostlink.call<Savings>(j.id, 'gortex', { action: 'savings' }, 8000);
        return { machine: j.id, label: j.label, savings: { ...s, byRepo: Array.isArray(s.byRepo) ? s.byRepo.map((r) => ({ ...r, path: r.path ?? null, usd: Number(r.usd) || (s.total?.saved ? (s.total.usd * r.saved) / s.total.saved : 0) })) : [] }, error: null };
      } catch (e) {
        return { machine: j.id, label: j.label, savings: null, error: (e as Error).message };
      }
    }),
  );
}
setMachineSavings(machineSavings);
