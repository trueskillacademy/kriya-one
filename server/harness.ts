import type { SessionView } from './bus.ts';
import { AgySession } from './agy.ts';
import { agyLabel } from './agyproto.ts';
import { CodexSession } from './codex.ts';
import { LocalSession } from './local.ts';
import { OpenCodeSession } from './opencode.ts';
import { HeadlessSession } from './osssession.ts';
import { Session, type SessionSpec, type StatusFile, type TurnOpts, type TurnResult } from './session.ts';
import type { SessionRecord } from './store.ts';
import type { TranscriptEvent } from './transcript.ts';

// Harnesses (docs/HARNESSES.md): the coding-agent program a session runs on. Claude Code (session.ts) is #1; Codex
// CLI (codex.ts); Google's Antigravity CLI (agy.ts); `local` (local.ts) is Claude Code on one of the agent's llm services. The worker loop (workers.ts)
// and the master loop (master.ts: the whole agent on one harness, item 46) see only HarnessSession.

// EN1: `opencode` (opencode.ts) runs only on an open-source engine (ossengines.ts), as Codex can (its `engine`).
// EN1: `pi` and `qwen` (osssession.ts: Pi, Qwen Code) likewise, headless on an open-source engine only.
export type HarnessName = 'claude' | 'codex' | 'agy' | 'local' | 'opencode' | 'pi' | 'qwen';
export const HARNESSES: HarnessName[] = ['claude', 'codex', 'agy', 'local', 'opencode', 'pi', 'qwen'];

export interface HarnessSession {
  readonly harness: HarnessName;
  readonly name: string;
  readonly tmuxName: string;
  readonly token: string;
  readonly record: SessionRecord;
  readonly isBusy: boolean;
  /** Start if needed, send the prompt (null: re-attach to the turn in flight after a restart), wait for turn-done. */
  runTurn(spec: SessionSpec, prompt: string | null, opts?: TurnOpts): Promise<TurnResult>;
  /** Since when its screen shows an idle prompt (Claude Code only: the others have no screen that waits). */
  promptIdleSince?(): Promise<number | null>;
  /** Context and usage as the harness reports them; a field it lacks is absent (unknown). */
  status(): StatusFile | null;
  /** JAIL3 (d): its Claude Code transcript file (Claude Code and the local model only; other harnesses keep their own). */
  transcriptFile?(cwd: string): string;
  view(): Promise<SessionView>;
  screen(lines?: number): Promise<string>;
  interrupt(): Promise<void>;
  /** Hand a message to the turn that is running (Claude Code only). False, or no such method: it waits for the next turn. */
  steer?(text: string, id?: string): Promise<boolean>;
  /** The running turn takes messages now. */
  readonly takes?: boolean;
  /** After a turn: the ids handed to it that it never read. Nothing will run them any more. */
  readonly unread?: string[];
  /** Handed to the running turn and not read yet. */
  owes?(id: string): boolean;
  /** Start the program ahead of its first turn (Claude Code only; never at the same time as runTurn). */
  warm?(spec: SessionSpec): Promise<void>;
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
  claude: { name: 'claude', label: 'Claude Code', caps: { contextPct: true, cost: true, planLimits: true, hooks: true, midTurnInput: true } },
  codex: { name: 'codex', label: 'Codex', caps: { contextPct: false, cost: false, planLimits: false, hooks: false, midTurnInput: false } },
  // agy reports tokens per run, not the window, a cost or the plan's quota (its /usage is interactive-only data).
  // NAT-AGY1: agy's context % is the last model call's prompt against the model's window (agyproto.ts agyContextPct).
  agy: { name: 'agy', label: 'Antigravity', caps: { contextPct: true, cost: false, planLimits: false, hooks: false, midTurnInput: false } },
  // Claude Code's hooks work as ever; cost, plan limits and the context % (it assumes a 200k window) are not the local model's.
  local: { name: 'local', label: 'Local', caps: { contextPct: false, cost: false, planLimits: false, hooks: true, midTurnInput: true } },
  opencode: { name: 'opencode', label: 'OpenCode', caps: { contextPct: false, cost: false, planLimits: false, hooks: false, midTurnInput: false } },
  pi: { name: 'pi', label: 'Pi', caps: { contextPct: false, cost: false, planLimits: false, hooks: false, midTurnInput: false } },
  qwen: { name: 'qwen', label: 'Qwen Code', caps: { contextPct: false, cost: false, planLimits: false, hooks: false, midTurnInput: false } },
};

export const harnessInfo = (h: string | undefined): HarnessInfo => INFO[(h as HarnessName) ?? 'claude'] ?? INFO.claude;

/** `llmService`: the llm service a local session runs on (empty: the agent's default one); `engine`: an open-source engine (EN1). */
export function newHarnessSession(harness: HarnessName | undefined, name: string, llmService = '', engine = ''): HarnessSession {
  if (harness === 'opencode') {
    if (!engine) throw new Error('an OpenCode session runs on an open-source engine: name it (engine)');
    return new OpenCodeSession(name, engine);
  }
  if (harness === 'pi' || harness === 'qwen') {
    if (!engine) throw new Error(`a ${INFO[harness].label} session runs on an open-source engine: name it (engine)`);
    return new HeadlessSession(harness, name, engine);
  }
  return harness === 'codex' ? new CodexSession(name, engine) : harness === 'agy' ? new AgySession(name) : harness === 'local' ? new LocalSession(name, llmService) : new Session(name);
}

/** What the panels show: "Claude", "Codex · <model>", "Antigravity · <model>", "Local · <model>" (a model it can't name: "unknown"). */
export function agentHarnessLabel(harness: string | undefined, model: string): string {
  if (harness === 'codex') return `Codex · ${model || 'default model'}`;
  if (harness === 'agy') return agyLabel(model);
  if (harness === 'local') return `Local · ${model || 'unknown'}`;
  if (harness === 'opencode') return `OpenCode · ${model || 'unknown'}`;
  if (harness === 'pi' || harness === 'qwen') return `${INFO[harness].label} · ${model || 'unknown'}`;
  return 'Claude';
}
