// lib/scrcpy.mjs: the control messages byte for byte against scrcpy v5.0.1's own serialization tests
// (app/tests/test_control_msg_serialize.c), the stream headers, the codec string, and Mirror end to end over the fake
// adbd: the jar pushed read-only, the server command, the socket order (video, control; the name only once all are
// open), session/config/key/delta packets as events, and touch/key/text/reset going out on the control socket.
// Usage: node test/scrcpy-test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Adb } from '../lib/adb.mjs';
import { JAR, KEY, MOTION, Mirror, POINTER_FINGER, avcCodec, keyMsg, parseHeader, scrollMsg, textMsgs, touchMsg } from '../lib/scrcpy.mjs';
import { fakeAdbd } from './fake-adbd.mjs';

let failed = 0;
const check = async (what, fn) => {
  try { await fn(); console.log(`PASS ${what}`); } catch (e) { failed++; console.log(`FAIL ${what}\n  ${e.stack}`); }
};
const hex = (b) => Buffer.from(b).toString('hex');

await check('INJECT_KEYCODE (upstream vector: UP, ENTER, repeat 5, SHIFT_ON|SHIFT_LEFT_ON)', () => {
  assert.equal(hex(keyMsg(KEY.UP, 66, 5, 0x41)), hex([0, 0x01, 0, 0, 0, 0x42, 0, 0, 0, 5, 0, 0, 0, 0x41]));
});
await check('INJECT_TEXT (upstream vector "hello, world!"; long text split at 300 bytes, never inside a character)', () => {
  assert.equal(hex(textMsgs('hello, world!')[0]), hex([1, 0, 0, 0, 0x0d, ...Buffer.from('hello, world!')]));
  const long = textMsgs('a'.repeat(299) + 'é' + 'b'.repeat(10));
  assert.equal(long.length, 2);
  assert.equal(long[0].readUInt32BE(1), 299);
  assert.equal(long[1].subarray(5).toString(), 'é' + 'b'.repeat(10));
});
await check('INJECT_TOUCH_EVENT (upstream vector: DOWN, pointer 0x1234567887654321, 100,200 of 1080x1920, pressure 1, primary button)', () => {
  const m = touchMsg(MOTION.DOWN, 100, 200, 1080, 1920, { pointer: 0x1234567887654321n, pressure: 1, actionButton: 1, buttons: 1 });
  assert.equal(hex(m), hex([2, 0, 0x12, 0x34, 0x56, 0x78, 0x87, 0x65, 0x43, 0x21, 0, 0, 0, 0x64, 0, 0, 0, 0xc8, 0x04, 0x38, 0x07, 0x80, 0xff, 0xff, 0, 0, 0, 1, 0, 0, 0, 1]));
  const up = touchMsg(MOTION.UP, 10, 20, 720, 1280);
  assert.equal(up.readBigUInt64BE(2), POINTER_FINGER);
  assert.equal(up.readUInt16BE(22), 0); // no pressure on release
});
await check('INJECT_SCROLL_EVENT (upstream vector: 260,1026 of 1080x1920, h 16, v -16, buttons 1)', () => {
  assert.equal(hex(scrollMsg(260, 1026, 1080, 1920, 16, -16, 1)), hex([3, 0, 0, 1, 4, 0, 0, 4, 2, 4, 0x38, 7, 0x80, 0x7f, 0xff, 0x80, 0, 0, 0, 0, 1]));
});
await check('headers: session packet, config/key flags and PTS', () => {
  const s = Buffer.alloc(12); s[0] = 0x80; s.writeUInt32BE(720, 4); s.writeUInt32BE(1280, 8);
  assert.deepEqual(parseHeader(s), { session: true, w: 720, h: 1280 });
  const k = Buffer.alloc(12); k.writeBigUInt64BE((1n << 61n) | 123456n, 0); k.writeUInt32BE(999, 8);
  assert.deepEqual(parseHeader(k), { session: false, config: false, key: true, pts: 123456, size: 999 });
  const c = Buffer.alloc(12); c.writeBigUInt64BE(1n << 62n, 0);
  assert.equal(parseHeader(c).config, true);
});
await check('avcCodec: profile/constraints/level from the SPS (as recorded from the Cuttlefish encoder)', () => {
  assert.equal(avcCodec(Buffer.from('0000000167428029abcdef', 'hex')), 'avc1.428029');
  assert.equal(avcCodec(Buffer.from('00000001 6742c029 aabb 00000001 68ce3c80'.replace(/ /g, ''), 'hex')), 'avc1.42c029');
  assert.equal(avcCodec(Buffer.from('000001674d401f', 'hex')), 'avc1.4d401f');
});

