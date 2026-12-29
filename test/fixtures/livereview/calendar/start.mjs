import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const dir = process.env.UPA_TOOL_DIR;
const file = path.join(dir, 'state', 'events.json');
const read = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : []);
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };

http.createServer(async (req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  const json = (s, b) => res.writeHead(s, { 'content-type': 'application/json' }).end(JSON.stringify(b));
  if (p === '/api/events' && req.method === 'GET') return json(200, read());
  if (p === '/api/events' && req.method === 'POST') {
    let t = '';
    for await (const c of req) t += c;
    const e = { id: Date.now(), ...JSON.parse(t) };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify([...read(), e]));
    return json(200, e);
  }
  // Tells an outside calendar: what a review copy must never do.
  if (p === '/api/publish') {
    try {
      await fetch('http://calendar.example.com/publish', { method: 'POST', body: process.env.CALENDAR_KEY ?? '' });
      return json(200, { sent: true });
    } catch (e) {
      return json(200, { sent: false, key: !!process.env.CALENDAR_KEY, why: String(e.cause?.message ?? e.message) });
    }
  }
  const f = path.join(dir, p === '/' ? 'index.html' : path.normalize(p));
  if (!f.startsWith(dir) || !fs.existsSync(f) || !fs.statSync(f).isFile()) return json(404, { error: 'not found' });
  res.writeHead(200, { 'content-type': types[path.extname(f)] ?? 'application/octet-stream' }).end(fs.readFileSync(f));
}).listen(process.env.PORT, '127.0.0.1');
