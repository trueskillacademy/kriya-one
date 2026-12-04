import type { HarnessName } from './harness.ts';

// A worker's standing instructions, one source for every harness (docs/HARNESSES.md): Claude Code gets the rules as
// --append-system-prompt (what it always got), Codex as AGENTS.md in its own CODEX_HOME, Antigravity (agy) as GEMINI.md
// in the ~/.gemini of its own session HOME (agyproto.ts). The brief (workers.ts
// briefText) is the first prompt for both and ends with the same protocol section.

export const WORKER_RULES =
  'You are a worker agent of the Unified Personal Assistant. Nobody watches this terminal, so never wait for a human. ' +
  'Report with the upa MCP tools: progress for milestones, ask_master when blocked on a decision, and finish exactly once at the end.';

export const PROTOCOL = `## Protocol (upa MCP tools)
- \`progress(text)\`: one-line updates at milestones, so the master can see where you are.
- \`ask_master(question)\`: only when you're blocked on a decision you can't make yourself. Then end your turn; the answer arrives as your next message.
- \`finish({status, summary, verification, outputs})\`: exactly once, at the end. status is "done", "failed" (it can't be done) or "blocked" (you need something). summary says what you did and found; verification says what you checked, how, and the results; outputs lists the absolute paths of the files you produced.

Do the verification yourself before calling finish. Don't stop with a question in plain text: nobody reads this terminal, only the master reads what you send through these tools.`;

/** The instruction file's name for a harness: CLAUDE.md, AGENTS.md or GEMINI.md. */
export const instructionFile = (h: HarnessName) => (h === 'codex' || h === 'opencode' || h === 'pi' ? 'AGENTS.md' : h === 'qwen' ? 'QWEN.md' : h === 'agy' ? 'GEMINI.md' : 'CLAUDE.md');

/** What a worker on `h` gets as its standing instructions (`rules`: WORKER_RULES, or a host worker's own). */
export function workerInstructions(h: HarnessName, rules = WORKER_RULES, protocol = PROTOCOL): string {
  // Claude Code: exactly the system-prompt addition it has always had (the protocol comes with the brief).
  if (h === 'claude' || h === 'local') return rules;
  return `# ${instructionFile(h)}: Kriya worker\n\n${rules}\n\n${protocol}\n`;
}
