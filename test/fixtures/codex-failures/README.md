# Codex failure fixtures (NAT-CDX1)

- `network.turn.err`, `network.turn.jsonl`: **real** output of codex-cli 0.154.0 on spark-master (linux/arm64) with
  `HTTPS_PROXY=http://127.0.0.1:9` (nothing listens there), i.e. a Codex that can't reach its servers. Unchanged
  lines (the first 12 of the run); codex keeps "waiting for network" until the turn is stopped.
- `auth401.turn.jsonl` (+ empty `.err`): **real** output with a fake API key (`sk-fake-not-real`): the server answers
  401 `invalid_api_key`, a genuine sign-in problem. cf-ray and request ids redacted.
- `mac-guard-codex-THREE.turn.err` / `.turn.jsonl`: **real**, from the founder's Mac (Kriya One 0.4.19, codex-cli
  0.166.0, macOS 15.6.1, step THREE of `/shared/host-jobs/mac-engine-switch-test/`; copied unchanged from its
  `console/codex-THREE.turn.err.redacted.txt` and `console/codex-THREE.turn.jsonl`): Codex under the macOS Seatbelt
  guard with no TLS trust (`com.apple.SecurityServer` denied). Kriya called it "Codex is not signed in".
