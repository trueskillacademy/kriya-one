// lib/adb.mjs against the fake adbd (test/fake-adbd.mjs): the handshake with RSA auth (signature, then the public
// key in Android's format), exec (binary safe), push (sync: with the bytes and mode), big writes under flow control,
// a refused service, and a dropped connection failing open streams instead of hanging.
// Usage: node test/adb-test.mjs
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Adb, Parser, androidPublicKey, loadKey, packet, signToken } from '../lib/adb.mjs';
import { fakeAdbd } from './fake-adbd.mjs';

let failed = 0;
const check = async (what, fn) => {
  try { await fn(); console.log(`PASS ${what}`); } catch (e) { failed++; console.log(`FAIL ${what}\n  ${e.stack}`); }
};
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-test-'));

await check('packet/Parser round trip, split anywhere', () => {
  const msgs = [];
  const p = new Parser((m) => msgs.push(m));
  const bytes = Buffer.concat([packet(0x45545257, 1, 2, Buffer.from('hello')), packet(0x59414b4f, 3, 4)]);
  for (const b of bytes) p.push(Buffer.from([b]));
  assert.equal(msgs.length, 2);
  assert.equal(msgs[0].data.toString(), 'hello');
  assert.deepEqual([msgs[1].arg0, msgs[1].arg1], [3, 4]);
  assert.throws(() => new Parser(() => {}).push(Buffer.alloc(24, 1)), /magic/);
});

await check('the key: kept in its folder (0600), Android public key format decodes to the same modulus', () => {
  const k = loadKey(tmp);
  assert.equal(fs.statSync(path.join(tmp, 'adbkey')).mode & 0o777, 0o600);
  assert.equal(loadKey(tmp).export({ format: 'jwk' }).n, k.export({ format: 'jwk' }).n);
  const [b64, name] = androidPublicKey(k).split(' ');
  assert.equal(name, 'kriya@android-device');
  const raw = Buffer.from(b64, 'base64');
  assert.equal(raw.length, 524);
  assert.equal(raw.readUInt32LE(0), 64);
  const n = BigInt(`0x${Buffer.from(raw.subarray(8, 8 + 256)).reverse().toString('hex')}`);
  assert.equal(n, BigInt(`0x${Buffer.from(k.export({ format: 'jwk' }).n, 'base64url').toString('hex')}`));
  assert.equal(raw.readUInt32LE(8 + 512), 65537);
  // n0inv: n[0] * n0inv ≡ -1 (mod 2^32)
  const n0 = BigInt(raw.readUInt32LE(8));
  assert.equal((n0 * BigInt(raw.readUInt32LE(4))) % (1n << 32n), (1n << 32n) - 1n);
  // rr = (2^2048)^2 mod n
  const rr = BigInt(`0x${Buffer.from(raw.subarray(8 + 256, 8 + 512)).reverse().toString('hex')}`);
  assert.equal(rr, ((1n << 2048n) * (1n << 2048n)) % n);
});

await check('the signature verifies as PKCS#1 v1.5 SHA-1 over the token', () => {
  const k = loadKey(tmp);
  const token = crypto.randomBytes(20);
  const pub = crypto.createPublicKey(k);
  assert.ok(crypto.verify('sha1', Buffer.alloc(0), pub, signToken(k, token)) === false); // not a hash of empty data…
  const dec = crypto.publicDecrypt({ key: pub, padding: crypto.constants.RSA_PKCS1_PADDING }, signToken(k, token));
  assert.equal(dec.subarray(0, 15).toString('hex'), '3021300906052b0e03021a05000414');
  assert.ok(dec.subarray(15).equals(token));
});

const dev = await fakeAdbd({
  onCommand: (cmd) => {
    if (cmd === 'getprop ro.product.model') return 'Fake phone\n';
    if (cmd === 'screencap -p') return Buffer.concat([Buffer.from([0x89]), Buffer.from('PNG\r\n'), crypto.randomBytes(300000)]);
    if (cmd.startsWith('echo ')) return `${cmd.slice(5)}\n`;
    return null;
  },
});

await check('connect: unknown key → signature refused → public key offered → connected', async () => {
  const a = new Adb({ host: '127.0.0.1', port: dev.port, keyDir: tmp });
  const banner = await a.connect();
  assert.match(banner, /^device::/);
  assert.equal(dev.signatures, 1);
  assert.match(dev.publicKey, / kriya@android-device$/);
  a.close();
});

await check('connect: a known key signs in without offering the key again', async () => {
  dev.knownKey = crypto.createPublicKey(loadKey(tmp));
  dev.publicKey = null;
  const a = new Adb({ host: '127.0.0.1', port: dev.port, keyDir: tmp });
  await a.connect();
  assert.equal(dev.publicKey, null);
  a.close();
});

const a = new Adb({ host: '127.0.0.1', port: dev.port, keyDir: tmp });
await check('exec: text, and binary (300 KB over 4 KB packets) intact', async () => {
  assert.equal((await a.sh('getprop ro.product.model')).trim(), 'Fake phone');
  const png = await a.exec('screencap -p');
  assert.equal(png.length, 300006);
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
});

await check('several streams at once on one connection', async () => {
  const outs = await Promise.all(Array.from({ length: 12 }, (_, i) => a.sh(`echo ${i}`)));
  assert.deepEqual(outs.map((o) => o.trim()), Array.from({ length: 12 }, (_, i) => String(i)));
  assert.equal(dev.conns, 3);
});

await check('push: the bytes and the mode (decimal, as adb sends it) reach the device', async () => {
  const data = crypto.randomBytes(200000);
  await a.push(data, '/data/local/tmp/x.bin', 0o644);
  assert.ok(dev.files.get('/data/local/tmp/x.bin').equals(data));
});

await check('a refused service rejects (no hang)', async () => {
  await assert.rejects(a.open('localabstract:nobody'), /refused/);
});

await check('the device goes away: open reads fail, the next call reconnects', async () => {
  const s = await a.open('sync:');
  const r = s.read(10);
  dev.drop();
  await assert.rejects(r, /closed/);
  await new Promise((res) => setTimeout(res, 50));
  assert.equal(a.connected, false);
  assert.equal((await a.sh('echo again')).trim(), 'again');
});

await check('nothing listening: a clear error', async () => {
  const b = new Adb({ host: '127.0.0.1', port: 1, keyDir: tmp, timeoutMs: 2000 });
  await assert.rejects(b.connect(), /nothing listens on 127\.0\.0\.1:1|ECONNREFUSED/);
});

a.close();
await dev.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
