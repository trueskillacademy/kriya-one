// A day and a setting for it, in state/settings.json: what the pages of apploop-browser.test.ts read and write.
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const dir = join(process.env.UPA_TOOL_DIR || here, 'state');
const file = join(dir, 'settings.json');
mkdirSync(dir, { recursive: true });
const read = () => { try { return readFileSync(file, 'utf8'); } catch { return '{"day":0}'; } };
createServer(async (req, res) => {
  const send = (type, out) => (res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }), res.end(out));
  if (new URL(req.url, 'http://x').pathname === '/api/settings') {
    if (req.method === 'POST') {
      let raw = '';
      for await (const c of req) raw += c;
      writeFileSync(`${file}.tmp`, JSON.stringify(JSON.parse(raw)));
      renameSync(`${file}.tmp`, file);
    }
    return send('application/json', read());
  }
  send('text/html; charset=utf-8', readFileSync(join(here, 'index.html')));
}).listen(Number(process.env.PORT), '127.0.0.1');