// ---------------------------------------------------------------- Mirror over the fake adbd
const sps = Buffer.from('000000016742c029aa00000168ce3c80', 'hex');
const video = { w: 720, h: 1280, packets: [{ config: true, data: sps }, { key: true, pts: 1, data: Buffer.alloc(5000, 1) }, { pts: 2, data: Buffer.alloc(300, 2) }, { pts: 3, data: Buffer.alloc(300, 3) }] };
const dev = await fakeAdbd({ auth: false, video, onCommand: (cmd) => (cmd.startsWith('stat -c %s') ? '' : '') });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scrcpy-test-'));
const adb = new Adb({ host: '127.0.0.1', port: dev.port, keyDir: tmp });

await check('Mirror: pushes the jar, makes it read-only, starts the server with tunnel_forward and its scid', async () => {
  const m = new Mirror(adb);
  const ev = { session: null, config: null, frames: [] };
  m.on('session', (s) => (ev.session = s));
  m.on('config', (c) => (ev.config = c));
  m.on('frame', (f) => ev.frames.push(f));
  await m.start();
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(dev.files.get('/data/local/tmp/kriya-scrcpy-server.jar').equals(fs.readFileSync(JAR)));
  assert.ok(dev.commands.includes('chmod 0444 /data/local/tmp/kriya-scrcpy-server.jar'));
  assert.match(dev.scrcpy.cmd, /^CLASSPATH=\/data\/local\/tmp\/kriya-scrcpy-server\.jar app_process \/ com\.genymobile\.scrcpy\.Server 5\.0\.1 scid=[0-9a-f]{8} tunnel_forward=true .*video_codec=h264/);
  assert.equal(m.deviceName, 'Fake phone');
  assert.deepEqual(ev.session, { w: 720, h: 1280 });
  assert.equal(ev.config.codec, 'avc1.42c029');
  assert.deepEqual(ev.frames.map((f) => [f.key, f.data.length]), [[true, 5000], [false, 300], [false, 300]]);
  assert.equal(m.lastKey.data.length, 5000);

  await m.touch(MOTION.DOWN, 0.5, 0.25);
  await m.key(4);
  await m.text('hi');
  await m.scroll(0.5, 0.5, 0, -2);
  await m.resetVideo();
  await new Promise((r) => setTimeout(r, 100));
  const all = Buffer.concat(dev.controls);
  const touch = all.subarray(0, 32);
  assert.equal(touch[0], 2);
  assert.equal(touch.readInt32BE(10), 360);
  assert.equal(touch.readInt32BE(14), 320);
  assert.equal(touch.readUInt16BE(18), 720);
  assert.equal(hex(all.subarray(32, 46)), hex(keyMsg(KEY.DOWN, 4)));
  assert.equal(hex(all.subarray(46, 60)), hex(keyMsg(KEY.UP, 4)));
  assert.equal(hex(all.subarray(60, 67)), hex([1, 0, 0, 0, 2, 0x68, 0x69]));
  assert.equal(all[67], 3);
  assert.equal(all.at(-1), 17); // RESET_VIDEO
  m.stop();
});

await check('Mirror: the jar is not pushed again when the device has it', async () => {
  dev.files.clear();
  dev.onCommand = (cmd) => (cmd.startsWith('stat -c %s') ? `${fs.statSync(JAR).size}\n` : '');
  const m = new Mirror(adb);
  await m.start();
  assert.equal(dev.files.size, 0);
  m.stop();
});

await check('Mirror: the server dying before its socket opens is an error with its output, not a hang', async () => {
  const d2 = await fakeAdbd({ auth: false, onCommand: () => '' });
  d2.scrcpyOff = true;
  const a2 = new Adb({ host: '127.0.0.1', port: d2.port, keyDir: tmp });
  const m = new Mirror(a2, { jar: JAR });
  // A fake that never serves the socket: make the server stream close at once.
  const orig = a2.open.bind(a2);
  a2.open = async (svc) => { const s = await orig(svc); if (svc.startsWith('shell:CLASSPATH')) setTimeout(() => s.close(), 20); return s; };
  const t0 = Date.now();
  await assert.rejects(m.start(), /scrcpy (stopped|did not start)/);
  assert.ok(Date.now() - t0 < 8000);
  a2.close();
  await d2.close();
});

adb.close();
await dev.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
