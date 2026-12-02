// A small ADB client in plain Node (no adb binary, no dependency): the wire protocol adbd speaks on a TCP transport
// (Cuttlefish's 127.0.0.1:6520 on the host; from the agent container host.docker.internal:6520).
//   CNXN / AUTH (RSA, the key kept in the tool's state) / OPEN / OKAY / WRTE / CLSE, one TCP connection, many streams.
// Services used: exec:<cmd> (binary-safe output, no pty), shell:<cmd>, sync: (push), localabstract:<name> (scrcpy).
// The protocol: https://android.googlesource.com/platform/packages/modules/adb/+/refs/heads/main/protocol.txt
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

export const A = { SYNC: 0x434e5953, CNXN: 0x4e584e43, AUTH: 0x48545541, OPEN: 0x4e45504f, OKAY: 0x59414b4f, CLSE: 0x45534c43, WRTE: 0x45545257, STLS: 0x534c5453 };
const NAME = Object.fromEntries(Object.entries(A).map(([k, v]) => [v, k]));
export const VERSION = 0x01000001; // checksums skipped
const MAXDATA = 256 * 1024;
const DEBUG = process.env.ADB_DEBUG === '1';
const AUTH_TOKEN = 1, AUTH_SIGNATURE = 2, AUTH_RSAPUBLICKEY = 3;

/** One message: 24-byte header (little endian) + payload. */
export function packet(cmd, arg0, arg1, data = Buffer.alloc(0)) {
  const d = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const h = Buffer.alloc(24);
  h.writeUInt32LE(cmd, 0);
  h.writeUInt32LE(arg0 >>> 0, 4);
  h.writeUInt32LE(arg1 >>> 0, 8);
  h.writeUInt32LE(d.length, 12);
  let sum = 0;
  for (const b of d) sum = (sum + b) >>> 0;
  h.writeUInt32LE(sum, 16); // older adbd checks it; newer ignores it
  h.writeUInt32LE((cmd ^ 0xffffffff) >>> 0, 20);
  return Buffer.concat([h, d]);
}

/** Splits a byte stream into messages. */
export class Parser {
  constructor(on) { this.on = on; this.buf = Buffer.alloc(0); }
  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    while (this.buf.length >= 24) {
      const cmd = this.buf.readUInt32LE(0);
      if (((cmd ^ 0xffffffff) >>> 0) !== this.buf.readUInt32LE(20)) throw new Error('adb: bad message magic');
      const len = this.buf.readUInt32LE(12);
      if (len > 16 * 1024 * 1024) throw new Error('adb: message too big');
      if (this.buf.length < 24 + len) break;
      this.on({ cmd, arg0: this.buf.readUInt32LE(4), arg1: this.buf.readUInt32LE(8), data: this.buf.subarray(24, 24 + len) });
      this.buf = this.buf.subarray(24 + len);
    }
  }
}

// ---------------------------------------------------------------- the RSA key (adbkey), Android's public key format
const SHA1_PREFIX = Buffer.from('3021300906052b0e03021a05000414', 'hex');
const big = (b) => BigInt(`0x${b.toString('hex') || '0'}`);
/** Android's RSAPublicKey: u32 len (words), u32 n0inv, u32 n[64], u32 rr[64], u32 e, little endian, base64. */
export function androidPublicKey(keyObject, name = 'kriya@android-device') {
  const jwk = keyObject.export({ format: 'jwk' });
  const n = big(Buffer.from(jwk.n, 'base64url'));
  const e = Number(big(Buffer.from(jwk.e, 'base64url')));
  const words = 64; // 2048 bits
  const r32 = 1n << 32n;
  const r = 1n << 2048n;
  const rr = (r * r) % n;
  // n0inv = -1 / n[0] mod 2^32
  let inv = 1n;
  const n0 = n % r32;
  for (let i = 0; i < 32; i++) inv = (inv * (2n - n0 * inv)) % r32;
  const n0inv = (r32 - inv) % r32;
  const out = Buffer.alloc(4 + 4 + words * 4 * 2 + 4);
  out.writeUInt32LE(words, 0);
  out.writeUInt32LE(Number(n0inv), 4);
  const le = (v, off) => { for (let i = 0; i < words; i++) { out.writeUInt32LE(Number(v % r32), off + i * 4); v /= r32; } };
  le(n, 8);
  le(rr, 8 + words * 4);
  out.writeUInt32LE(e, 8 + words * 8);
  return `${out.toString('base64')} ${name}`;
}

/** The tool's adb key: <dir>/adbkey (PKCS#8 PEM), made on first use. */
export function loadKey(dir) {
  const f = path.join(dir, 'adbkey');
  try { return crypto.createPrivateKey(fs.readFileSync(f)); } catch {}
  fs.mkdirSync(dir, { recursive: true });
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, publicExponent: 65537 });
  fs.writeFileSync(f, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
  return privateKey;
}
/** The signature adbd expects for an AUTH token: PKCS#1 v1.5 over SHA-1's DigestInfo with the token as the digest. */
export const signToken = (key, token) => crypto.privateEncrypt({ key, padding: crypto.constants.RSA_PKCS1_PADDING }, Buffer.concat([SHA1_PREFIX, token]));

