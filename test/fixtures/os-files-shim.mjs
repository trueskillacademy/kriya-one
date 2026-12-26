// Test only (node --import): stands in for server/os.ts (the desk stream's dispatcher) until the join, so the panels'
// browser tests reach server/osfiles.ts inside a whole Kriya One. Like the real dispatcher it answers only a request
// that carries the panel's token (server/panelauth.ts) and comes from the panel's own origin; everything else goes on
// to Kriya untouched. The modules are Kriya's own instances (the same URLs main.ts imports).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

// OS_TEST_TOOLS: tools of the tests' own (test/fixtures/os-tools), copied into the user tools folder before Kriya starts.
if (process.env.OS_TEST_TOOLS && process.env.UPA_HOME) fs.cpSync(process.env.OS_TEST_TOOLS, path.join(process.env.UPA_HOME, 'tools'), { recursive: true });

const server = new URL('../../server/', import.meta.url);
const make = http.createServer;
http.createServer = function (...args) {
  const srv = make.apply(this, args);
  const emit = srv.emit;
  srv.emit = function (ev, req, res, ...rest) {
    if (ev === 'request' && typeof req.url === 'string' && req.url.startsWith('/api/os/files/')) {
      void handle(req, res);
      return true;
    }
    return emit.call(this, ev, req, res, ...rest);
  };
  return srv;
};

async function handle(req, res) {
  const json = (r, status, body) => void r.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));
  try {
    const [auth, files] = await Promise.all([import(new URL('panelauth.ts', server).href), import(new URL('osfiles.ts', server).href)]);
    const origin = req.headers.origin;
    if (!auth.fromPanel(req) || (origin && new URL(origin).host !== req.headers.host)) return json(res, 403, { error: 'Not from the panel.', code: 'panel' });
    const readJson = (r, limit = 65536) => new Promise((ok, no) => {
      let b = '';
      r.on('data', (c) => ((b += c), b.length > limit && no(new Error('too big'))));
      r.on('end', () => {
        try {
          ok(b ? JSON.parse(b) : {});
        } catch (e) {
          no(e);
        }
      });
    });
    await files.route(req, res, new URL(req.url, 'http://local'), null, json, readJson);
  } catch (e) {
    if (!res.headersSent) json(res, 500, { error: String(e?.message ?? e), code: 'failed' });
  }
}
