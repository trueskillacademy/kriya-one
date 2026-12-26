// A small list app made the way "Add New App" makes them: plain Node, its data in state/items.json, read at each call.
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const dir = join(process.env.UPA_TOOL_DIR || here, 'state');
const file = join(dir, 'items.json');
mkdirSync(dir, { recursive: true });
const load = () => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return []; } };
const save = (l) => (writeFileSync(`${file}.tmp`, JSON.stringify(l)), renameSync(`${file}.tmp`, file), l);
createServer(async (req, res) => {
  const send = (type, out) => (res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }), res.end(out));
  const p = new URL(req.url, 'http://x').pathname;
  if (p === '/api/items' && req.method === 'POST') {
    let raw = '';
    for await (const c of req) raw += c;
    return send('application/json', JSON.stringify(save([...load(), { text: JSON.parse(raw).text }])));
  }
  if (p === '/api/items') return send('application/json', JSON.stringify(load()));
  send('text/html; charset=utf-8', readFileSync(join(here, 'index.html')));
}).listen(Number(process.env.PORT), '127.0.0.1');
