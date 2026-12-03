import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { agentPorts, freePort } from './harness.ts';

// Stable download links (server/filelinks.ts, batch 9 item 61): signed, one file, on the panel's origin, for the
// signed-in panel only, 7 days by default, revocable, never to a secret; and unlike a canvas token they outlive the
// page that made them. Part 1 drives the module with a clock; part 2 the real server over HTTP.

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-filelinks-'));
process.env.UPA_HOME = HOME;
delete process.env.UPA_FILE_LINK_DAYS;
const fl = await import('../server/filelinks.ts');
const co = await import('../server/canvasorigin.ts');
const DAY = 86_400_000;

fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
fs.mkdirSync(path.join(HOME, 'out', '.ssh'), { recursive: true });
const SONG = path.join(HOME, 'out', 'song one.m4a');
fs.writeFileSync(SONG, 'audio-bytes');
fs.writeFileSync(path.join(HOME, 'out', 'api-token.txt'), 'x');
fs.writeFileSync(path.join(HOME, 'out', '.ssh', 'config'), 'x');
fs.writeFileSync(path.join(HOME, 'state', 'secrets.env'), 'x');
// Kriya One's own folder (one.json: the password hash and cookie key; telegram.json: the bot token).
fs.mkdirSync(path.join(HOME, '.one'), { recursive: true });
fs.writeFileSync(path.join(HOME, '.one', 'one.json'), '{}');
fs.symlinkSync(path.join(HOME, 'state', 'secrets.env'), path.join(HOME, 'out', 'innocent.txt'));
const OUTSIDE = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-filelinks-outside-'));
fs.writeFileSync(path.join(OUTSIDE, 'a.txt'), 'x');

