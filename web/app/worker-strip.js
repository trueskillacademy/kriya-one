// NAT-WSTRIP1: Classic's worker strip, docked above the composer in the chat column. The strip itself is
// worker-strip-view.js, which the OS view has too; here is what Classic gives it: its state, and where a click leads.
import { setView } from '/ui/app/canvas.js';
import { reveal } from '/ui/app/layout.js';
import { registerPainter } from '/ui/app/render.js';
import { S } from '/ui/app/state.js';
import { workerStrip } from '/ui/app/worker-strip-view.js';
import { openWorker } from '/ui/app/workers.js';

const strip = workerStrip({
  root: document,
  source: () => ({ workers: S.workers, hostWorkers: S.hostWorkers }),
  selected: (item) => S.view === 'workers' && S.selectedWorker === item.id,
  open: ({ id }) => (openWorker(id), reveal('canvas')),
  openAll: () => (setView('workers'), reveal('canvas')),
});
export const renderWorkerStrip = strip.draw;

registerPainter('workerStrip', renderWorkerStrip);
