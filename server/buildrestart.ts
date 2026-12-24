// NAT-UPG5: after an upgrade the master's tmux session survives by design (an upgrade must not cut a turn), and with it
// Claude Code's tool MCP children (web-browser and the other six), all still running the OLD build's code until
// something restarts the session (Mac RC3). Session.ensure() records the build that started a session; once the
// server runs another build, the master loop restarts the session between turns: never mid-turn, never while it asks
// the user something. The conversation is resumed (--resume), so nothing is lost but the old processes.

// 0.5.9: a plain restart of Kriya does it too. In the native guard the session's tools are linked through the server
// (toolbroker.ts), and every link ends with it: the session would go on without its browser, mail or desktop control.
import crypto from 'node:crypto';

/** This server process, as a session it starts writes it down (SessionRecord.server). */
export const SERVER_ID = crypto.randomBytes(6).toString('hex');
/** Were the session's tools linked through a Kriya server that is gone? (No links, or a session from before 0.5.9: no.) */
export const linksEnded = (r: { server?: string | null }, current = SERVER_ID) => !!r.server && r.server !== current;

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
  /** Its tools' links ended with the server before (linksEnded). */
  unlinked?: boolean;
}

export function buildRestartPlan(i: BuildRestartInput): { action: BuildRestartAction; why: string } {
  const newBuild = !!i.current && i.recorded !== i.current;
  if (!i.exists || (!newBuild && !i.unlinked)) return { action: 'none', why: '' };
  const why = !newBuild ? 'its tools were linked through the Kriya server before this one' : `the master session runs build ${i.recorded || '(older than 0.5.1)'}, this server is ${i.current}`;
  // Only an idle (or exited) session: a turn, a question to the user, or a start in progress waits.
  if (i.busy || !['idle', 'exited'].includes(i.status)) return { action: 'wait', why: `${why}; it is ${i.busy ? 'in a turn' : i.status}` };
  return { action: 'restart', why };
}

export interface BuildRestartSession {
  read(): Promise<{ exists: boolean; status: string }>;
  readonly isBusy: boolean;
  readonly record: { build?: string | null; server?: string | null; turn: unknown };
  kill(): Promise<void>;
}

/**
 * One look from the master loop (between turns). Resolves 'restart' after it ended the session (the loop starts it
 * again on this build), 'wait' (look again later), or 'none' (nothing to do, for this server's life).
 */
export async function restartForNewBuild(s: BuildRestartSession, current: string | null, log: (l: string) => void = console.log, server = SERVER_ID): Promise<BuildRestartAction> {
  const r = await s.read();
  const plan = buildRestartPlan({ current, recorded: s.record.build, exists: r.exists, status: r.status, busy: s.isBusy || !!s.record.turn, unlinked: linksEnded(s.record, server) });
  if (plan.action === 'restart') {
    log(`master: ${plan.why}: restarting it (idle) so it and its tools run with this server (NAT-UPG5)`);
    await s.kill();
  } else if (plan.action === 'wait') log(`master: ${plan.why}: restarting it once it is idle (NAT-UPG5)`);
  return plan.action;
}