describe('the module', () => {
  test('a link: one file, signed, on /dl/, valid 7 days by default; asking again hands out the same one', () => {
    const t0 = Date.UTC(2026, 10, 1);
    const l = fl.create(SONG, {}, t0);
    assert.match(l.url, /^\/dl\/[\w-]{22}\.[\w-]{43}\/song%20one\.m4a$/);
    assert.ok(!l.url.includes(HOME), 'no path in the link');
    assert.equal(Date.parse(l.expires) - t0, 7 * DAY);
    assert.deepEqual(fl.resolve(l.url.split('/').slice(0, 3).join('/'), t0), { file: SONG, name: 'song one.m4a' }, 'the name part is optional');
    assert.equal(fl.create(SONG, {}, t0 + DAY).id, l.id, 'reused while it has more than half its life left');
    assert.notEqual(fl.create(SONG, {}, t0 + 4 * DAY).id, l.id, 'a fresh one when it is past half');
    assert.equal(Date.parse(fl.create(SONG, { days: 1 }, t0).expires) - t0, DAY, 'fewer days on request');
    assert.ok(Date.parse(fl.create(SONG, { days: 99 }, t0 + 1).expires) - t0 - 1 <= 7 * DAY, 'never more than the setting');
  });

  test('outlives a canvas token: dead at the token’s 24 h cap, the link still serves; then it expires', () => {
    const t0 = Date.UTC(2026, 10, 2);
    const tok = co.mint({ kind: 'tool', slug: 'file-downloader', item: 'c1' }, { role: 'owner' }, t0);
    const clip = path.join(HOME, 'out', 'clip.mp4');
    fs.writeFileSync(clip, 'video');
    const l = fl.create(clip, { days: 7 }, t0);
    const SONG_ = { file: clip, name: 'clip.mp4' };
    assert.ok(co.lookup(tok, t0 + 60_000));
    assert.equal(co.lookup(tok, t0 + 31 * 60_000 + 60_000), null, 'the canvas token: gone 30 minutes after its last use');
    assert.equal(co.lookup(tok, t0 + 25 * 3600_000), null, 'and in any case past its 24 h cap');
    assert.deepEqual(fl.resolve(l.url, t0 + 25 * 3600_000), SONG_, 'the link: still good after a day');
    assert.deepEqual(fl.resolve(l.url, t0 + 6.9 * DAY), SONG_);
    assert.equal((fl.resolve(l.url, t0 + 7 * DAY) as any).error, 404, 'expired');
  });

  test('revocation, tampering, made-up ids, traversal and listing all fail alike', () => {
    const now = Date.now();
    const l = fl.create(SONG, { days: 2 }, now);
    const [, , idsig] = l.url.split('/');
    const [id, sig] = idsig.split('.');
    const flip = (s: string) => (s[0] === 'A' ? 'B' : 'A') + s.slice(1);
    for (const u of [`/dl/${id}.${flip(sig)}/x`, `/dl/${flip(id)}.${sig}/x`, '/dl/', '/dl/../state/secrets.env', `/dl/${id}.${sig}/../../state/secrets.env`, `/dl/${id}.${sig}/a/b`, `/dl/${id}`]) {
      assert.equal((fl.resolve(u, now) as any).error, 404, u);
    }
    assert.ok(!('error' in fl.resolve(l.url, now)));
    assert.ok(fl.list({ path: SONG }, now).some((x) => x.id === l.id));
    assert.equal(fl.revoke({ id: l.id }), 1);
    assert.equal((fl.resolve(l.url, now) as any).error, 404, 'revoked');
    assert.ok(!fl.list({}, now).some((x) => x.id === l.id));
    fl.create(SONG, {}, now);
    assert.ok(fl.revoke({ path: SONG }) >= 1, 'every link to a file');
    assert.equal(fl.list({ path: SONG }, now).length, 0);
  });

  test('secrets, files outside the roots, folders and relative paths are refused', () => {
    for (const [p, re] of [
      [path.join(HOME, 'state', 'secrets.env'), /state folder/],
      [path.join(HOME, 'out', 'api-token.txt'), /secret or key/],
      [path.join(HOME, 'out', '.ssh', 'config'), /credentials folder/],
      [path.join(HOME, 'out', 'innocent.txt'), /state folder/], // a symlink to a secret
      [path.join(HOME, '.one', 'one.json'), /Kriya One’s own folder/],
      [path.join(OUTSIDE, 'a.txt'), /outside the folders/],
      [path.join(HOME, 'out'), /not a regular file/],
      ['out/song one.m4a', /absolute/],
      [path.join(HOME, 'out', 'missing.m4a'), /no such file/],
    ] as const) {
      assert.throws(() => fl.create(p), re, p);
    }
  });

  test('a file that turns into a secret after the link was made is not served', () => {
    const f = path.join(HOME, 'out', 'later.txt');
    fs.writeFileSync(f, 'x');
    const l = fl.create(f);
    fs.rmSync(f);
    fs.symlinkSync(path.join(HOME, 'state', 'secrets.env'), f);
    assert.equal((fl.resolve(l.url) as any).error, 403);
    fs.rmSync(f);
    assert.equal((fl.resolve(l.url) as any).error, 410, 'gone');
  });

  test('UPA_FILE_LINK_DAYS sets the default and the cap; the store survives a restart', () => {
    process.env.UPA_FILE_LINK_DAYS = '30';
    const now = Date.now();
    try {
      const l = fl.create(SONG, {}, now);
      assert.equal(Date.parse(l.expires) - now, 30 * DAY);
      fl._reset(); // as a restart: read back from state/file-links.json and the key file
      assert.deepEqual(fl.resolve(l.url, now), { file: SONG, name: 'song one.m4a' });
      assert.equal(fs.statSync(path.join(HOME, 'state', 'file-links.key')).mode & 0o777, 0o600);
    } finally {
      delete process.env.UPA_FILE_LINK_DAYS;
    }
  });

  test('a canvas page’s token never reaches /dl/ or /api/file-links', () => {
    const s = { kind: 'tool', slug: 'file-downloader', item: 'c1' } as const;
    for (const [p, m] of [['/dl/x', 'GET'], ['/api/file-links', 'GET'], ['/api/file-links', 'POST'], ['/api/file-links/abc', 'DELETE']]) assert.equal(co.allows(s, p, m), false, `${m} ${p}`);
  });
});

// ---- the real server ----

