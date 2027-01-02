// A release folder on this machine: node channel.mjs <folder> <port>
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
const [dir, port] = process.argv.slice(2);
http.createServer((q, s) => {
  const f = path.join(dir, path.basename(new URL(q.url, 'http://x').pathname));
  if (!fs.existsSync(f)) return s.writeHead(404).end();
  const size = fs.statSync(f).size;
  const [, a, b] = q.headers.range?.match(/^bytes=(\d+)-(\d*)$/) ?? [];
  const from = Number(a ?? 0), to = b ? Math.min(Number(b), size - 1) : size - 1;
  s.writeHead(a ? 206 : 200, { 'content-type': f.endsWith('.ps1') ? 'text/plain' : 'application/octet-stream', 'content-length': to - from + 1, ...(a ? { 'content-range': `bytes ${from}-${to}/${size}` } : {}) });
  fs.createReadStream(f, { start: from, end: to }).pipe(s);
}).listen(Number(port), '127.0.0.1');
