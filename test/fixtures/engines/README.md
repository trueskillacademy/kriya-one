# Engine session fixtures (WT3)

Each file is one turn of an engine's own event stream (the `turn.jsonl` Kriya follows), as the engine wrote it.

- `agy-timeline-sample.jsonl`: Antigravity 1.5.x `--output-format stream-json`, the real "agy-timeline-sample" worker
  (7 Dec 2026, professional, read-only copy). Read 2 files, wrote 2, ran 1 command, 2 upa calls.
- `agy-failures.jsonl`: trimmed from real Antigravity sessions (steps kept as written): a web-devtools call that
  failed (ERR_CONNECTION_REFUSED), a command that exited 1, an edit that failed then worked (renumbered steps 50–51,
  from another real session). Step 52 (`rm … Permission denied`, exit 1) is adapted: Antigravity runs the command
  jail's commands the same way, this one written in its shape to cover a denial.
- `codex-run.jsonl`: Codex CLI 0.154 `codex exec --json`, a real run on a test machine (folder renamed
  /work/stats-demo): commands, a failing `cat`, a permission-denied write to /etc.
- `codex-sandbox.jsonl`: the same CLI where its bwrap sandbox can't start: a file change that failed.
- OpenCode, Pi and Qwen Code: the real runs in `../opencode*-run.jsonl`, `../pi*-run.jsonl`, `../qwen*-run.jsonl` (EN1).
No secrets: checked for key, token and bearer shapes.
