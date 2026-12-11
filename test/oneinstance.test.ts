import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, test } from 'node:test';

// 0.4.2, several Kriya Ones on one machine: each installs as its own app (manifest id, name, short name, a badge on
// its icon), its pages' titles carry its display name, the Powered-by line is off in Kriya One, and the panel's host
// port and public address are separate settings (onehttps.ts).

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-oneinst-'));
process.env.KRIYA_MODE = 'one';
process.env.UPA_HOME = HOME;
process.env.UPA_BRAND_DIR = path.join(HOME, 'no-brand');
let brand: typeof import('../server/brand.ts');
let https: typeof import('../server/onehttps.ts');
let png: typeof import('../server/pngbadge.ts');
before(async () => {
  brand = await import('../server/brand.ts');
  https = await import('../server/onehttps.ts');
  png = await import('../server/pngbadge.ts');
});

const withEnv = <T>(env: Record<string, string | undefined>, fn: () => T): T => {
  const old = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(old)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
};
const b = () => brand.loadBrand({ brand: 'kriya', business: '', agentName: '' });

test('the default instance keeps the manifest it always had (an app installed before still matches)', () => {
  const m = withEnv({ KRIYA_ONE_NAME: 'assistant', KRIYA_ONE_DISPLAY_NAME: undefined, KRIYA_ONE_ACCENT: undefined }, () => brand.webManifest(b()));
  assert.equal(m.id, '/');
  assert.equal(m.name, 'Kriya One');
  assert.equal(m.short_name, 'Kriya One');
  assert.equal(m.icons[0]!.src, '/brand/icon/192');
});

test('two instances: different ids, names and badged icons, so both apps install side by side', () => {
  const a = withEnv({ KRIYA_ONE_NAME: 'professional', KRIYA_ONE_DISPLAY_NAME: 'Professional', KRIYA_ONE_ACCENT: '#1971c2' }, () => brand.webManifest(b()));
  const t = withEnv({ KRIYA_ONE_NAME: 'therapist', KRIYA_ONE_DISPLAY_NAME: 'Therapist', KRIYA_ONE_ACCENT: '#2f9e44' }, () => brand.webManifest(b()));
  assert.equal(a.id, '/?one=professional');
  assert.equal(t.id, '/?one=therapist');
  assert.equal(t.name, 'Kriya One · Therapist');
  assert.equal(t.short_name, 'Therapist');
  assert.equal(a.short_name, 'Professional');
  assert.equal(t.icons[1]!.src, '/brand/icon/512?badge=2f9e44');
  assert.notEqual(a.icons[0]!.src, t.icons[0]!.src);
  // A long display name: short_name stays within 12.
  const l = withEnv({ KRIYA_ONE_NAME: 'x', KRIYA_ONE_DISPLAY_NAME: 'Family Doctor Notes', KRIYA_ONE_ACCENT: 'nonsense' }, () => brand.webManifest(b()));
  assert.ok(l.short_name.length <= 12);
  assert.equal(l.icons[0]!.src, '/brand/icon/192', 'an invalid colour: no badge');
});

test('the window and tab titles carry the display name; no Powered-by line', () => {
  withEnv({ KRIYA_ONE_NAME: 'therapist', KRIYA_ONE_DISPLAY_NAME: 'Therapist' }, () => {
    assert.match(brand.renderIndex(b()), /<title>Kriya · Therapist<\/title>/);
    assert.match(brand.renderOne(b()), /<title>Kriya One · Therapist<\/title>/);
    const login = brand.renderLogin(b());
    assert.match(login, /<title>Sign in · Kriya · Therapist<\/title>/);
    assert.doesNotMatch(login, /Powered by/);
    assert.doesNotMatch(brand.renderOne(b()), /Powered by/);
    assert.equal(brand.publicBrand(b()).poweredBy, null);
  });
});

test('the icon badge: a PNG in, a PNG out, the corner painted, the rest as it was', () => {
  const icon = fs.readFileSync(path.join(brand.BRANDS_DIR, 'neutral', 'icon-192.png'));
  const out = png.badge(icon, '#2f9e44')!;
  assert.ok(out);
  const a = png.decode(icon)!, o = png.decode(out)!;
  assert.equal(o.w, a.w);
  assert.equal(o.h, a.h);
  const at = (img: typeof a, x: number, y: number) => [...img.px.subarray((y * img.w + x) * 4, (y * img.w + x) * 4 + 4)];
  const s = a.w, r = s * 0.19, c = s - r - s * 0.035 - s * 0.04;
  assert.deepEqual(at(o, Math.round(c), Math.round(c)), [0x2f, 0x9e, 0x44, 255], 'the dot');
  assert.deepEqual(at(o, 10, 10), at(a, 10, 10), 'the top left is untouched');
  assert.equal(png.badge(Buffer.from('not a png'), '#2f9e44'), null);
});

