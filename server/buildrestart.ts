// NAT-UPG5: after an upgrade the master's tmux session survives by design (an upgrade must not cut a turn), and with it
// Claude Code's tool MCP children (web-browser and the other six), all still running the OLD build's code until
// something restarts the session (Mac RC3). Session.ensure() records the build that started a session; once the
// server runs another build, the master loop restarts the session between turns: never mid-turn, never while it asks
// the user something. The conversation is resumed (--resume), so nothing is lost but the old processes.

/** What the master loop does about the build its session was started under. */
export type BuildRestartAction = 'none' | 'wait' | 'restart';

export interface BuildRestartInput {
  /** This server's build (config.build: BUILD_ID / UPA_BUILD_ID); null in a dev checkout: never restarts. */
  current: string | null;
  /** The build the running session was started under (SessionRecord.build); undefined: a session from before 0.5.1. */
  recorded: string | null | undefined;
  /** A tmux session exists for the master. */
  exists: boolean;
  /** Its screen: 'idle' | 'exited' | 'working' | 'attention' | 'starting'. */
  status: string;
  /** The server is running or waiting for a turn on it (Session.isBusy, a turn in flight in the record). */
  busy: boolean;
}

export function buildRestartPlan(i: BuildRestartInput): { action: BuildRestartAction; why: string } {
  if (!i.current || !i.exists) return { action: 'none', why: '' };
  if (i.recorded === i.current) return { action: 'none', why: '' };
  const why = `the master session runs build ${i.recorded || '(older than 0.5.1)'}, this server is ${i.current}`;
  // Only an idle (or exited) session: a turn, a question to the user, or a start in progress waits.
  if (i.busy || !['idle', 'exited'].includes(i.status)) return { action: 'wait', why: `${why}; it is ${i.busy ? 'in a turn' : i.status}` };
  return { action: 'restart', why };
}

export interface BuildRestartSession {
  read(): Promise<{ exists: boolean; status: string }>;
  readonly isBusy: boolean;
  readonly record: { build?: string | null; turn: unknown };
  kill(): Promise<void>;
}

/**
 * One look from the master loop (between turns). Resolves 'restart' after it ended the session (the loop starts it
 * again on this build), 'wait' (look again later), or 'none' (nothing to do, for this server's life).
 */
export async function restartForNewBuild(s: BuildRestartSession, current: string | null, log: (l: string) => void = console.log): Promise<BuildRestartAction> {
  const r = await s.read();
  const plan = buildRestartPlan({ current, recorded: s.record.build, exists: r.exists, status: r.status, busy: s.isBusy || !!s.record.turn });
  if (plan.action === 'restart') {
    log(`master: ${plan.why}: restarting it (idle) so it and its tools run the new build (NAT-UPG5)`);
    await s.kill();
  } else if (plan.action === 'wait') log(`master: ${plan.why}: restarting it once it is idle (NAT-UPG5)`);
  return plan.action;
}
