// The master loop in a process of its own, for the restart tests of sendnow-restart.test.ts: it can be killed like a server.
// Lines on stdin: `say <text>` (a message from the user), `say-and-die <text>` (the server ends in the same moment).
import { createInterface } from 'node:readline';

const { store } = await import('../../server/store.ts');
store.load();
(await import('../../server/tools.ts')).loadTools();
const { enqueue } = await import('../../server/inbox.ts');
const master = await import('../../server/master.ts');
master.startMaster();
createInterface({ input: process.stdin }).on('line', (l) => {
  const [, how, text] = l.match(/^(say|say-and-die) (.*)$/) ?? [];
  if (!text) return;
  enqueue('you', text, { chat: store.postChat('user', text).id });
  if (how === 'say-and-die') process.kill(process.pid, 'SIGKILL');
});
setInterval(() => console.log(JSON.stringify({ takes: master.masterSession.takes, busy: master.masterSession.isBusy, inbox: store.state.inbox.length, chat: store.chatMessages(50).map((m) => [m.role, m.text, m.meta?.sent ?? null]) })), 100);