// ---------------------------------------------------------------- streams
export class Stream extends EventEmitter {
  constructor(conn, local) {
    super();
    this.conn = conn;
    this.local = local;
    this.remote = 0;
    this.closed = false;
    this.waiting = null; // the OKAY for our last WRTE
    this.queue = [];
    this.chunks = [];
    this.want = null; // read(n)
  }
  _data(d) {
    if (this.listenerCount('data')) this.emit('data', d);
    else { this.chunks.push(d); this._pump(); }
  }
  _pump() {
    if (!this.want) return;
    const have = this.chunks.reduce((s, c) => s + c.length, 0);
    if (have < this.want.n && !this.closed) return;
    const all = Buffer.concat(this.chunks);
    const w = this.want;
    this.want = null;
    if (all.length < w.n) { this.chunks = [all]; return w.reject(new Error('adb: stream closed')); }
    this.chunks = all.length > w.n ? [all.subarray(w.n)] : [];
    w.resolve(all.subarray(0, w.n));
  }
  /** Exactly n bytes (for framed protocols: scrcpy, sync). */
  read(n) {
    return new Promise((resolve, reject) => { this.want = { n, resolve, reject }; this._pump(); });
  }
  /** Write, respecting adb's flow control (one WRTE in flight per stream). */
  write(data) {
    const d = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const parts = [];
    for (let i = 0; i < d.length; i += this.conn.maxdata) parts.push(d.subarray(i, i + this.conn.maxdata));
    if (!parts.length) return Promise.resolve();
    return Promise.all(parts.map((p) => new Promise((resolve, reject) => { this.queue.push({ p, resolve, reject }); this._flush(); })));
  }
  _flush() {
    if (this.waiting || this.closed || !this.queue.length) return;
    const w = this.queue.shift();
    this.waiting = w;
    this.conn._send(A.WRTE, this.local, this.remote, w.p);
  }
  _okay() {
    const w = this.waiting;
    this.waiting = null;
    w?.resolve();
    this._flush();
  }
  close() {
    if (this.closed) return;
    this.conn._send(A.CLSE, this.local, this.remote);
    this._closed();
  }
  _closed() {
    if (this.closed) return;
    this.closed = true;
    this.conn.streams.delete(this.local);
    const e = new Error('adb: stream closed');
    this.waiting?.reject(e);
    for (const q of this.queue) q.reject(e);
    this.queue = [];
    this._pump();
    this.emit('close');
  }
  /** Everything until the device closes the stream. */
  all() {
    return new Promise((resolve) => {
      const parts = [...this.chunks];
      this.chunks = [];
      if (this.closed) return resolve(Buffer.concat(parts));
      this.on('data', (d) => parts.push(d));
      this.once('close', () => resolve(Buffer.concat(parts)));
    });
  }
}

// ---------------------------------------------------------------- the connection
/**
 * new Adb({host, port, keyDir}); await adb.connect(); adb.exec('getprop ro.product.model') → Buffer.
 * `connect` resolves with the device banner ("device::ro.product.name=…").
 */
export class Adb extends EventEmitter {
  constructor({ host = '127.0.0.1', port = 6520, keyDir = null, timeoutMs = 8000 } = {}) {
    super();
    Object.assign(this, { host, port: Number(port), keyDir, timeoutMs });
    this.sock = null;
    this.streams = new Map();
    this.nextId = 1;
    this.maxdata = MAXDATA;
    this.banner = null;
    this.ready = null;
  }
  get connected() { return !!this.sock && !this.sock.destroyed && !!this.banner; }

  connect() {
    if (this.ready) return this.ready;
    this.ready = new Promise((resolve, reject) => {
      const key = this.keyDir ? loadKey(this.keyDir) : crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
      let signed = false;
      const sock = net.connect({ host: this.host, port: this.port });
      this.sock = sock;
      sock.setNoDelay(true);
      const timer = setTimeout(() => fail(new Error(`adb: no answer from ${this.host}:${this.port} (is the device running and the port allowed?)`)), this.timeoutMs);
      const fail = (e) => { clearTimeout(timer); this.ready = null; sock.destroy(); reject(e); };
      const parser = new Parser((m) => {
        if (m.cmd === A.CNXN) {
          clearTimeout(timer);
          this.maxdata = Math.min(MAXDATA, m.arg1 || MAXDATA);
          this.banner = m.data.toString().replace(/\0+$/, '');
          return resolve(this.banner);
        }
        if (m.cmd === A.AUTH && m.arg0 === AUTH_TOKEN) {
          if (!signed) { signed = true; return this._send(A.AUTH, AUTH_SIGNATURE, 0, signToken(key, m.data)); }
          // The device does not know the key: offer it (a phone asks its user; Cuttlefish userdebug accepts it).
          return this._send(A.AUTH, AUTH_RSAPUBLICKEY, 0, Buffer.from(`${androidPublicKey(key)}\0`));
        }
        if (m.cmd === A.STLS) return fail(new Error('adb: the device asks for TLS (wireless debugging pairing); use its classic TCP port'));
        this._message(m);
      });
      sock.on('data', (c) => { try { parser.push(c); } catch (e) { sock.destroy(e); } });
      sock.on('error', (e) => fail(new Error(`adb: ${e.code === 'ECONNREFUSED' ? `nothing listens on ${this.host}:${this.port} (device stopped?)` : e.message}`)));
      sock.on('close', () => {
        clearTimeout(timer);
        this.banner = null;
        this.ready = null;
        for (const s of [...this.streams.values()]) s._closed();
        this.emit('close');
      });
      sock.on('connect', () => this._send(A.CNXN, VERSION, MAXDATA, Buffer.from('host::features=cmd\0')));
    });
    return this.ready;
  }

