import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import type http from 'node:http';
import type { Duplex } from 'node:stream';

// A small RFC 6455 WebSocket server, enough for the voice session (text + binary messages, fragmentation, ping/pong,
// close), so upa keeps its zero-dependency HTTP stack. No extensions (no permessage-deflate): audio doesn't compress.

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export class WsError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

/** Refuse an upgrade with a plain HTTP response. */
export function refuseUpgrade(socket: Duplex, status: number, message: string) {
  const body = JSON.stringify({ error: message });
  const reason = status === 401 ? 'Unauthorized' : status === 404 ? 'Not Found' : status === 403 ? 'Forbidden' : 'Bad Request';
  socket.end(`HTTP/1.1 ${status} ${reason}\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`);
}

export interface WsSocket {
  on(e: 'text', fn: (text: string) => void): this;
  on(e: 'binary', fn: (data: Buffer) => void): this;
  on(e: 'close', fn: (code: number, reason: string) => void): this;
}

export class WsSocket extends EventEmitter {
  private socket: Duplex;
  private buf: Buffer = Buffer.alloc(0);
  private frags: Buffer[] = [];
  private fragOp = 0;
  private fragSize = 0;
  private closed = false;
  private maxMessage: number;
  private pinger: NodeJS.Timeout;
  private alive = true;

  constructor(socket: Duplex, opts: { maxMessage?: number; pingMs?: number; head?: Buffer } = {}) {
    super();
    this.socket = socket;
    this.maxMessage = opts.maxMessage ?? 4 * 1024 * 1024;
    socket.on('data', (d: Buffer) => this.onData(d));
    socket.on('close', () => this.finish(1006, 'connection lost'));
    socket.on('error', () => this.finish(1006, 'connection error'));
    // Pings keep proxies (tailscale serve, mobile NATs) from dropping an idle session, and find dead peers.
    this.pinger = setInterval(() => {
      if (!this.alive) return this.terminate();
      this.alive = false;
      this.frame(0x9, Buffer.alloc(0));
    }, opts.pingMs ?? 25_000);
    this.pinger.unref();
    // Bytes that came with the upgrade request: handled once the caller has attached its listeners.
    const head = opts.head;
    if (head?.length) process.nextTick(() => this.onData(head));
  }

  get isOpen() {
    return !this.closed;
  }

  /** Bytes queued in the socket (backpressure). */
  get buffered() {
    return (this.socket as { writableLength?: number }).writableLength ?? 0;
  }

  send(data: string | Buffer | object) {
    if (this.closed) return false;
    if (Buffer.isBuffer(data)) return this.frame(0x2, data);
    return this.frame(0x1, Buffer.from(typeof data === 'string' ? data : JSON.stringify(data)));
  }

  close(code = 1000, reason = '') {
    if (this.closed) return;
    const r = Buffer.from(reason.slice(0, 120));
    const payload = Buffer.alloc(2 + r.length);
    payload.writeUInt16BE(code, 0);
    r.copy(payload, 2);
    this.frame(0x8, payload);
    this.socket.end();
    this.finish(code, reason);
  }

  terminate() {
    this.socket.destroy();
    this.finish(1006, 'terminated');
  }

  private finish(code: number, reason: string) {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.pinger);
    this.emit('close', code, reason);
  }

  private frame(op: number, payload: Buffer) {
    if (this.closed && op !== 0x8) return false;
    const n = payload.length;
    const head = n < 126 ? Buffer.alloc(2) : n < 65536 ? Buffer.alloc(4) : Buffer.alloc(10);
    head[0] = 0x80 | op;
    if (n < 126) head[1] = n;
    else if (n < 65536) {
      head[1] = 126;
      head.writeUInt16BE(n, 2);
    } else {
      head[1] = 127;
      head.writeBigUInt64BE(BigInt(n), 2);
    }
    try {
      this.socket.write(Buffer.concat([head, payload]));
      return true;
    } catch {
      return false;
    }
  }

  private onData(d: Buffer) {
    this.alive = true;
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    for (;;) {
      if (this.buf.length < 2) return;
      const b0 = this.buf[0]!;
      const b1 = this.buf[1]!;
      const fin = (b0 & 0x80) !== 0;
      const op = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let off = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        const big = this.buf.readBigUInt64BE(2);
        if (big > BigInt(this.maxMessage)) return this.close(1009, 'message too big');
        len = Number(big);
        off = 10;
      }
      // Clients must mask (RFC 6455 §5.1).
      if (!masked) return this.close(1002, 'unmasked frame');
      if (len > this.maxMessage) return this.close(1009, 'message too big');
      if (this.buf.length < off + 4 + len) return;
      const mask = this.buf.subarray(off, off + 4);
      const payload = Buffer.from(this.buf.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < payload.length; i++) payload[i]! ^= mask[i & 3]!;
      this.buf = this.buf.subarray(off + 4 + len);
      if (op >= 0x8) {
        if (op === 0x8) {
          const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
          const reason = payload.subarray(2).toString('utf8');
          if (!this.closed) {
            this.frame(0x8, payload.subarray(0, 2));
            this.socket.end();
          }
          return this.finish(code, reason);
        }
        if (op === 0x9) this.frame(0xa, payload);
        continue;
      }
      if (op !== 0) {
        if (this.frags.length) return this.close(1002, 'new message inside a fragmented one');
        this.fragOp = op;
      } else if (!this.frags.length) return this.close(1002, 'continuation without a start');
      this.fragSize += payload.length;
      if (this.fragSize > this.maxMessage) return this.close(1009, 'message too big');
      this.frags.push(payload);
      if (!fin) continue;
      const msg = this.frags.length === 1 ? this.frags[0]! : Buffer.concat(this.frags);
      const kind = this.fragOp;
      this.frags = [];
      this.fragSize = 0;
      if (kind === 0x1) this.emit('text', msg.toString('utf8'));
      else if (kind === 0x2) this.emit('binary', msg);
      else return this.close(1003, 'unsupported opcode');
    }
  }
}

/** Complete the handshake for an `upgrade` request; throws WsError when it isn't a valid WebSocket request. */
export function acceptUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer, opts: { maxMessage?: number; pingMs?: number } = {}): WsSocket {
  const key = req.headers['sec-websocket-key'];
  if (req.method !== 'GET' || String(req.headers.upgrade ?? '').toLowerCase() !== 'websocket' || typeof key !== 'string' || !key) throw new WsError('not a WebSocket request');
  if (req.headers['sec-websocket-version'] !== '13') throw new WsError('WebSocket version 13 only', 426);
  const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
  const lines = ['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade', `Sec-WebSocket-Accept: ${accept}`];
  // Browsers can't set headers on a WebSocket, so a client may offer a subprotocol; echo the first one back.
  const proto = String(req.headers['sec-websocket-protocol'] ?? '').split(',')[0]?.trim();
  if (proto) lines.push(`Sec-WebSocket-Protocol: ${proto}`);
  socket.write(lines.join('\r\n') + '\r\n\r\n');
  (socket as { setNoDelay?: (b: boolean) => void }).setNoDelay?.(true);
  return new WsSocket(socket, { ...opts, head });
}
