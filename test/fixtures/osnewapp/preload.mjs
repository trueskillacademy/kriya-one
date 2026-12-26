// Loaded before a throwaway Kriya One (test/osnewapp-kriya.test.ts): puts "Add New App" on the panel's address, as the OS
// view's server does, and an engine that builds a small Kriya app. Nothing of Kriya itself is changed.
import fs from 'node:fs';
import module from 'node:module';
import path from 'node:path';

if (process.argv[1]?.endsWith(path.join('server', 'main.ts'))) {
  const home = process.env.UPA_HOME;
  const bin = path.join(home, 'fake-claude.mjs');
  // The stand-in of Kriya Universe's tests, but its ordinary worker does what the brief asks for.
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'fake-claude-universe.mjs'), 'utf8');
  const work = `if (tools.includes('finish')) {
      const dir = process.cwd(), slug = path.basename(dir);
      await call('progress', { text: '1/4 One list is enough' });
      fs.writeFileSync('manifest.json', JSON.stringify({ slug, name: 'Packing list', description: 'What goes in the box.', summary: 'What goes in the box.', app: { start: 'start.mjs' }, secrets: [], workers: false }));
      fs.writeFileSync('index.html', '<!doctype html><meta charset="utf-8"><title>Packing list</title><h1>Packing list</h1><form><input aria-label="Item"><button>Add</button></form><ul></ul><script src="app.js"></script>');
      fs.writeFileSync('app.js', "const show = async () => { const l = await (await fetch('api/items')).json(); document.querySelector('ul').replaceChildren(...l.map((t) => Object.assign(document.createElement('li'), { textContent: t }))); }; document.querySelector('form').onsubmit = async (e) => { e.preventDefault(); await fetch('api/items', { method: 'POST', body: document.querySelector('input').value }); show(); }; show();");
      fs.writeFileSync('start.mjs', "import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; const d = path.join(process.env.UPA_TOOL_DIR ?? '.', 'state'); fs.mkdirSync(d, { recursive: true }); const f = path.join(d, 'items.json'); const get = () => fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : []; http.createServer(async (q, r) => { if (q.url.endsWith('api/items')) { if (q.method === 'POST') { let b = ''; for await (const c of q) b += c; fs.writeFileSync(f, JSON.stringify([...get(), b])); } return r.end(JSON.stringify(get())); } const js = q.url.endsWith('app.js'); r.setHeader('content-type', js ? 'text/javascript' : 'text/html'); r.end(fs.readFileSync(new URL(js ? 'app.js' : 'index.html', import.meta.url))); }).listen(Number(process.env.PORT), '127.0.0.1');");
      await call('progress', { text: '3/4 Everything is built' });
      await call('finish', { status: 'done', summary: 'The packing list works.', verification: 'Opened and saved an item.' });
      return 'Done.';
      `;
  const made = src.replace("if (tools.includes('finish')) {", () => work);
  if (made === src) throw new Error('the stand-in engine changed');
  fs.writeFileSync(bin, made, { mode: 0o755 });
  const cfg = path.join(home, 'claude');
  fs.mkdirSync(cfg, { recursive: true });
  fs.writeFileSync(path.join(cfg, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'made-up-for-a-test' } }));
  Object.assign(process.env, { UPA_CLAUDE_BIN: bin, CLAUDE_CONFIG_DIR: cfg });
  delete process.env.UPA_NO_AGENTS;
  delete process.env.NODE_OPTIONS;
  const at = "if (side === 'panel' && !entered && one.isOne() && (await universe.publicRoute(";
  module.registerHooks({
    load(url, ctx, next) {
      const r = next(url, ctx);
      if (!url.endsWith('/server/http.ts')) return r;
      const s = String(r.source);
      if (!s.includes(at)) throw new Error('http.ts changed');
      return { ...r, source: s.replace(at, () => `if (side === 'panel' && !entered && one.isOne() && p.startsWith('/api/os/newapp/')) return void (await (await import('./osnewapp.ts')).route(req, res, url, { owner: canvasOrigin.cookieAllowed(req) && authed(req), panel: panelAuth.fromPanel(req) }, json, readJson));\n  ${at}`) };
    },
  });
}
