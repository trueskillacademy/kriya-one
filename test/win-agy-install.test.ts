import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// Antigravity on Windows: Google's release manifest names a plain .exe and its sha512 (checked 2 Jan 2027: 1.6.7,
// windows_amd64 and windows_arm64). Kriya downloads that, checks it, and only then puts it where agy is looked for.
const { downloadAgyExe } = await import('../server/engineinstall.ts');
const EXE = Buffer.concat([Buffer.from('MZ'), crypto.randomBytes(300_000)]);
const sha512 = crypto.createHash('sha512').update(EXE).digest('hex');
const url = 'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.7-1/windows-x64/cli_windows_x64.exe';
const served = (body: Buffer, status = 200) => (async () => new Response(new Uint8Array(body), { status })) as unknown as typeof fetch;
const left = (d: string) => fs.readdirSync(d).sort();

test('the .exe is put in place once its sha512 is right, with its progress', async () => {
  const dir = path.join(tmpDir('agy-'), 'bin with space');
  const target = path.join(dir, 'agy.exe');
  let last = 0;
  await downloadAgyExe({ version: '1.6.7', source: 'manifest', url, sha512 }, target, served(EXE), (n) => (last = n));
  assert.ok(fs.readFileSync(target).equals(EXE));
  assert.equal(last, EXE.length);
  assert.deepEqual(left(dir), ['agy.exe']);
});

test('a wrong sha512, a page instead of a program, or an error: nothing is installed, the old one stays', async () => {
  const dir = tmpDir('agy-');
  const target = path.join(dir, 'agy.exe');
  fs.writeFileSync(target, 'old');
  const html = Buffer.from('<html>blocked</html>');
  const l = { version: '1.6.7', source: 'manifest' as const, url, sha512 };
  await assert.rejects(downloadAgyExe(l, target, served(Buffer.concat([EXE, Buffer.from('x')]))), /does not match the sha512 of Google's manifest/);
  await assert.rejects(downloadAgyExe({ ...l, sha512: crypto.createHash('sha512').update(html).digest('hex') }, target, served(html)), /not a Windows program/);
  await assert.rejects(downloadAgyExe(l, target, served(EXE, 503)), /HTTP 503/);
  assert.equal(fs.readFileSync(target, 'utf8'), 'old');
  assert.deepEqual(left(dir), ['agy.exe']);
});

test('when the new one can’t be put in its place (a virus scanner holds it), the old one is back', async (t) => {
  const dir = tmpDir('agy-');
  const target = path.join(dir, 'agy.exe');
  fs.writeFileSync(target, 'old');
  const real = fs.renameSync;
  t.mock.method(fs, 'renameSync', (a: string, b: string) => {
    if (a.endsWith('.part')) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
    real(a, b);
  });
  await assert.rejects(downloadAgyExe({ version: '1.6.7', source: 'manifest', url, sha512 }, target, served(EXE)), /EPERM/);
  assert.equal(fs.readFileSync(target, 'utf8'), 'old');
  assert.deepEqual(left(dir), ['agy.exe']);
});

test('without the manifest it says so in plain words (there is no pinned Windows build)', async () => {
  await assert.rejects(downloadAgyExe(undefined, path.join(tmpDir('agy-'), 'agy.exe'), served(EXE)), /Google's list of releases could not be read/);
});
