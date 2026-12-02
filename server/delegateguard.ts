// Kriya One 0.4.5 (N9): the main agent stays free. Its CLAUDE.md tells it to hand coding, building, research and long
// jobs to a worker and reply at once (engineregistry.ts enginesSection); this is the soft guard behind that: when one
// master turn passes N tool calls (Settings → Engines, engineregistry.ts nudgeAfter; 0 = off) without spawning a
// worker, the next tool result carries a short reminder, once per turn. It counts the master's tool events
// (master.ts runTurn); the reminder goes in through Claude Code's PostToolUse hook (bin/upa-guard-hook.mjs `nudge`,
// the turn_nudge verb), so it works on Claude Code and the local model; Codex and Antigravity take nothing mid-turn,
// so there it is only the instructions. Workers never get it.

const SPAWN = /(^|__|\b)spawn_(host_)?worker$/;

let turn = { tools: 0, spawned: false, nudged: false, pending: null as string | null };

export const nudgeText = (n: number) =>
  `[Kriya · stay free] This turn has used ${n} tool calls and no worker yet. If this is coding, building, research or a long job, ` +
  'hand the rest to a worker now (spawn_worker on a signed-in engine, with what you have found so far in the brief), then reply ' +
  'to the user in one or two lines and end your turn. If it is nearly done and small, finish it.';

/** A new master turn: the count starts again. */
export function turnStart() {
  turn = { tools: 0, spawned: false, nudged: false, pending: null };
}

/** One tool call of the master's turn (its name as the transcript says it, e.g. mcp__upa__spawn_worker). */
export function toolEvent(name: string, after: number) {
  turn.tools++;
  if (SPAWN.test(name)) turn.spawned = true;
  if (after > 0 && !turn.spawned && !turn.nudged && turn.tools >= after) {
    turn.nudged = true;
    turn.pending = nudgeText(turn.tools);
  }
}

/** The reminder for the hook to add to the context, once (null: none due). */
export function takeNudge(): string | null {
  const p = turn.pending;
  turn.pending = null;
  return p;
}

/** For the view and tests. */
export const turnState = () => ({ ...turn });
