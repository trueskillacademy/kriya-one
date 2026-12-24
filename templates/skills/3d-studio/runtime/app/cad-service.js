import { fetchPacked } from './pack.js';
let core = null, design = null, model = null, modelKey = '';
export async function handle(msg, post) {
  const { id, type } = msg;
  try {
    if (!core) {
      const [c, wasm, d] = await Promise.all([import('./cad.js'), fetchPacked(new URL('../vendor/occt.wasm.br', import.meta.url), { keep: msg.engine.key, onBytes: (got, total) => post({ type: 'progress', got, total: total || msg.engine.bytes }) }), import('../model.js')]);
      post({ type: 'progress', got: 1, total: 1 }); await c.loadEngine(wasm); core = c; design = d;
    }
    const key = JSON.stringify(msg.params), t = performance.now();
    if (key !== modelKey) { model = core.buildModel(design, msg.params); modelKey = key; }
    if (type === 'build') {
      const meshes = core.meshModel(model).map(m => Object.fromEntries(Object.entries(m).map(([k, a]) => [k, a.slice()]))), move = meshes.flatMap(m => [m.positions.buffer, m.normals.buffer, m.index.buffer, m.lines.buffer, m.starts.buffer]);
      const d = core.describe(model);
      post({ id, params: model.params, facts: d.facts, findings: d.findings, extras: d.extras, meshes, parts: d.parts, ms: Math.round(performance.now() - t), heap: core.heapMB() }, [...new Set(move)]);
    } else if (type === 'export') { const bytes = await core.exportFile(model, msg.kind, msg.ids, msg.title); post({ id, bytes, ms: Math.round(performance.now() - t) }, [bytes.buffer]); }
  } catch (e) {
    modelKey = '';
    post({ id, error: typeof e === 'number' || !e?.message || /WebAssembly|CppException/.test(e?.name || '') ? 'This shape does not work out with these values. Try a smaller change.' : e.message });
  }
}