test('KRIYA_ONE_PORT is the host port; a public URL in KRIYA_ONE_URL no longer moves the HTTPS port', () => {
  withEnv({ KRIYA_ONE_PORT: '8850', KRIYA_ONE_URL: 'http://localhost:8850', KRIYA_ONE_PUBLIC_URL: undefined }, () => {
    assert.equal(https.hostPort(), 8850);
    assert.equal(https.ports().https, 18850);
    assert.equal(https.localUrl(), 'http://localhost:8850');
    assert.equal(https.publicUrl(), 'http://localhost:8850', 'no HTTPS set up: the local one');
  });
  withEnv({ KRIYA_ONE_PORT: '8850', KRIYA_ONE_PUBLIC_URL: 'https://box.tail1.ts.net:18850/' }, () => {
    assert.equal(https.hostPort(), 8850);
    assert.equal(https.publicUrl(), 'https://box.tail1.ts.net:18850');
  });
  // Before 0.4.2 (no KRIYA_ONE_PORT): the port of KRIYA_ONE_URL, as it was.
  withEnv({ KRIYA_ONE_PORT: undefined, KRIYA_ONE_URL: 'http://localhost:8860' }, () => assert.equal(https.hostPort(), 8860));
});

test('tailscale: the HTTPS port kriya-native.sh reported (a free pair it picked) is the one used, the canvas at + 100', () => {
  const dir = path.join(HOME, 'own');
  fs.mkdirSync(dir, { recursive: true });
  const files: Record<string, unknown> = {
    'https.json': { mode: 'tailscale', host: '', provider: 'cloudflare', email: '', updatedAt: null },
    'reach-host.json': { tailscale: { host: 'box.tail1.ts.net', port: 18000 } },
  };
  https.init({ read: <T>(n: string) => (files[n] ?? null) as T, write: () => {}, dir: () => dir });
  withEnv({ KRIYA_ONE_PORT: '8850', KRIYA_ONE_PUBLIC_URL: undefined }, () => {
    assert.deepEqual({ https: https.ports().https, canvas: https.ports().canvasHttps }, { https: 18000, canvas: 18100 });
    assert.equal(https.panelUrl(), 'https://box.tail1.ts.net:18000');
    assert.equal(https.publicUrl(), 'https://box.tail1.ts.net:18000');
  });
  files['reach-host.json'] = { tailscale: { host: 'box.tail1.ts.net' } }; // reported by an older helper: P+10000
  withEnv({ KRIYA_ONE_PORT: '8850' }, () => assert.equal(https.panelUrl(), 'https://box.tail1.ts.net:18850'));
});

test('gortex: a daemon.pid left from the container before is removed; a live gortex pid is kept', async () => {
  const ct = await import('../server/onecodetools.ts');
  const home = path.join(HOME, 'gx'), proc = path.join(HOME, 'proc');
  const cache = path.join(home, '.gortex', 'cache');
  fs.mkdirSync(cache, { recursive: true });
  const put = (pid: string) => (fs.writeFileSync(path.join(cache, 'daemon.pid'), pid), fs.writeFileSync(path.join(cache, 'daemon.state.json'), '{}'));
  // pid 107 is something else now (the new container's own process): stale.
  fs.mkdirSync(path.join(proc, '107'), { recursive: true });
  fs.writeFileSync(path.join(proc, '107', 'cmdline'), 'node\0/opt/upa/server/main.ts\0');
  put('107\n');
  assert.equal(ct.clearStalePid(home, proc), true);
  assert.ok(!fs.existsSync(path.join(cache, 'daemon.pid')) && !fs.existsSync(path.join(cache, 'daemon.state.json')));
  // No such process: stale too.
  put('4242');
  assert.equal(ct.clearStalePid(home, proc), true);
  // A running gortex: kept.
  fs.mkdirSync(path.join(proc, '55'), { recursive: true });
  fs.writeFileSync(path.join(proc, '55', 'cmdline'), '/agent/opt/gortex/0.9/gortex\0daemon\0start\0');
  put('55');
  assert.equal(ct.clearStalePid(home, proc), false);
  assert.ok(fs.existsSync(path.join(cache, 'daemon.pid')));
  // No pid file: nothing to do.
  fs.rmSync(cache, { recursive: true });
  assert.equal(ct.clearStalePid(home, proc), false);
});
