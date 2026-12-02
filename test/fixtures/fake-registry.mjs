#!/usr/bin/env node
// A fake container registry and download portal for test/oneinstall-cli.test.ts (kriya-one update), in its own
// process (the tests block in spawnSync while the installer talks to it):
//   node fake-registry.mjs PORT CONFIG.json
// CONFIG (re-read on every request): { version, digest, repo, files: { "/CHANGELOG": "...", ... } }.
// /v2/<repo>/manifests/<tag> answers 401 with a Bearer challenge until the token from /token is sent (like ghcr.io),
// then an OCI index (amd64 and arm64) whose Docker-Content-Digest is `digest`; the platform manifest; the config blob
// with the org.opencontainers.image.version label. Every request is appended to CONFIG.log.
import fs from 'node:fs';
import http from 'node:http';

const [port, cfgPath] = process.argv.slice(2);
const TOKEN = 'tok-123';
http
  .createServer((q, r) => {
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    fs.appendFileSync(`${cfgPath}.log`, `${q.method} ${q.url} ${q.headers.authorization ?? ''}\n`);
    const url = new URL(q.url, 'http://x');
    const json = (body, headers = {}) => (r.writeHead(200, { 'content-type': 'application/json', ...headers }), r.end(JSON.stringify(body)));
    if (url.pathname === '/token') return json({ token: TOKEN });
    if (cfg.files?.[url.pathname] !== undefined) return r.end(cfg.files[url.pathname]);
    const m = url.pathname.match(/^\/v2\/(.+)\/(manifests|blobs)\/(.+)$/);
    if (!m) return (r.statusCode = 404), r.end();
    if (q.headers.authorization !== `Bearer ${TOKEN}`) {
      r.writeHead(401, { 'www-authenticate': `Bearer realm="http://127.0.0.1:${port}/token",service="fake",scope="repository:${m[1]}:pull"` });
      return r.end('{"errors":[{"code":"UNAUTHORIZED"}]}');
    }
    const [, , kind, ref] = m;
    if (kind === 'manifests' && !ref.startsWith('sha256:'))
      return json(
        {
          schemaVersion: 2,
          mediaType: 'application/vnd.oci.image.index.v1+json',
          manifests: ['amd64', 'arm64'].map((a) => ({ mediaType: 'application/vnd.oci.image.manifest.v1+json', digest: `sha256:${a === 'amd64' ? '11'.repeat(32) : '22'.repeat(32)}`, size: 1, platform: { architecture: a, os: 'linux' } })).concat([{ mediaType: 'application/vnd.oci.image.manifest.v1+json', digest: `sha256:${'33'.repeat(32)}`, size: 1, platform: { architecture: 'unknown', os: 'unknown' } }]),
        },
        { 'docker-content-digest': cfg.digest },
      );
    if (kind === 'manifests') return json({ schemaVersion: 2, mediaType: 'application/vnd.oci.image.manifest.v1+json', config: { mediaType: 'application/vnd.oci.image.config.v1+json', digest: `sha256:${'44'.repeat(32)}`, size: 1 }, layers: [] });
    return json({ architecture: 'arm64', os: 'linux', config: { Labels: { 'org.opencontainers.image.version': cfg.version, 'org.opencontainers.image.revision': 'f00d123' } } });
  })
  .listen(Number(port), '127.0.0.1');
setTimeout(() => process.exit(0), 600_000);
