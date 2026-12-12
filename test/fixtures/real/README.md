# Real captures from the founder's Mac (12 Dec 2026, Kriya One 0.4.19, agy 1.5.28, codex-cli 0.166.0)

From the Mac engine-switch test (`/shared/host-jobs/mac-engine-switch-test/console/`), prompt
"List the files in your working folder, then reply DONE" (Antigravity, Claude Code) and "Reply THREE and name your
engine" (Codex, a turn that failed inside the macOS guard). Used by `test/nat-agy4-console.test.ts` and
`test/nat-agy4-console-browser.test.ts` (NAT-AGY4).

- `agy-toolcall.turn.jsonl`: Antigravity's `--output-format stream-json` for the turn, as agy wrote it.
- `agy-toolcall.console.txt`: what Kriya's Agent console showed for it before NAT-AGY4.
- `claude-toolcall.pane.txt`: Claude Code's TUI (tmux capture) for the same prompt.
- `codex-THREE.turn.jsonl`, `codex-THREE.turn.err.txt`: Codex's `exec --json` stream and stderr of the failed turn.
- `agy-toolcall.steps.jsonl`: Kriya's own record (enginesteps.ts turnRecorder) of the master's turns that evening and
  morning: two sign-in failures, an interrupted turn, two turns carried over from Claude Code, and three Antigravity
  turns ending with the tool call above (re-copied readable from the Mac by the master).

Redacted: the user name is replaced by `kriyausr` (same length, so agy's text deltas, which split it, still join to
the same text) and any 40+ character token-like run would read `[REDACTED]` (there was none). Nothing else changed.
