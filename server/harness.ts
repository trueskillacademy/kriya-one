import type { SessionView } from './bus.ts';
import { AgySession } from './agy.ts';
import { agyLabel } from './agyproto.ts';
import { CodexSession } from './codex.ts';
import { LocalSession } from './local.ts';
import { OpenCodeSession } from './opencode.ts';
import { Session, type SessionSpec, type StatusFile, type TurnResult } from './session.ts';
import type { SessionRecord } from './store.ts';
import type { TranscriptEvent } from './transcript.ts';

// Harnesses (docs/HARNESSES.md): the coding-agent program a session runs on. Claude Code (session.ts) is #1; Codex
// CLI (codex.ts); Google's Antigravity CLI (agy.ts); `local` (local.ts) is Claude Code on one of the agent's llm services. The worker loop (workers.ts)
// and the master loop (master.ts: the whole agent on one harness, item 46) see only HarnessSession.

// EN1: `opencode` (opencode.ts) runs only on an open-source engine (ossengines.ts), as Codex can (its `engine`).
export type HarnessName = 'claude' | 'codex' | 'agy' | 'local' | 'opencode';
export const HARNESSES: HarnessName[] = ['claude', 'codex', 'agy', 'local', 'opencode'];

export interface HarnessSession {
  readonly harness: HarnessName;
  readonly name: string;
  readonly tmuxName: string;
  readonly token: string;
  readonly record: SessionRecord;
  readonly isBusy: boolean;
  /** Start if needed, send the prompt (null: re-attach to the turn in flight after a restart), wait for turn-done. */
  runTurn(spec: SessionSpec, prompt: string | null, opts?: { onEvent?: (e: TranscriptEvent) => void; timeoutMs?: number }): Promise<TurnResult>;
  /** Context and usage as the harness reports them; a field it lacks is absent (unknown). */
  status(): StatusFile | null;
  view(): Promise<SessionView>;
  screen(lines?: number): Promise<string>;
  interrupt(): Promise<void>;
  /** A fresh conversation next turn (compaction carries a summary). */
  reset(): Promise<void>;
  kill(): Promise<void>;
}

/** What a harness can report: a panel shows "unknown" for what it can't, never an error. */
export interface HarnessInfo {
  name: HarnessName;
  label: string;
  caps: { contextPct: boolean; cost: boolean; planLimits: boolean; hooks: boolean; midTurnInput: boolean };
}

const INFO: Record<HarnessName, HarnessInfo> = {
  claude: { name: 'claude', label: 'Claude Code', caps: { contextPct: true, cost: true, planLimits: true, hooks: true, midTurnInput: false } },
  codex: { name: 'codex', label: 'Codex', caps: { contextPct: false, cost: false, planLimits: false, hooks: false, midTurnInput: false } },
  // agy reports tokens per run, not the window, a cost or the plan's quota (its /usage is interactive-only data).
  agy: { name: 'agy', label: 'Antigravity', caps: { contextPct: false, cost: false, planLimits: false, hooks: false, midTurnInput: false } },
  // Claude Code's hooks work as ever; cost, plan limits and the context % (it assumes a 200k window) are not the local model's.
  local: { name: 'local', label: 'Local', caps: { contextPct: false, cost: false, planLimits: false, hooks: true, midTurnInput: false } },
  opencode: { name: 'opencode', label: 'OpenCode', caps: { contextPct: false, cost: false, planLimits: false, hooks: false, midTurnInput: false } },
};

export const harnessInfo = (h: string | undefined): HarnessInfo => INFO[(h as HarnessName) ?? 'claude'] ?? INFO.claude;

/** `llmService`: the llm service a local session runs on (empty: the agent's default one); `engine`: an open-source engine (EN1). */
export function newHarnessSession(harness: HarnessName | undefined, name: string, llmService = '', engine = ''): HarnessSession {
  if (harness === 'opencode') {
    if (!engine) throw new Error('an OpenCode session runs on an open-source engine: name it (engine)');
    return new OpenCodeSession(name, engine);
  }
  return harness === 'codex' ? new CodexSession(name, engine) : harness === 'agy' ? new AgySession(name) : harness === 'local' ? new LocalSession(name, llmService) : new Session(name);
}

/** What the panels show: "Claude", "Codex · <model>", "Antigravity · <model>", "Local · <model>" (a model it can't name: "unknown"). */
export function agentHarnessLabel(harness: string | undefined, model: string): string {
  if (harness === 'codex') return `Codex · ${model || 'default model'}`;
  if (harness === 'agy') return agyLabel(model);
  if (harness === 'local') return `Local · ${model || 'unknown'}`;
  if (harness === 'opencode') return `OpenCode · ${model || 'unknown'}`;
  return 'Claude';
}
