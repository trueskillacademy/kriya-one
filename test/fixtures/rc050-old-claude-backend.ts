// NAT-SW5 test fixture: the backend BEFORE a switch away from Claude Code. It runs the master on Claude Code (the
// fake TUI), waits until it is warm and idle in upa-master, and exits as the restart onto the new engine makes it.
// The tmux server, and Claude Code in it, live on. Env from the test (UPA_HOME, UPA_PORT, UPA_TMUX_SOCKET,
// UPA_CLAUDE_BIN …).
process.env.UPA_MASTER_HARNESS = 'claude';
const { store } = await import('../../server/store.ts');
store.load();
store.update((s) => (s.masterHarness = 'claude'));
const { loadTools } = await import('../../server/tools.ts');
loadTools();
const master = await import('../../server/master.ts');
const { createServer } = await import('../../server/http.ts');
const { hasSession } = await import('../../server/tmux.ts');

const http = createServer();
await new Promise<void>((r) => http.listen(Number(process.env.UPA_PORT), '127.0.0.1', r));
master.startMaster();
store.postChat('user', 'hello Claude');
store.postChat('assistant', 'Hello.');
const end = Date.now() + 30_000;
while (Date.now() < end) {
  if ((await hasSession('upa-master')) && (await master.masterView()).status === 'idle') break;
  await new Promise((r) => setTimeout(r, 200));
}
if ((await master.masterView()).status !== 'idle') {
  console.error('old backend: Claude Code never came up idle');
  process.exit(2);
}
store.flush();
console.log('old backend: Claude Code is idle in upa-master; restarting onto the new engine');
process.exit(0);
