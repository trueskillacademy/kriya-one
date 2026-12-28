import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// canvas_show tells the open pages what it has just shown (the OS view brings its Whiteboard to the front with it).
test('the canvas event names the page shown, its version, and whether it goes to the front', async () => {
  process.env.UPA_HOME = tmpDir('canvas-shown-');
  const [{ bus }, canvas, { store }] = await Promise.all([import('../server/bus.ts'), import('../server/canvas.ts'), import('../server/store.ts')]);
  store.load();
  const heard: any[] = [];
  bus.on('event', (e: any) => e.type === 'canvas' && heard.push(e.shown ?? null));
  const { item_id: id } = canvas.showPage({ title: 'Plan', html: '<p>1' });
  canvas.showPage({ title: 'Plan', item_id: id, html: '<p>2', focus: false });
  canvas.showPage({ title: 'Built', html: '<p>3', focus: false, quiet: true });
  canvas.closeItem(id);
  assert.deepEqual(heard, [{ id, n: 1, front: true }, { id, n: 2, front: false }, null, null]);
});
