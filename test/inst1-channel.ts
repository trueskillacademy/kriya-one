// NAT-INST1 test helper: a release channel served over real HTTPS on this computer (a self-signed certificate for
// 127.0.0.1 and localhost; curl trusts it through CURL_CA_BUNDLE). /ch/<file> serves <dir>/<file> with Range support,
// /same/<file> redirects on the same host, /other/<file> redirects to another host name (localhost).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { freePort } from './harness.ts';

export type Req = { url: string; range: string };
export function makeCert(dir: string) {
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  const r = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost', '-keyout', key, '-out', cert], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert), certFile: cert };
}

/** Serves <dir>/<file> at /ch/<file> (with Range), /same/<file> → 302 /ch/<file>, /other/<file> → 302 https://localhost. */
export async function channel(dir: string, tls: ReturnType<typeof makeCert>) {
  const port = await freePort(1);
  const reqs: Req[] = [];
  const srv = https.createServer({ key: tls.key, cert: tls.cert }, (q, r) => {
    const u = String(q.url);
    reqs.push({ url: u, range: String(q.headers.range || '') });
    const m = u.match(/^\/(ch|same|other)\/([^?]+)$/);
    if (!m) return void (r.writeHead(404), r.end());
    if (m[1] === 'same') return void (r.writeHead(302, { location: `/ch/${m[2]}` }), r.end());
    if (m[1] === 'other') return void (r.writeHead(302, { location: `https://localhost:${port}/ch/${m[2]}` }), r.end());
    const f = path.join(dir, decodeURIComponent(m[2]!));
    if (!fs.existsSync(f)) return void (r.writeHead(404), r.end());
    const buf = fs.readFileSync(f);
    const rg = String(q.headers.range || '').match(/^bytes=(\d+)-(\d*)$/);
    if (rg) {
      const a = Number(rg[1]);
      const b = rg[2] ? Math.min(Number(rg[2]), buf.length - 1) : buf.length - 1;
      if (a >= buf.length) return void (r.writeHead(416, { 'content-range': `bytes */${buf.length}` }), r.end());
      r.writeHead(206, { 'content-range': `bytes ${a}-${b}/${buf.length}`, 'content-length': b - a + 1 });
      return void r.end(buf.subarray(a, b + 1));
    }
    r.writeHead(200, { 'content-length': buf.length });
    r.end(buf);
  });
  await new Promise<void>((res) => srv.listen(port, '127.0.0.1', res));
  return { port, reqs, base: `https://127.0.0.1:${port}`, close: () => srv.close() };
}

