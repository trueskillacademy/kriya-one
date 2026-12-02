// The device's screen as H.264, and touch/keys/text into it, through scrcpy's server (Apache-2.0, vendor/), started
// over adb: push the jar, `app_process … com.genymobile.scrcpy.Server <version> tunnel_forward=true …`, then open its
// sockets as adb streams (localabstract:scrcpy_<scid>): video, then audio (when on), then control. No adb forward and
// no extra host port: everything rides the one adb connection.
// Wire format (scrcpy v4+/v5, doc/develop.md "Protocol"): dummy byte + 64-byte device name on the first socket; per
// stream the codec id (u32); on video a 12-byte session packet (MSB set; width, height) per capture session; then
// media packets with a 12-byte header: flags + PTS (u64: bit 63 clear, bit 62 config packet, bit 61 key frame) and
// the payload size (u32).
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';

export const VERSION = '5.0.1';
export const JAR = path.join(import.meta.dirname, '..', 'vendor', `scrcpy-server-v${VERSION}`);
const REMOTE_JAR = '/data/local/tmp/kriya-scrcpy-server.jar';

// ---------------------------------------------------------------- control messages (client → device)
export const MSG = { KEYCODE: 0, TEXT: 1, TOUCH: 2, SCROLL: 3, BACK_OR_SCREEN_ON: 4, EXPAND_NOTIFICATIONS: 5, COLLAPSE_PANELS: 7, START_APP: 16, RESET_VIDEO: 17 };
export const MOTION = { DOWN: 0, UP: 1, MOVE: 2 };
export const KEY = { DOWN: 0, UP: 1 };
const POINTER_MOUSE = 0xffffffffffffffffn; // scrcpy's "mouse" pointer id (-1)
export const POINTER_FINGER = 0xfffffffffffffffen; // -2: a generic finger

/** INJECT_KEYCODE: type, action, keycode u32, repeat u32, metastate u32 (14 bytes). */
export function keyMsg(action, keycode, repeat = 0, meta = 0) {
  const b = Buffer.alloc(14);
  b[0] = MSG.KEYCODE; b[1] = action;
  b.writeUInt32BE(keycode >>> 0, 2); b.writeUInt32BE(repeat >>> 0, 6); b.writeUInt32BE(meta >>> 0, 10);
  return b;
}
/** INJECT_TEXT: type, u32 length, UTF-8 (at most 300 bytes per message). */
export function textMsgs(text) {
  const out = [];
  let rest = String(text);
  while (rest.length) {
    let n = Math.min(rest.length, 300);
    while (Buffer.byteLength(rest.slice(0, n)) > 300) n--;
    const t = Buffer.from(rest.slice(0, n));
    const b = Buffer.alloc(5 + t.length);
    b[0] = MSG.TEXT; b.writeUInt32BE(t.length, 1); t.copy(b, 5);
    out.push(b);
    rest = rest.slice(n);
  }
  return out;
}
/** INJECT_TOUCH_EVENT: type, action, pointer u64, x i32, y i32, w u16, h u16, pressure u16 (0xffff = 1), action button u32, buttons u32 (32 bytes). */
export function touchMsg(action, x, y, w, h, { pointer = POINTER_FINGER, pressure = action === MOTION.UP ? 0 : 1, actionButton = null, buttons = null } = {}) {
  const b = Buffer.alloc(32);
  const mouse = BigInt.asUintN(64, BigInt(pointer)) === POINTER_MOUSE;
  b[0] = MSG.TOUCH; b[1] = action;
  b.writeBigUInt64BE(BigInt.asUintN(64, BigInt(pointer)), 2);
  b.writeInt32BE(Math.round(x), 10); b.writeInt32BE(Math.round(y), 14);
  b.writeUInt16BE(w, 18); b.writeUInt16BE(h, 20);
  b.writeUInt16BE(u16fp(Math.max(0, Math.min(1, pressure))) & 0xffff, 22);
  b.writeUInt32BE(actionButton ?? (mouse ? 1 : 0), 24); b.writeUInt32BE(buttons ?? (mouse && action !== MOTION.UP ? 1 : 0), 28);
  return b;
}
/** scrcpy's sc_float_to_u16fp / sc_float_to_i16fp: [0,1] → u16 (1.0 = 0xffff), [-1,1] → i16 (-1 = -0x8000, 1 = 0x7fff). */
function u16fp(f) { return f >= 1 ? 0xffff : Math.round(f * 0x10000); }
export function toI16fp(f) { const i = Math.round(Math.max(-1, Math.min(1, f)) * 0x8000); return Math.max(-0x8000, Math.min(0x7fff, i)); }
/** INJECT_SCROLL_EVENT: type, x i32, y i32, w u16, h u16, hscroll i16, vscroll i16 (-16..16 as fixed point), buttons u32 (21 bytes). */
export function scrollMsg(x, y, w, h, hscroll, vscroll, buttons = 0) {
  const b = Buffer.alloc(21);
  b[0] = MSG.SCROLL;
  b.writeInt32BE(Math.round(x), 1); b.writeInt32BE(Math.round(y), 5);
  b.writeUInt16BE(w, 9); b.writeUInt16BE(h, 11);
  b.writeInt16BE(toI16fp(hscroll / 16), 13); b.writeInt16BE(toI16fp(vscroll / 16), 15);
  b.writeUInt32BE(buttons >>> 0, 17);
  return b;
}
export const backOrScreenOn = (action) => Buffer.from([MSG.BACK_OR_SCREEN_ON, action]);

