// Loaded before a throwaway Kriya One (test/osnewapp-kriya.test.ts): an engine that builds a small Kriya app. Nothing of Kriya itself is changed.
import fs from 'node:fs';
import path from 'node:path';

if (process.argv[1]?.endsWith(path.join('server', 'main.ts'))) {
  const home = process.env.UPA_HOME;
  const bin = path.join(home, 'fake-claude.mjs');
  // The stand-in of the OS view's tests, but its ordinary worker does what the brief asks for.
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'fake-claude-universe.mjs'), 'utf8');
  // Its first try forgets that an app has to be live both ways: Kriya sends it back, and the second has it.
  const work = `if (tools.includes('finish')) {
      const dir = process.cwd(), slug = path.basename(dir), again = fs.existsSync('index.html');
      // The app is finished: this worker is asked for another icon.
      if (again && fs.readFileSync('app.js', 'utf8').includes('UPA.onData')) {
        fs.writeFileSync('icon.svg', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="t" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FF9D6C"/><stop offset="1" stop-color="#C2371B"/></linearGradient></defs><rect width="64" height="64" fill="url(#t)"/><path d="M13 27h38l-4 23H17z" fill="#ffffff"/><path d="M22 27a10 11 0 0 1 20 0" fill="none" stroke="#ffffff" stroke-width="5"/><path d="M24 38l6 6 11-11" fill="none" stroke="#C2371B" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>');
        await call('finish', { status: 'done', summary: 'A basket with a tick.', verification: 'Looked at it.' });
        return 'Done.';
      }
      await call('progress', { text: '1/4 One list is enough' });
      fs.writeFileSync('manifest.json', JSON.stringify({ slug, name: 'Packing list', description: 'What goes in the box.', summary: 'What goes in the box.', app: { start: 'start.mjs' }, secrets: [], workers: false }));
      fs.writeFileSync('index.html', '<!doctype html><meta charset="utf-8"><title>Packing list</title><h1>Packing list</h1><form><input aria-label="Item"><button>Add</button></form><ul></ul><script src="app.js"></script>');
      fs.writeFileSync('app.js', "const show = async () => { const l = await (await fetch('api/items')).json(); document.querySelector('ul').replaceChildren(...l.map((t) => Object.assign(document.createElement('li'), { textContent: t }))); }; document.querySelector('form').onsubmit = async (e) => { e.preventDefault(); await fetch('api/items', { method: 'POST', body: document.querySelector('input').value }); show(); }; show();" + (again ? " UPA.onData(show); const f = document.querySelector('input'); UPA.onState((s) => { f.value = s.item ?? f.value; }); UPA.setState({ item: '' });" : ''));
      fs.writeFileSync('start.mjs', "import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; const d = path.join(process.env.UPA_TOOL_DIR ?? '.', 'state'); fs.mkdirSync(d, { recursive: true }); const f = path.join(d, 'items.json'); const get = () => fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : []; http.createServer(async (q, r) => { if (q.url.endsWith('api/items')) { if (q.method === 'POST') { let b = ''; for await (const c of q) b += c; fs.writeFileSync(f, JSON.stringify([...get(), b])); } return r.end(JSON.stringify(get())); } const js = q.url.endsWith('app.js'); r.setHeader('content-type', js ? 'text/javascript' : 'text/html'); r.end(fs.readFileSync(new URL(js ? 'app.js' : 'index.html', import.meta.url))); }).listen(Number(process.env.PORT), '127.0.0.1');");
      await call('progress', { text: '3/4 Everything is built' });
      await call('finish', { status: 'done', summary: 'The packing list works.', verification: 'Opened and saved an item.' });
      return 'Done.';
      `;
  const made = src.replace("if (tools.includes('finish')) {", () => work);
  if (made === src) throw new Error('the stand-in engine changed');
  // With the guard on (NEWAPP_GUARD=bwrap) an engine sees only its own places: this one needs a Node there.
  const guarded = process.env.KRIYA_NATIVE_GUARD !== 'unguarded';
  if (guarded) fs.copyFileSync(process.execPath, path.join(home, 'node'));
  fs.writeFileSync(bin, guarded ? made.replace(/^#!.*/, `#!${path.join(home, 'node')}`) : made, { mode: 0o755 });
  const cfg = path.join(home, 'claude');
  fs.mkdirSync(cfg, { recursive: true });
  fs.writeFileSync(path.join(cfg, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'made-up-for-a-test' } }));
  Object.assign(process.env, { UPA_CLAUDE_BIN: bin, CLAUDE_CONFIG_DIR: cfg });
  delete process.env.UPA_NO_AGENTS;
  delete process.env.NODE_OPTIONS;
}