  close() { this.sock?.destroy(); }

  _send(cmd, a0, a1, data) {
    if (DEBUG) console.error(`adb > ${commandName(cmd)} ${a0} ${a1} ${data?.length ?? 0}${cmd === A.OPEN ? ` ${String(data).slice(0, 60)}` : ''}`);
    if (this.sock && !this.sock.destroyed) this.sock.write(packet(cmd, a0, a1, data));
  }

  _message(m) {
    if (DEBUG) console.error(`adb < ${commandName(m.cmd)} ${m.arg0} ${m.arg1} ${m.data.length}`);
    const s = this.streams.get(m.arg1);
    if (m.cmd === A.OKAY) {
      if (!s) return;
      if (!s.remote) { s.remote = m.arg0; s.emit('open'); } else s._okay();
    } else if (m.cmd === A.WRTE) {
      if (!s) return this._send(A.CLSE, 0, m.arg0);
      this._send(A.OKAY, s.local, s.remote || m.arg0);
      s._data(Buffer.from(m.data));
    } else if (m.cmd === A.CLSE) {
      if (s && !s.remote) s.emit('refused');
      s?._closed();
    }
  }

  /** Open a service stream ("exec:ls", "shell:", "sync:", "localabstract:scrcpy_1234"). */
  async open(service) {
    await this.connect();
    const s = new Stream(this, this.nextId++);
    this.streams.set(s.local, s);
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => { s._closed(); reject(new Error(`adb: ${service.split(':')[0]}: no answer`)); }, this.timeoutMs);
      s.once('open', () => { clearTimeout(t); resolve(); });
      s.once('refused', () => { clearTimeout(t); reject(new Error(`adb: refused: ${service.slice(0, 80)}`)); });
      this._send(A.OPEN, s.local, 0, Buffer.from(`${service}\0`));
    });
    return s;
  }

  /** Run a command, its stdout+stderr as a Buffer (exec: is binary safe: screencap -p, cat). */
  async exec(cmd, { timeoutMs = 60000 } = {}) {
    const s = await this.open(`exec:${cmd}`);
    let t;
    const out = await Promise.race([s.all(), new Promise((_, rej) => { t = setTimeout(() => { s.close(); rej(new Error(`adb: timed out: ${cmd.slice(0, 60)}`)); }, timeoutMs); })]);
    clearTimeout(t);
    return out;
  }
  async sh(cmd, opts) { return (await this.exec(cmd, opts)).toString('utf8'); }

  /** Push bytes to a file on the device (sync: SEND path,mode / DATA* / DONE mtime). */
  async push(data, remotePath, mode = 0o644) {
    const s = await this.open('sync:');
    const req = (id, payload) => {
      const p = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
      const h = Buffer.alloc(8);
      h.write(id, 0, 'ascii');
      h.writeUInt32LE(p.length, 4);
      return Buffer.concat([h, p]);
    };
    await s.write(req('SEND', `${remotePath},${0o100000 | mode}`));
    const CH = 64 * 1024;
    for (let i = 0; i < data.length; i += CH) await s.write(req('DATA', data.subarray(i, i + CH)));
    const done = Buffer.alloc(8);
    done.write('DONE', 0, 'ascii');
    done.writeUInt32LE(Math.floor(Date.now() / 1000), 4);
    await s.write(done);
    const h = await s.read(8);
    const id = h.subarray(0, 4).toString('ascii');
    const len = h.readUInt32LE(4);
    if (id === 'FAIL') { const why = (await s.read(len)).toString(); s.close(); throw new Error(`adb push: ${why}`); }
    s.write(req('QUIT', Buffer.alloc(0))).catch(() => {}); // adbd ends the service without an OKAY for it
    s.close();
    if (id !== 'OKAY') throw new Error(`adb push: unexpected ${id}`);
    return data.length;
  }
}

export const commandName = (c) => NAME[c] ?? `0x${c.toString(16)}`;