// ---------------------------------------------------------------- video stream (device → client)
export const CODEC = { 0x68323634: 'h264', 0x68323635: 'h265', 0x00617631: 'av1', 0x6f707573: 'opus', 0x00616163: 'aac', 0x00726177: 'raw' };
const FLAG_CONFIG = 1n << 62n;
const FLAG_KEY = 1n << 61n;
const PTS_MASK = FLAG_KEY - 1n;

/** Parse one 12-byte header: {session: {w, h}} or {config, key, pts, size}. */
export function parseHeader(h) {
  if (h[0] & 0x80) return { session: true, w: h.readUInt32BE(4), h: h.readUInt32BE(8) };
  const v = h.readBigUInt64BE(0);
  return { session: false, config: !!(v & FLAG_CONFIG), key: !!(v & FLAG_KEY), pts: Number(v & PTS_MASK), size: h.readUInt32BE(8) };
}

/** The codec string WebCodecs wants for an H.264 config packet (Annex B SPS): "avc1.PPCCLL". */
export function avcCodec(config) {
  for (let i = 0; i + 4 < config.length; i++) {
    const sc3 = config[i] === 0 && config[i + 1] === 0 && config[i + 2] === 1;
    if (sc3 && (config[i + 3] & 0x1f) === 7) return `avc1.${[config[i + 4], config[i + 5], config[i + 6]].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
  }
  return 'avc1.42e01f';
}

/**
 * A running scrcpy server on the device: emits 'session' {w, h}, 'config' {data, codec}, 'frame' {data, key, pts},
 * 'audio' {data, config, pts} and 'close'. Methods send control messages. One per device at a time (scid-scoped).
 */
export class Mirror extends EventEmitter {
  constructor(adb, opts = {}) {
    super();
    this.adb = adb;
    this.opts = { maxSize: 1280, bitRate: 4_000_000, maxFps: 30, audio: false, ...opts };
    this.scid = (Math.random() * 0x7fffffff) >>> 0;
    this.size = null;
    this.config = null;
    this.lastKey = null;
    this.closed = false;
  }
  get name() { return `scrcpy_${this.scid.toString(16).padStart(8, '0')}`; }

  async start() {
    const jar = fs.readFileSync(this.opts.jar ?? JAR);
    const have = (await this.adb.sh(`stat -c %s ${REMOTE_JAR} 2>/dev/null`)).trim();
    if (Number(have) !== jar.length) {
      await this.adb.sh(`rm -f ${REMOTE_JAR}`);
      await this.adb.push(jar, REMOTE_JAR);
    }
    // Android 14+ refuses to load code from a writable file (adbd creates pushed files 0666 here).
    await this.adb.sh(`chmod 0444 ${REMOTE_JAR}`);
    const args = [
      `scid=${this.scid.toString(16).padStart(8, '0')}`, 'tunnel_forward=true', 'log_level=warn', `audio=${this.opts.audio}`, 'control=true',
      'video_codec=h264', `max_size=${this.opts.maxSize}`, `video_bit_rate=${this.opts.bitRate}`, `max_fps=${this.opts.maxFps}`,
      'cleanup=true', 'power_off_on_close=false', 'clipboard_autosync=false', 'stay_awake=true',
      ...(this.opts.audio ? ['audio_codec=opus', 'audio_bit_rate=64000'] : []),
    ];
    this.server = await this.adb.open(`shell:CLASSPATH=${REMOTE_JAR} app_process / com.genymobile.scrcpy.Server ${VERSION} ${args.join(' ')}`);
    let log = '';
    this.server.on('data', (d) => { log = (log + d.toString()).slice(-2000); });
    this.server.on('close', () => this.stop());
    // The server opens its socket a moment after it starts: retry until the video socket answers with its dummy byte.
    let video;
    for (let i = 0; i < 50 && !video; i++) {
      try { video = await this.adb.open(`localabstract:${this.name}`); } catch { await new Promise((r) => setTimeout(r, 100)); }
      if (this.closed) throw new Error(`scrcpy stopped: ${log.trim().slice(-300)}`);
    }
    if (!video) throw new Error(`scrcpy did not start: ${log.trim().slice(-300) || 'no output'}`);
    this.video = video;
    try {
      await video.read(1); // dummy byte
      // The other sockets first: the server sends the device name only once all of them are connected.
      if (this.opts.audio) this.audioSock = await this.adb.open(`localabstract:${this.name}`);
      this.control = await this.adb.open(`localabstract:${this.name}`);
      this.deviceName = (await video.read(64)).toString().replace(/\0.*$/s, '');
      const codec = (await video.read(4)).readUInt32BE(0);
      if (CODEC[codec] !== 'h264') throw new Error(`unexpected video codec 0x${codec.toString(16)}`);
    } catch (e) {
      this.stop();
      throw new Error(`scrcpy stopped: ${log.trim().slice(-300) || e.message}`);
    }
    this.control.on('data', () => {}); // device messages (clipboard): ignored
    for (const s of [video, this.audioSock, this.control].filter(Boolean)) s.on('close', () => this.stop());
    this._readVideo().catch(() => this.stop());
    if (this.audioSock) this._readAudio().catch(() => {});
    return this;
  }

  async _readVideo() {
    for (;;) {
      const h = parseHeader(await this.video.read(12));
      if (h.session) { this.size = { w: h.w, h: h.h }; this.emit('session', this.size); continue; }
      const data = await this.video.read(h.size);
      if (h.config) { this.config = { data, codec: avcCodec(data) }; this.emit('config', this.config); continue; }
      const f = { data, key: h.key, pts: h.pts };
      if (h.key) this.lastKey = f;
      this.emit('frame', f);
    }
  }
  async _readAudio() {
    const codec = (await this.audioSock.read(4)).readUInt32BE(0);
    this.audioCodec = CODEC[codec] ?? 'unknown';
    for (;;) {
      const h = parseHeader(await this.audioSock.read(12));
      const data = await this.audioSock.read(h.size);
      this.emit('audio', { data, config: h.config, pts: h.pts });
    }
  }

  send(buf) { if (!this.closed && this.control) return this.control.write(buf).catch(() => {}); }
  /** x, y in 0..1 of the screen. */
  touch(action, x, y, pointer) {
    if (!this.size) return;
    return this.send(touchMsg(action, x * this.size.w, y * this.size.h, this.size.w, this.size.h, { pointer }));
  }
  scroll(x, y, dx, dy) { if (this.size) return this.send(scrollMsg(x * this.size.w, y * this.size.h, this.size.w, this.size.h, dx, dy)); }
  key(keycode, meta = 0) { return Promise.all([this.send(keyMsg(KEY.DOWN, keycode, 0, meta)), this.send(keyMsg(KEY.UP, keycode, 0, meta))]); }
  text(t) { return Promise.all(textMsgs(t).map((m) => this.send(m))); }
  /** A new viewer: the encoder restarts, so a config packet and a key frame come at once. */
  resetVideo() { return this.send(Buffer.from([MSG.RESET_VIDEO])); }

  stop() {
    if (this.closed) return;
    this.closed = true;
    for (const s of [this.video, this.audioSock, this.control, this.server]) s?.close();
    this.emit('close');
  }
}
