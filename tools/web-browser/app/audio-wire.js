// The live view's sound on the wire (GET api/audio): a binary stream of messages, each [type u8][length u32 BE][payload].
// Used by the server (lib/audio.mjs packs) and the live view (app/audio.js reads); plain ES module, no DOM.
//   HEAD  the OpusHead packet (the decoder's description), sent first and again when the encoder restarts
//   AUDIO a batch of Opus packets (20 ms each): [seq u32 BE: the first packet's number][count u8] then count × [len u16 BE][bytes]
//   STATE a JSON object ({error})
//   PING  empty, keeps idle proxies from closing the stream
export const HEAD = 1, AUDIO = 2, STATE = 3, PING = 0;

/** One message: Uint8Array. */
export function pack(type, payload = new Uint8Array(0)) {
  const m = new Uint8Array(5 + payload.length);
  m[0] = type;
  new DataView(m.buffer).setUint32(1, payload.length);
  m.set(payload, 5);
  return m;
}

/** An AUDIO message from Opus packets (Uint8Array/Buffer), the first one numbered seq. */
export function packAudio(seq, packets) {
  const len = 5 + packets.reduce((a, p) => a + 2 + p.length, 0);
  const b = new Uint8Array(len);
  const v = new DataView(b.buffer);
  v.setUint32(0, seq >>> 0);
  b[4] = packets.length;
  let o = 5;
  for (const p of packets) { v.setUint16(o, p.length); b.set(p, o + 2); o += 2 + p.length; }
  return pack(AUDIO, b);
}

/** An AUDIO payload → {seq, packets: [Uint8Array]}. */
export function unpackAudio(payload) {
  const v = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const seq = v.getUint32(0), n = payload[4], packets = [];
  let o = 5;
  for (let i = 0; i < n && o + 2 <= payload.length; i++) {
    const l = v.getUint16(o);
    packets.push(payload.subarray(o + 2, o + 2 + l));
    o += 2 + l;
  }
  return { seq, packets };
}

/** Bytes as they arrive (any split) → whole messages: push(chunk) returns [{type, payload}]. */
export class WireReader {
  constructor() { this.buf = new Uint8Array(0); }
  push(chunk) {
    if (this.buf.length) { const b = new Uint8Array(this.buf.length + chunk.length); b.set(this.buf); b.set(chunk, this.buf.length); this.buf = b; } else this.buf = chunk;
    const out = [];
    let o = 0;
    while (this.buf.length - o >= 5) {
      const len = new DataView(this.buf.buffer, this.buf.byteOffset + o + 1, 4).getUint32(0);
      if (this.buf.length - o - 5 < len) break;
      out.push({ type: this.buf[o], payload: this.buf.slice(o + 5, o + 5 + len) });
      o += 5 + len;
    }
    this.buf = this.buf.subarray(o);
    return out;
  }
}
