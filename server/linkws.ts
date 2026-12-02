import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import type http from 'node:http';
import type { Duplex } from 'node:stream';

// A small WebSocket server side (RFC 6455) for the phone link (phonelink.ts): the handshake, text and binary messages
// (fragmented ones too), ping/pong and close, with a size limit per message. No extensions (no permessage-deflate):
// the video is already compressed and the JSON is small. No dependency: the launchpad has none for this.

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/** Refuse an upgrade with a plain HTTP answer (the client sees the status). */
export function refuse(socket: Duplex, status: number, message: string) {
  const body = JSON.stringify({ error: message });
  const reason = ({ 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 426: 'Upgrade Required', 429: 'Too Many Requests' } as Record<number, string>)[status] ?? 'Error';
  socket.end(`HTTP/1.1 ${status} ${reason}\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`);
}

export interface WsOptions {
  /** The subprotocol to answer with (it must be one the client offered; the caller checks). */
  protocol?: string;
  maxText?: number;
  maxBinary?: number;
}

/** Accept the upgrade: answers 101 and returns the connection, or null (and a 4xx) when the request isn't one. */
export function accept(req: http.IncomingMessage, socket: Duplex, head: Buffer, opts: WsOptions = {}): WsConn | null {
  const key = req.headers['sec-websocket-key'];
  if (String(req.headers.upgrade ?? '').toLowerCase() !== 'websocket' || typeof key !== 'string' || req.headers['sec-websocket-version'] !== '13') {
    refuse(socket, 426, 'a WebSocket (version 13) upgrade is required');
    return null;
  }
  const acceptKey = crypto.createHash('sha1').update(key + GUID).digest('base64');
  socket.write(['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade', `Sec-WebSocket-Accept: ${acceptKey}`, ...(opts.protocol ? [`Sec-WebSocket-Protocol: ${opts.protocol}`] : []), '', ''].join('\r\n'));
  return new WsConn(socket, head, opts);
}

/** The subprotocols a client offered. */
export const offered = (req: http.IncomingMessage) => String(req.headers['sec-websocket-protocol'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/**
 * One connection. Events: 'text' (string), 'binary' (Buffer), 'close' (code, reason), 'pong'. send()/sendBinary()
 * return false when it is closed; `buffered` is what the socket has not written yet (for backpressure).
 */
export class WsConn extends EventEmitter {
  closed = false;
  private buf: Buffer = Buffer.alloc(0);
  private frag: { op: number; parts: Buffer[]; size: number } | null = null;
  private readonly maxText: number;
  private readonly maxBinary: number;
  private readonly socket: Duplex;

  constructor(socket: Duplex, head: Buffer, opts: WsOptions) {
    super();
    this.socket = socket;
    this.maxText = opts.maxText ?? 1024 * 1024;
    this.maxBinary = opts.maxBinary ?? 1024 * 1024;
    (socket as any).setNoDelay?.(true);
    socket.on('data', (d: Buffer) => this.onData(d));
    socket.on('close', () => this.gone(1006, 'connection lost'));
    socket.on('error', () => this.gone(1006, 'connection error'));
    if (head?.length) queueMicrotask(() => this.onData(head));
  }

  get buffered() {
    return (this.socket as any).writableLength ?? 0;
  }

  private gone(code: number, reason: string) {
    if (this.closed) return;
    this.closed = true;
    this.socket.destroy();
    this.emit('close', code, reason);
  }

  private frame(op: number, payload: Buffer) {
    const n = payload.length;
    const head = n < 126 ? Buffer.from([0x80 | op, n]) : n < 65536 ? Buffer.from([0x80 | op, 126, n >> 8, n & 255]) : Buffer.concat([Buffer.from([0x80 | op, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; })()]);
    this.socket.write(Buffer.concat([head, payload]));
  }

  send(text: string) {
    if (this.closed) return false;
    this.frame(1, Buffer.from(text));
    return true;
  }

  sendBinary(data: Buffer) {
    if (this.closed) return false;
    this.frame(2, data);
    return true;
  }

  ping(data = Buffer.alloc(0)) {
    if (!this.closed) this.frame(9, data);
  }

  close(code = 1000, reason = '') {
    if (this.closed) return;
    const r = Buffer.from(reason.slice(0, 120));
    const p = Buffer.alloc(2 + r.length);
    p.writeUInt16BE(code);
    r.copy(p, 2);
    try {
      this.frame(8, p);
    } catch {}
    this.closed = true;
    (this.socket as any).end?.();
    setTimeout(() => this.socket.destroy(), 1000).unref();
    this.emit('close', code, reason);
  }

  private onData(d: Buffer) {
    if (this.closed) return;
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    for (;;) {
      if (this.buf.length < 2) return;
      const b0 = this.buf[0]!, b1 = this.buf[1]!;
      const fin = (b0 & 0x80) !== 0, op = b0 & 0x0f, masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f, off = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        const big = this.buf.readBigUInt64BE(2);
        if (big > BigInt(Math.max(this.maxText, this.maxBinary))) return this.close(4413, 'message too big');
        len = Number(big);
        off = 10;
      }
      // Clients mask every frame (RFC 6455 5.1); a reserved bit set means an extension we didn't agree to.
      if (!masked || b0 & 0x70) return this.close(1002, 'protocol error');
      const limit = op === 1 || (op === 0 && this.frag?.op === 1) ? this.maxText : op === 2 || op === 0 ? this.maxBinary : 125;
      if (len + (op === 0 ? (this.frag?.size ?? 0) : 0) > limit) return this.close(op >= 8 ? 1002 : 4413, 'message too big');
      if (this.buf.length < off + 4 + len) return;
      const mask = this.buf.subarray(off, off + 4);
      const payload = Buffer.from(this.buf.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < payload.length; i++) payload[i]! ^= mask[i & 3]!;
      this.buf = this.buf.subarray(off + 4 + len);
      if (op === 8) {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
        const reason = payload.subarray(2).toString();
        if (!this.closed) {
          try {
            this.frame(8, payload.subarray(0, 2));
          } catch {}
          this.closed = true;
          (this.socket as any).end?.();
          this.emit('close', code, reason);
        }
        return;
      }
      if (op === 9) {
        this.frame(10, payload);
        continue;
      }
      if (op === 10) {
        this.emit('pong', payload);
        continue;
      }
      if (op === 1 || op === 2) {
        if (this.frag) return this.close(1002, 'protocol error');
        if (fin) this.deliver(op, payload);
        else this.frag = { op, parts: [payload], size: payload.length };
        continue;
      }
      if (op === 0) {
        if (!this.frag) return this.close(1002, 'protocol error');
        this.frag.parts.push(payload);
        this.frag.size += payload.length;
        if (fin) {
          const f = this.frag;
          this.frag = null;
          this.deliver(f.op, Buffer.concat(f.parts));
        }
        continue;
      }
      return this.close(1002, 'protocol error');
    }
  }

  private deliver(op: number, payload: Buffer) {
    if (op === 1) this.emit('text', payload.toString('utf8'));
    else this.emit('binary', payload);
  }
}
