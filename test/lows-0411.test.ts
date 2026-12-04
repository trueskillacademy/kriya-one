import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';

// Red team 0.4.11, the low items: every panel response says nosniff; the help page and the VS Code notice carry a CSP
// (and frame-ancestors); the sign-in is rate limited per address (too many wrong passwords: 429 for a while, a right
// one still refused then); the sign-in cookie is Secure on https (TLS here, or a proxy's X-Forwarded-Proto: https).

const tmp = tmpDir('upa-lows-0411-');
const PORT = await freePort();
process.env.UPA_HOME = path.join(tmp, 'home');
process.env.UPA_PORT = String(PORT);
process.env.UPA_PASSWORD = 'right-password-0411';
process.env.UPA_TOOLS = 'none';
process.env.UPA_NO_AGENTS = '1';
delete process.env.UPA_LAUNCHPAD_URL;

const { store } = await import('../server/store.ts');
store.load();
const { createServer } = await import('../server/http.ts');
const panelAuth = await import('../server/panelauth.ts');
const limit = await import('../server/loginlimit.ts');

let srv: ReturnType<typeof createServer>;
before(async () => {
  srv = createServer();
  await new Promise<void>((r) => srv.listen(PORT, '127.0.0.1', r));
});
after(() => srv.close());

const base = `http://127.0.0.1:${PORT}`;
const login = (pw: string, headers: Record<string, string> = {}) =>
  fetch(`${base}/login`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams({ password: pw }) });

const scriptsCovered = (html: string, csp: string) => {
  for (const m of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)) {
    const h = `'sha256-${crypto.createHash('sha256').update(m[1]!).digest('base64')}'`;
    if (!csp.includes(h)) return false;
  }
  return true;
};

test('nosniff on every panel response (a 404, a redirect, a static file)', async () => {
  for (const p of ['/nope-0411', '/', '/ui/kit/theme.js']) {
    const r = await fetch(`${base}${p}`, { redirect: 'manual' });
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff', `${p} (${r.status})`);
  }
});

test('the help page and the VS Code notice carry a CSP (their inline scripts by hash) and nosniff', async () => {
  // (/help is Kriya One's: its route, called as http.ts does.)
  const help = await import('../server/help.ts');
  const fake = () => { const r = { heads: {} as Record<string, string>, body: '', writeHead: (_s: number, h: Record<string, string>) => Object.assign(r.heads, h), end: (b = '') => { r.body = String(b); } }; return r; };
  const hr = fake();
  assert.equal(await help.panelRoute({ method: 'GET' } as any, hr as any, '/help', undefined, () => {}), true);
  const csp = hr.heads['content-security-policy'] ?? '';
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /object-src 'none'/);
  assert.match(hr.body, /<script/);
  assert.ok(scriptsCovered(hr.body, csp), 'an inline script of /help is not in its CSP');
  assert.equal(hr.heads['x-content-type-options'], 'nosniff');
  const { needsCanvasOrigin } = await import('../server/vscode.ts');
  const vr = fake();
  needsCanvasOrigin(vr as any, 'token');
  const heads = vr.heads;
  assert.match(heads['content-security-policy'] ?? '', /default-src 'none'/);
  assert.equal(heads['x-content-type-options'], 'nosniff');
});

test('the sign-in cookie is Secure on https only', async () => {
  const plain = (await login('right-password-0411')).headers.get('set-cookie')!;
  assert.doesNotMatch(plain, /Secure/);
  const https = (await login('right-password-0411', { 'x-forwarded-proto': 'https' })).headers.get('set-cookie')!;
  assert.match(https, /; Secure/);
  assert.equal(panelAuth.cookieSecure({ socket: { encrypted: true }, headers: {} } as any), '; Secure');
});

test('sign-in rate limit: after 10 wrong passwords from one address, 429 for a while (a right one too)', async () => {
  limit.reset();
  for (let i = 0; i < 10; i++) assert.equal((await login('wrong')).status, 303);
  const r = await login('wrong');
  assert.equal(r.status, 429);
  assert.ok(Number(r.headers.get('retry-after')) > 0);
  assert.equal((await login('right-password-0411')).status, 429, 'locked out: the right password waits too');
  // The window passes: allowed again; a right password clears the count.
  const t0 = Date.now();
  assert.equal(limit.blocked('9.9.9.9', t0), 0);
  for (let i = 0; i < 10; i++) limit.failed('9.9.9.9', t0);
  assert.ok(limit.blocked('9.9.9.9', t0) > 0);
  assert.equal(limit.blocked('9.9.9.9', t0 + 16 * 60_000), 0);
  limit.reset();
});
