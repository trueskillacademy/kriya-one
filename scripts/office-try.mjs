#!/usr/bin/env node
// Document and Presentation on their own, to try them before the OS view's desk is there. Only this computer can reach it.
//   node scripts/office-try.mjs <folder> [file.docx|file.pptx] [--port 19830]
// Opens and saves the .docx and .pptx files directly in that folder. The first copy of a file is kept in
// <folder>/.office-first/ before the first save.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.svg': 'image/svg+xml', '.wasm': 'application/wasm' };
const stampOf = (b) => crypto.createHash('sha256').update(b).digest('hex').slice(0, 32);

export function serve(folder, port = 0) {
  const root = fs.realpathSync(folder);
  const inFolder = (name) => {
    const f = path.join(root, path.basename(String(name)));
    if (!/\.(docx|pptx)$/i.test(f)) throw Object.assign(new Error('Document opens .docx files, Presentation .pptx files'), { code: 'kind' });
    if (fs.existsSync(f) && fs.lstatSync(f).isSymbolicLink()) throw Object.assign(new Error('This is a link to another file'), { code: 'kind' });
    return f;
  };
  const firstOf = (f) => path.join(root, '.office-first', path.basename(f));
  const answer = (res, status, meta, bytes = '') => res.writeHead(status, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'x-universe-meta': encodeURIComponent(JSON.stringify(meta)) }).end(bytes);
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://local');
    const host = String(req.headers.host ?? '').split(':')[0];
    if (host !== '127.0.0.1' && host !== 'localhost') return res.writeHead(403).end(); // another site's name on this address
    try {
      const what = url.pathname.match(/^\/try\/files\/(read|write|create|first)$/)?.[1];
      if (what) {
        const post = what === 'write' || what === 'create';
        if (post !== (req.method === 'POST') || (post && req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) return res.writeHead(405).end();
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const body = Buffer.concat(chunks);
        if (what === 'create') {
          const base = path.basename(url.searchParams.get('name') ?? '').replace(/[^\p{L}\p{N}_.() -]/gu, '_') || 'file';
          if (!/\.(docx|pptx|pdf)$/i.test(base)) throw new Error('not a kind Document or Presentation makes');
          const { name: stem, ext } = path.parse(base);
          for (let n = 1; ; n++) {
            const f = path.join(root, n === 1 ? base : `${stem} (${n})${ext}`);
            try {
              fs.writeFileSync(f, body, { flag: 'wx' });
              return answer(res, 200, { path: f, name: path.basename(f), stamp: stampOf(body) });
            } catch (e) {
              if (e.code !== 'EEXIST') throw e;
            }
          }
        }
        const f = inFolder(url.searchParams.get('path'));
        if (what === 'read' || what === 'first') {
          const from = what === 'first' && fs.existsSync(firstOf(f)) ? firstOf(f) : f;
          const b = fs.readFileSync(from);
          return answer(res, 200, { path: f, name: path.basename(f), stamp: stampOf(fs.readFileSync(f)), first: fs.existsSync(firstOf(f)) }, b);
        }
        const now = fs.readFileSync(f);
        if (stampOf(now) !== url.searchParams.get('stamp')) return answer(res, 409, { error: 'The file was changed by another program', code: 'changed' });
        fs.mkdirSync(path.dirname(firstOf(f)), { recursive: true });
        if (!fs.existsSync(firstOf(f))) fs.writeFileSync(firstOf(f), now, { flag: 'wx' });
        const tmp = `${f}.${process.pid}.part`;
        fs.writeFileSync(tmp, body);
        fs.renameSync(tmp, f);
        return answer(res, 200, { path: f, stamp: stampOf(body) });
      }
      const f = path.join(WEB, path.normalize(url.pathname === '/' ? '/universe/apps/document/try.html' : url.pathname));
      if (!f.startsWith(WEB + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) return res.writeHead(404).end();
      const head = {
        'content-type': TYPES[path.extname(f)] ?? 'application/octet-stream', 'cache-control': 'no-store', vary: 'accept-encoding',
        'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data: blob:; worker-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'none'",
      };
      let b = fs.readFileSync(f);
      if (/gzip/.test(req.headers['accept-encoding'] ?? '') && /\.(js|css|html|json)$/.test(f)) {
        b = zlib.gzipSync(b);
        head['content-encoding'] = 'gzip';
      }
      res.writeHead(200, head).end(b);
    } catch (e) {
      answer(res, e.code === 'ENOENT' ? 404 : 400, { error: e.code === 'ENOENT' ? 'There is no such file here' : e.message, code: e.code });
    }
  });
  return new Promise((r, no) => server.once('error', no).listen(port, '127.0.0.1', () => r({ server, port: server.address().port })));
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const i = args.indexOf('--port');
  const port = i >= 0 ? Number(args.splice(i, 2)[1]) : 19830;
  const [folder, file] = args;
  if (!folder) (console.error('node scripts/office-try.mjs <folder> [file.docx|file.pptx] [--port 19830]'), process.exit(2));
  const got = await serve(folder, port).catch((e) => (e.code === 'EADDRINUSE' ? serve(folder, 0) : Promise.reject(e))); // taken: any free one
  const app = /\.pptx$/i.test(file ?? '') ? 'presentation' : 'document';
  console.log(`Office: http://127.0.0.1:${got.port}/universe/apps/document/try.html?app=${app}${file ? `&file=${encodeURIComponent(path.basename(file))}` : ''}`);
}
