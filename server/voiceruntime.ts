import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';

// Run-time code for the in-browser voice that Kriya One does not ship (docs/kriya-one/browser-voice.md, "Licences").
// Kokoro's English pronunciation comes from eSpeak NG, which is GPL-3.0: it is not bundled in Kriya One's code or
// image (web/vendor/voice/kokorolibs.js imports it from here instead, scripts/build-voice-vendor.mjs). The first time
// a browser asks for it (or Kokoro is chosen in Settings → Voice), this server downloads the `phonemizer` npm package
// (eSpeak NG compiled to WASM) from the npm registry, pinned and checked against its sha512, into its data volume,
// with eSpeak NG's licence text (COPYING, from the eSpeak NG repository at a pinned tag) and the package's own licence
// and a SOURCE.txt with where the source code is, beside it, and serves it from there:
//   GET /voice-runtime/phonemizer-<version>/{phonemizer.js,COPYING,LICENSE,SOURCE.txt}
// Offline before the first download: Kokoro says it couldn't load eSpeak NG; the other voices are unaffected.

export const PHONEMIZER = {
  version: '1.2.1',
  // = `npm view phonemizer@1.2.1 dist.tarball dist.integrity`
  tarball: 'https://registry.npmjs.org/phonemizer/-/phonemizer-1.2.1.tgz',
  sha512: 'v0KJ4mi2T4Q7eJQ0W15Xd4G9k4kICSXE8bpDeJ8jisL4RyJhNWsweKTOi88QXFc4r4LZlz5jVL5lCHhkpdT71A==',
  // dist/phonemizer.js inside it (checked again after unpacking).
  jsSha256: '193481f474f7c1ea81df3195d18b45df8ef7254dbdccb3f193d60215c4897bec',
  // eSpeak NG's licence, GPL-3.0, from its repository at a release tag.
  copying: 'https://raw.githubusercontent.com/espeak-ng/espeak-ng/1.52.0/COPYING',
  copyingSha256: '8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903',
  source: ['https://github.com/espeak-ng/espeak-ng (eSpeak NG, GPL-3.0-or-later)', 'https://github.com/xenova/phonemizer.js (its WASM build and JavaScript wrapper, the phonemizer npm package)'],
};
export const PHONEMIZER_DIR = `phonemizer-${PHONEMIZER.version}`;
const FILES: Record<string, string> = { 'phonemizer.js': 'text/javascript; charset=utf-8', COPYING: 'text/plain; charset=utf-8', LICENSE: 'text/plain; charset=utf-8', 'SOURCE.txt': 'text/plain; charset=utf-8' };

let root = '';
/** Kriya One: $UPA_HOME/.one/voice-runtime (the data volume). Unset: nothing is served (404). */
export const setRoot = (dir: string) => void (root = dir);
const dirOf = () => path.join(root, PHONEMIZER_DIR);

