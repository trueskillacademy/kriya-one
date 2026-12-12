// NAT-SW1 test fixture: the backend BEFORE an engine switch. It runs the master on Codex (the fake codex), takes the
// user's message, and once Codex is mid-turn it exits the way Settings → Engine → "Use this engine" makes it exit
// (the restart). The tmux server, and Codex's turn in it, live on. Env from the test (UPA_HOME, UPA_PORT,
// UPA_TMUX_SOCKET, UPA_CODEX_BIN, UPA_CODEX_AUTH_DIR, FAKE_CODEX_LOG …).
import fs from 'node:fs';

process.env.UPA_MASTER_HARNESS = 'codex';
const { store } = await import('../../server/store.ts');
store.load();
// This agent already ran on Codex (no switch on this start).
store.update((s) => (s.masterHarness = 'codex'));
const { loadTools } = await import('../../server/tools.ts');
loadTools();
const { enqueue } = await import('../../server/inbox.ts');
const master = await import('../../server/master.ts');
const { createServer } = await import('../../server/http.ts');

const http = createServer();
await new Promise<void>((r) => http.listen(Number(process.env.UPA_PORT), '127.0.0.1', r));
master.startMaster();
store.postChat('user', 'earlier question');
store.postChat('assistant', 'earlier answer');
store.postChat('user', 'write the long report');
enqueue('you', `write the long report\nFAKE sleep ${process.env.OLD_TURN_MS ?? '5000'}\nFAKE say The Codex reply survived the switch.`);
const log = process.env.FAKE_CODEX_LOG!;
const end = Date.now() + 30_000;
while (Date.now() < end) {
  const started = fs.existsSync(log) && fs.readFileSync(log, 'utf8').trim().length > 0;
  if (started && store.state.sessions.master?.turn) break;
  await new Promise((r) => setTimeout(r, 100));
}
if (!store.state.sessions.master?.turn) {
  console.error('old backend: the Codex turn never started');
  process.exit(2);
}
store.flush();
console.log(`old backend: Codex is mid-turn (sent ${store.state.sessions.master.turn.sentAt}); restarting onto the new engine`);
process.exit(0);
