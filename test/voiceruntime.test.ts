import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { ensure, PHONEMIZER, PHONEMIZER_DIR, present, route, setRoot, untar } from '../server/voiceruntime.ts';

// eSpeak NG (GPL-3.0) is not shipped with Kriya One (docs/kriya-one/browser-voice.md): kokorolibs.js loads it from
// /voice-runtime/, which the server fills from the npm registry on first use (server/voiceruntime.ts).

const REPO = path.resolve(import.meta.dirname, '..');
// Paradee's espeak_chain.mjs is only the socket for a loader (its own code, Apache-2.0; Kriya plugs nothing in): its name is no hit.
const ESPEAK_CODE = /espeak_[A-Za-z]|synthesize_ipa|espeak-ng-data/i;

test('no file under web/ carries eSpeak NG code (the licence gate)', () => {
  const hits: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(m?js|wasm|data|json|html)$/.test(e.name) && ESPEAK_CODE.test(fs.readFileSync(p, 'latin1').replaceAll('espeak_chain.mjs', ''))) hits.push(path.relative(REPO, p));
    }
  };
  walk(path.join(REPO, 'web'));
  assert.deepEqual(hits, []);
});

test('kokorolibs.js imports the phonemizer from /voice-runtime/ at the pinned version, and the build script agrees', () => {
  const k = fs.readFileSync(path.join(REPO, 'web/vendor/voice/kokorolibs.js'), 'utf8');
  assert.ok(k.includes(`../../../voice-runtime/${PHONEMIZER_DIR}/phonemizer.js`));
  assert.ok(!/from\s*"phonemizer"/.test(k), 'no bare phonemizer import left');
  const b = fs.readFileSync(path.join(REPO, 'scripts/build-voice-vendor.mjs'), 'utf8');
  assert.ok(b.includes(`const PHONEMIZER = '${PHONEMIZER.version}';`));
  const v = JSON.parse(fs.readFileSync(path.join(REPO, 'web/vendor/voice/VERSIONS.json'), 'utf8'));
  assert.equal(v.runtime.phonemizer, PHONEMIZER.version);
  assert.equal(v.packages.phonemizer, undefined);
  assert.ok(!/==== phonemizer/.test(fs.readFileSync(path.join(REPO, 'web/vendor/voice/LICENSES.txt'), 'utf8')));
});

/** A tar with these files (ustar headers, as npm packs them). */
function tar(files: Record<string, Buffer>): Buffer {
  const parts: Buffer[] = [];
  for (const [name, body] of Object.entries(files)) {
    const h = Buffer.alloc(512);
    h.write(name, 0, 'utf8');
    h.write('0000644\0', 100);
    h.write(body.length.toString(8).padStart(11, '0') + '\0', 124);
    h.write('0', 156);
    h.write('ustar\0', 257);
    parts.push(h, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  return Buffer.concat([...parts, Buffer.alloc(1024)]);
}

test('untar reads the files asked for, and only those', () => {
  const t = tar({ 'package/LICENSE': Buffer.from('Apache'), 'package/dist/phonemizer.js': Buffer.from('x'.repeat(700)), 'package/README.md': Buffer.from('r') });
  const m = untar(t, new Set(['package/LICENSE', 'package/dist/phonemizer.js']));
  assert.equal(m.get('package/LICENSE')?.toString(), 'Apache');
  assert.equal(m.get('package/dist/phonemizer.js')?.length, 700);
  assert.equal(m.size, 2);
});

test('ensure: downloads, checks the pins, keeps the licences beside it; a wrong file is refused; served after', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voiceruntime-'));
  const js = Buffer.from('export const phonemize = async () => ["həlˈoʊ"];');
  const copying = Buffer.from('GNU GENERAL PUBLIC LICENSE Version 3');
  const tgz = zlib.gzipSync(tar({ 'package/dist/phonemizer.js': js, 'package/LICENSE': Buffer.from('Apache License') }));
  const pins = { ...PHONEMIZER };
  // The test's own files under the real pins' names.
  Object.assign(PHONEMIZER, {
    sha512: crypto.createHash('sha512').update(tgz).digest('base64'),
    jsSha256: crypto.createHash('sha256').update(js).digest('hex'),
    copyingSha256: crypto.createHash('sha256').update(copying).digest('hex'),
  });
  const asked: string[] = [];
  const fake = (async (u: string) => (asked.push(u), new Response(u === PHONEMIZER.tarball ? tgz : copying))) as unknown as typeof fetch;
  try {
    setRoot(dir);
    assert.equal(present(), false);
    // Offline: a clear error, nothing left behind.
    await assert.rejects(ensure((async () => { throw new Error('getaddrinfo ENOTFOUND'); }) as unknown as typeof fetch), /offline/);
    assert.equal(present(), false);
    // A tarball that isn't the pinned one.
    await assert.rejects(ensure((async () => new Response(zlib.gzipSync(Buffer.from('nope')))) as unknown as typeof fetch), /sha512/);
    const d = await ensure(fake);
    assert.deepEqual(asked, [PHONEMIZER.tarball, PHONEMIZER.copying]);
    assert.equal(fs.readFileSync(path.join(d, 'phonemizer.js'), 'utf8'), js.toString());
    assert.match(fs.readFileSync(path.join(d, 'COPYING'), 'utf8'), /GENERAL PUBLIC LICENSE/);
    assert.match(fs.readFileSync(path.join(d, 'SOURCE.txt'), 'utf8'), /github\.com\/espeak-ng\/espeak-ng/);
    assert.equal(present(), true);
    // Served, and nothing else is.
    const srv = http.createServer((req, res) => void route(req, res, req.url!).then((h) => h || res.writeHead(418).end()));
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
    const r = await fetch(`${base}/voice-runtime/${PHONEMIZER_DIR}/phonemizer.js`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type') ?? '', /javascript/);
    assert.equal(await r.text(), js.toString());
    assert.equal((await fetch(`${base}/voice-runtime/${PHONEMIZER_DIR}/COPYING`)).status, 200);
    assert.equal((await fetch(`${base}/voice-runtime/${PHONEMIZER_DIR}/..%2fsecrets.json`)).status, 404);
    assert.equal((await fetch(`${base}/voice-runtime/phonemizer-9.9.9/phonemizer.js`)).status, 404);
    assert.equal((await fetch(`${base}/other`)).status, 418);
    srv.close();
  } finally {
    Object.assign(PHONEMIZER, pins);
    setRoot('');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