export class RuntimeError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** The files of a .tar (ustar; the npm registry's tarballs): name → bytes, for the names asked for. */
export function untar(tar: Buffer, want: Set<string>): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  for (let off = 0; off + 512 <= tar.length; ) {
    const h = tar.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const str = (a: number, n: number) => h.subarray(a, a + n).toString('utf8').replace(/\0.*$/s, '');
    const name = [str(345, 155), str(0, 100)].filter(Boolean).join('/');
    const size = parseInt(str(124, 12).trim() || '0', 8);
    const type = String.fromCharCode(h[156] || 48);
    if (!Number.isFinite(size) || size < 0) throw new RuntimeError(502, 'a broken tar header');
    if ((type === '0' || type === '\0') && want.has(name)) out.set(name, Buffer.from(tar.subarray(off + 512, off + 512 + size)));
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}

const sha = (alg: 'sha256' | 'sha512', b: Buffer, enc: 'hex' | 'base64' = 'hex') => crypto.createHash(alg).update(b).digest(enc);

async function get(url: string, fetcher: typeof fetch): Promise<Buffer> {
  let r: Response;
  try {
    r = await fetcher(url, { signal: AbortSignal.timeout(120_000) });
  } catch (e) {
    throw new RuntimeError(502, `couldn't reach ${new URL(url).host} (${(e as Error).message}): is this machine offline?`);
  }
  if (!r.ok) throw new RuntimeError(502, `${new URL(url).host}: HTTP ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

/** Is it here already? */
export const present = () => !!root && Object.keys(FILES).every((f) => fs.existsSync(path.join(dirOf(), f)));

let inflight: Promise<string> | null = null;
/** The folder with the files, downloaded and checked first when they aren't there. */
export function ensure(fetcher: typeof fetch = fetch): Promise<string> {
  if (!root) return Promise.reject(new RuntimeError(404, 'no voice runtime here'));
  if (present()) return Promise.resolve(dirOf());
  inflight ??= (async () => {
    const tgz = await get(PHONEMIZER.tarball, fetcher);
    if (sha('sha512', tgz, 'base64') !== PHONEMIZER.sha512) throw new RuntimeError(502, `phonemizer ${PHONEMIZER.version}: its sha512 is not the pinned one`);
    const files = untar(zlib.gunzipSync(tgz), new Set(['package/dist/phonemizer.js', 'package/LICENSE']));
    const js = files.get('package/dist/phonemizer.js');
    const lic = files.get('package/LICENSE');
    if (!js || !lic) throw new RuntimeError(502, `phonemizer ${PHONEMIZER.version}: dist/phonemizer.js or LICENSE is missing`);
    if (sha('sha256', js) !== PHONEMIZER.jsSha256) throw new RuntimeError(502, `phonemizer ${PHONEMIZER.version}: dist/phonemizer.js is not the pinned one`);
    const copying = await get(PHONEMIZER.copying, fetcher);
    if (sha('sha256', copying) !== PHONEMIZER.copyingSha256) throw new RuntimeError(502, "eSpeak NG's COPYING is not the pinned one");
    const source = [
      `phonemizer ${PHONEMIZER.version}: eSpeak NG compiled to WebAssembly, with a JavaScript wrapper.`,
      'Kriya One does not ship it: this server downloaded it on first use for the Kokoro voice, from',
      `  ${PHONEMIZER.tarball} (sha512-${PHONEMIZER.sha512})`,
      '',
      'Licences: eSpeak NG is GPL-3.0-or-later (COPYING, beside this file); the wrapper is Apache-2.0 (LICENSE).',
      'Source code:',
      ...PHONEMIZER.source.map((s) => `  ${s}`),
      '',
    ].join('\n');
    const tmp = `${dirOf()}.${process.pid}.part`;
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true, mode: 0o755 });
    fs.writeFileSync(path.join(tmp, 'phonemizer.js'), js);
    fs.writeFileSync(path.join(tmp, 'LICENSE'), lic);
    fs.writeFileSync(path.join(tmp, 'COPYING'), copying);
    fs.writeFileSync(path.join(tmp, 'SOURCE.txt'), source);
    fs.rmSync(dirOf(), { recursive: true, force: true });
    fs.renameSync(tmp, dirOf());
    console.log(`kriya-one: voice runtime: phonemizer ${PHONEMIZER.version} (eSpeak NG, GPL-3.0) downloaded for Kokoro`);
    return dirOf();
  })().finally(() => (inflight = null));
  return inflight;
}

/** GET /voice-runtime/…: true when handled. */
export async function route(req: http.IncomingMessage, res: http.ServerResponse, p: string): Promise<boolean> {
  if (!p.startsWith('/voice-runtime/')) return false;
  const m = p.match(/^\/voice-runtime\/([\w.-]+)\/([\w.-]+)$/);
  if (!m || m[1] !== PHONEMIZER_DIR || !FILES[m[2]!] || !root) return res.writeHead(404, { 'content-type': 'text/plain' }).end('not here'), true;
  try {
    const f = path.join(await ensure(), m[2]!);
    const body = fs.readFileSync(f);
    const head = { 'content-type': FILES[m[2]!]!, 'content-length': String(body.length), 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' };
    res.writeHead(200, head).end(req.method === 'HEAD' ? undefined : body);
  } catch (e) {
    const status = e instanceof RuntimeError ? e.status : 502;
    console.error(`kriya-one: voice runtime: ${(e as Error).message}`);
    if (!res.headersSent) res.writeHead(status, { 'content-type': 'text/plain' }).end((e as Error).message);
  }
  return true;
}

/** For Settings → Voice: is eSpeak NG here (Kokoro's pronunciation)? */
export const view = () => ({ phonemizer: PHONEMIZER.version, here: present(), licence: 'GPL-3.0-or-later (eSpeak NG)', path: `/voice-runtime/${PHONEMIZER_DIR}/` });
