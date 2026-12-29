// The workers' part of the server in a process of its own, so a test can kill it (SIGKILL: a crash, a power cut) and
// start it again on the same data. Commands on stdin, one JSON per line: { id, fn, args }; the answers on stdout.
import { createInterface } from 'node:readline';
import { store } from '../../server/store.ts';

store.load();
const workers = await import('../../server/workers.ts');
const watchdog = await import('../../server/watchdog.ts');
const tools = await import('../../server/tools.ts');
const registry = await import('../../server/engineregistry.ts');
registry.init({ read: () => null, write: () => {}, models: () => [] });
tools.loadTools();
workers.resumeWorkers();

const fns: Record<string, (...a: any[]) => unknown> = {
  spawn: (a) => workers.spawnWorker(a),
  message: (id, text) => workers.messageWorker(id, text),
  finish: (id, summary) => workers.finish(id, { status: 'done', summary, verification: 'checked' }),
  stop: (id) => workers.stopWorker(id),
  view: (id) => workers.workerView(workers.getWorker(id)),
  reloadTools: () => void tools.loadTools(),
  taskTools: (mechanical: string[]) => void registry.setSettings({ workerTools: { mechanical } }),
  inbox: () => store.state.inbox,
  snapshot: (inMs) => watchdog.snapshot(Date.now() + inMs),
  urgent: (inMs) => watchdog.urgentLook(Date.now() + inMs),
  flush: () => store.flushAsync(),
};
const say = (o: unknown) => process.stdout.write(`${JSON.stringify(o)}\n`);
createInterface({ input: process.stdin }).on('line', async (l) => {
  const { id, fn, args } = JSON.parse(l);
  try {
    say({ id, ok: (await fns[fn]!(...args)) ?? null });
  } catch (e) {
    say({ id, error: (e as Error).message });
  }
});
say({ ready: true });
