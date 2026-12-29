// Kriya for the browser test of Live review: the whole of it, with a stand-in for the AI (livereview-worker.ts) and without
// the wall around the copy, which not every computer can have (it is tested by itself: livereview-box.test.ts).
import { standIn } from './livereview-worker.ts';

if (process.env.LR_NO_BOX !== '1') process.env.KRIYA_NATIVE_GUARD = 'unguarded';
const box = await import('../server/livereviewbox.ts');
const lr = await import('../server/livereview.ts');
box._test.open = process.env.LR_NO_BOX !== '1';
const real = !!process.env.LR_REAL_AI; // the real worker (scripts/livereview-proof.mjs has the wall too)
if (!real) {
  lr._setDeps({
    session: () => standIn(() => [...lr._all.values()].find((r) => r.waiting) ?? null),
    pick: async (b) => ({ engine: b.engine, model: b.model, effort: b.effort, auto: false, run: b.model, service: '' }) as any,
    engines: async () => [{ id: 'claude', label: 'Claude', available: true, signedIn: true, models: [{ id: 'opus', label: 'Opus 5.6' }], efforts: ['low', 'medium'] }, { id: 'codex', label: 'Codex', available: true, signedIn: true, models: [{ id: 'x', label: 'X' }], efforts: [] }] as any,
  });
}
await import('../server/main.ts');
