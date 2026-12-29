// Runs inside the box of a review copy (livereviewbox.ts), which has no network but its own: starts the copy's server,
// lets Kriya in through a Unix socket once the server listens, and writes down what the copy tried to reach outside.
//   node livereviewbox-run.mjs <socket> <program> <script>
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { note } from './livereviewbox-hold.mjs';

const [sock, program, script] = process.argv.slice(2);
const port = Number(process.env.PORT);

// Programs that ask for a proxy (curl, Python, git) come here; Node's own calls are caught in livereviewbox-hold.mjs.
const no = http.createServer((q, r) => {
  note(q.headers.host ?? q.url);
  r.writeHead(403, { 'content-type': 'text/plain' }).end('Held back: this is a review copy.');
});
no.on('connect', (q, s) => (note(q.url), s.end('HTTP/1.1 403 Held back\r\n\r\n')));
no.on('clientError', (_e, s) => s.destroy());
await new Promise((ok) => no.listen(0, '127.0.0.1', ok)).catch(() => {});
const proxy = no.address() ? `http://127.0.0.1:${no.address().port}` : '';
const names = proxy ? Object.fromEntries(['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY'].flatMap((n) => [[n, proxy], [n.toLowerCase(), proxy]])) : {};

const hold = pathToFileURL(path.join(import.meta.dirname, 'livereviewbox-hold.mjs')).href;
const app = spawn(program, [script], { stdio: 'inherit', cwd: path.dirname(script), env: { ...process.env, ...names, NO_PROXY: 'localhost,127.0.0.1,::1', no_proxy: 'localhost,127.0.0.1,::1', NODE_OPTIONS: `--import ${hold}` } });
app.on('exit', (code) => process.exit(code ?? 1));
app.on('error', (e) => (console.error(e.message), process.exit(1)));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => app.kill(s));

const there = () => new Promise((ok) => {
  const c = net.connect(port, '127.0.0.1', () => (c.end(), ok(true)));
  c.on('error', () => ok(false));
});
while (!(await there())) await new Promise((r) => setTimeout(r, 25));
fs.rmSync(sock, { force: true }); // left by a start before this one
net.createServer((a) => {
  const b = net.connect(port, '127.0.0.1');
  a.pipe(b).pipe(a);
  for (const [x, y] of [[a, b], [b, a]]) x.on('error', () => y.destroy()).on('close', () => y.destroy());
}).listen(sock);