const PW = 'pw';
async function startServer(t: any) {
  const port = await freePort(2);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-filelinks-srv-'));
  fs.mkdirSync(path.join(home, 'state'), { recursive: true });
  fs.mkdirSync(path.join(home, 'out'), { recursive: true });
  fs.writeFileSync(path.join(home, 'out', 'take 1.m4a'), 'AUDIO-1234');
  fs.writeFileSync(path.join(home, 'out', 'db-password.txt'), 'x');
  const env = { ...process.env, UPA_HOME: home, ...agentPorts(port), UPA_NO_AGENTS: '1', UPA_PASSWORD: PW, UPA_TMUX_SOCKET: `upa-test-${port}`, UPA_TOOLS: 'none' };
  const s: ChildProcess = spawn('node', [path.join(import.meta.dirname, '..', 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => {
    s.kill();
    spawnSync('tmux', ['-L', `upa-test-${port}`, 'kill-server']);
    fs.rmSync(home, { recursive: true, force: true });
  });
  await new Promise<void>((resolve, reject) => {
    s.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    s.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  const base = `http://127.0.0.1:${port}`;
  const login = await fetch(`${base}/login`, { method: 'POST', body: new URLSearchParams({ password: PW }), redirect: 'manual' });
  const cookie = String(login.headers.get('set-cookie')).split(';')[0];
  return { home, base, canvas: `http://127.0.0.1:${port + 1}`, cookie };
}

test('over HTTP: make, download (signed in only), canvas token expired but link alive, revoke', async (t) => {
  const { home, base, canvas, cookie } = await startServer(t);
  const api = async (p: string, method = 'GET', body?: unknown, extra: Record<string, string> = {}) => {
    const r = await fetch(base + p, { method, headers: { cookie, 'content-type': 'application/json', ...extra }, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
    return { status: r.status, body: (await r.json().catch(() => null)) as any };
  };
  const file = path.join(home, 'out', 'take 1.m4a');

  const made = await api('/api/file-links', 'POST', { path: file });
  assert.equal(made.status, 200);
  assert.match(made.body.url, /^\/dl\/[\w-]{22}\.[\w-]{43}\/take%201\.m4a$/);
  assert.equal((await api('/api/file-links', 'POST', { path: path.join(home, 'out', 'db-password.txt') })).status, 403, 'a secret');
  assert.equal((await api('/api/file-links', 'POST', { path: path.join(home, 'state', 'state.json') })).status, 403, 'upa’s state');

  // A pasted link: a top-level navigation with the panel's cookie.
  const nav = { cookie, 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
  const dl = await fetch(base + made.body.url, { headers: nav, redirect: 'manual' });
  assert.equal(dl.status, 200);
  assert.equal(await dl.text(), 'AUDIO-1234');
  assert.equal(dl.headers.get('content-disposition'), 'attachment; filename="take 1.m4a"');
  assert.equal(dl.headers.get('cache-control'), 'private, no-store');
  const ranged = await fetch(base + made.body.url, { headers: { ...nav, range: 'bytes=0-4' } });
  assert.equal(ranged.status, 206);
  assert.equal(await ranged.text(), 'AUDIO');

  // The token link the app used to copy: dead once its canvas token is (here: never registered = expired).
  const dead = await fetch(`${base}/_c/${'x'.repeat(32)}/files?path=${encodeURIComponent(file)}&download`, { headers: nav });
  assert.equal(dead.status, 401, 'the old token link is dead');
  assert.equal((await fetch(base + made.body.url, { headers: nav })).status, 200, 'the stable link still works');

  // Not signed in, a canvas page's fetch with the cookie, the canvas origin, a token path: no.
  const anon = await fetch(base + made.body.url, { redirect: 'manual' });
  assert.equal(anon.status, 303);
  assert.equal(anon.headers.get('location'), '/login');
  assert.equal((await fetch(base + made.body.url, { headers: { cookie, origin: 'null', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors' }, redirect: 'manual' })).status, 303, 'an opaque page’s fetch gets no cookie');
  const fromCanvas = await fetch(canvas + made.body.url, { headers: nav, redirect: 'manual' });
  assert.equal(fromCanvas.status, 307, 'not served on the canvas origin: sent to the panel’s');
  assert.equal(fromCanvas.headers.get('location'), `//${new URL(base).host}${made.body.url}`);
  assert.equal((await fetch(`${canvas}/dl/x`, { headers: nav, redirect: 'manual' })).status, 404, 'only a well-formed link');
  assert.equal((await fetch(`${base}/dl/`, { headers: nav })).status, 404, 'no listing');
  assert.equal((await fetch(`${base}/dl/..%2Fstate%2Fstate.json`, { headers: nav })).status, 404, 'no traversal');

  const listed = await api('/api/file-links');
  assert.equal(listed.body.days, 7);
  assert.ok(listed.body.links.some((l: any) => l.id === made.body.id));
  assert.equal((await api(`/api/file-links/${made.body.id}`, 'DELETE')).body.revoked, 1);
  const after = await fetch(base + made.body.url, { headers: nav });
  assert.equal(after.status, 404, 'revoked');
  assert.match((await after.json()).error, /unknown, expired or revoked/);
});
