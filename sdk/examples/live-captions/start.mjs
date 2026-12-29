#!/usr/bin/env node
// Kriya OS-view tool backend for Live Captions (follows Kriya's app.start convention on 127.0.0.1:$PORT).
// Holds the Kriya SDK client and private 0600 config in state/ (or $APP_DATA); never sends the key to the page.

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCaptionsCore } from './lib/core.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.join(HERE, 'web');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

function tokenOk(expected, actual) {
  if (!expected) return true;
  const a = Buffer.from(String(expected));
  const b = Buffer.from(String(actual ?? ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function safeStaticPath(pathname) {
  let rel = decodeURIComponent(pathname || '/');
  if (rel === '/' || rel === '') rel = '/index.html';
  rel = rel.replace(/^\/+/, '');
  const full = path.resolve(WEB_DIR, rel);
  if (full !== WEB_DIR && !full.startsWith(WEB_DIR + path.sep)) return null;
  return full;
}

function readBytes(req, limit = MAX_AUDIO_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > limit) {
        reject(Object.assign(new Error('Request too large.'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req, limit = 64 * 1024) {
  const buf = await readBytes(req, limit);
  if (!buf.length) return {};
  return JSON.parse(buf.toString('utf8'));
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

export async function createLiveCaptionsServer({
  port = Number(process.env.PORT) || 0,
  host = '127.0.0.1',
  stateDir = process.env.APP_DATA || path.join(process.env.UPA_TOOL_DIR || HERE, 'state'),
  toolToken = process.env.KRIYA_TOOL_TOKEN || '',
  kriyaUrl = process.env.UPA_API || '', // as a tool, Kriya says where it is: only the key is left to paste
  fetch: customFetch,
  WebSocket: customWs,
  reconnect = true,
} = {}) {
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const configFile = path.join(stateDir, 'config.json');
  const notesDir = path.join(stateDir, 'notes');

  const core = createCaptionsCore({
    configFile,
    notesDir,
    captionsFile: path.join(stateDir, 'captions.json'),
    suggestedUrl: kriyaUrl,
    fetch: customFetch,
    WebSocket: customWs,
    reconnect,
  });

  const streams = new Set();
  const unsubscribe = core.subscribe((ev) => {
    const line = JSON.stringify(ev) + '\n';
    for (const res of [...streams]) {
      if (res.writableEnded || res.destroyed) {
        streams.delete(res);
      } else {
        res.write(line);
      }
    }
  });

  const server = http.createServer(async (req, res) => {
    if (!tokenOk(toolToken, req.headers['x-kriya-tool-token'])) {
      return sendJson(res, 401, { error: 'Unauthorized tool request.' });
    }

    const url = new URL(req.url, `http://${host}`);
    const p = url.pathname;

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
        'access-control-allow-headers': 'content-type',
      });
      return res.end();
    }

    try {
      if (req.method === 'GET' && p === '/api/state') {
        return sendJson(res, 200, core.getPublicState());
      }

      if (req.method === 'POST' && p === '/api/config') {
        const body = await readJson(req, 16 * 1024);
        const out = await core.saveConfig({ url: body.url, key: body.key });
        return sendJson(res, 200, out);
      }

      if (req.method === 'DELETE' && p === '/api/config') {
        return sendJson(res, 200, core.resetConfig());
      }

      if (req.method === 'GET' && p === '/api/engines') {
        return sendJson(res, 200, await core.engines());
      }

      if (req.method === 'PUT' && p === '/api/engines/last') {
        const body = await readJson(req, 16 * 1024);
        return sendJson(res, 200, await core.saveLastEngine(body));
      }

      if (req.method === 'POST' && p === '/api/worker/start') {
        const body = await readJson(req, 16 * 1024);
        return sendJson(res, 200, await core.startWorker(body));
      }

      if (req.method === 'POST' && p === '/api/worker/stop') {
        return sendJson(res, 200, await core.stopWorker());
      }

      if (req.method === 'POST' && p === '/api/listen') {
        const wav = await readBytes(req, MAX_AUDIO_BYTES);
        const lang = url.searchParams.get('lang') || 'en';
        const phraseEndedAt = Number(url.searchParams.get('endedAt')) || Date.now();
        const { seq, id } = core.submitAudio(wav, { lang, phraseEndedAt });
        return sendJson(res, 200, { ok: true, seq, id });
      }

      if (req.method === 'POST' && p === '/api/text') {
        const body = await readJson(req, 32 * 1024);
        const { seq, id } = core.submitText(body.text);
        return sendJson(res, 200, { ok: true, seq, id });
      }

      if (req.method === 'GET' && p === '/api/notes') {
        return sendJson(res, 200, { notes: core.listNotes() });
      }

      if (req.method === 'GET' && p === '/api/events') {
        res.writeHead(200, {
          'content-type': 'application/x-ndjson; charset=utf-8',
          'cache-control': 'no-store',
          'x-accel-buffering': 'no',
        });
        streams.add(res);
        res.write(JSON.stringify({ type: 'state', state: core.getPublicState() }) + '\n');
        const ping = setInterval(() => {
          if (!res.writableEnded && !res.destroyed) res.write('\n');
        }, 25_000);
        ping.unref?.();
        req.on('close', () => {
          clearInterval(ping);
          streams.delete(res);
        });
        return;
      }

      if (req.method === 'GET' || req.method === 'HEAD') {
        const file = safeStaticPath(p);
        if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
          res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
          return res.end('Not found');
        }
        const ext = path.extname(file).toLowerCase();
        const headers = {
          'content-type': MIME[ext] || 'application/octet-stream',
          'cache-control': ext === '.woff2' ? 'public, max-age=86400' : 'no-store',
        };
        res.writeHead(200, headers);
        if (req.method === 'HEAD') return res.end();
        return fs.createReadStream(file).pipe(res);
      }

      return sendJson(res, 404, { error: 'Not found.' });
    } catch (err) {
      return sendJson(res, err?.status || 400, {
        error: { code: err?.code || 'bad_request', message: err?.message || 'Request failed.' },
      });
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });
  const addr = server.address();
  const baseUrl = `http://${host}:${addr.port}`;

  return {
    url: baseUrl,
    port: addr.port,
    core,
    stateDir,
    configFile,
    notesDir,
    async close() {
      unsubscribe();
      core.dispose();
      for (const r of [...streams]) r.end();
      streams.clear();
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

const isMain = () => {
  if (!process.argv[1]) return false;
  try {
    const a = fs.realpathSync(process.argv[1]);
    const b = fs.realpathSync(fileURLToPath(import.meta.url));
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
};

// Kriya ends its apps with SIGTERM: what was said last is kept too.
if (isMain()) {
  const srv = await createLiveCaptionsServer();
  console.log(`live-captions app listening on ${srv.url}`);
  for (const s of ['SIGTERM', 'SIGINT']) process.once(s, () => (srv.core.dispose(), process.exit(0)));
}
