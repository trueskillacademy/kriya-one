// A fake phone for the tests: an adbd on a TCP port that speaks the real wire protocol (lib/adb.mjs's Parser/packet:
// CNXN, AUTH with a token, OPEN/OKAY/WRTE/CLSE with flow control), with
//   exec:/shell: commands answered by `onCommand(cmd)` (a string/Buffer, or null = unknown → empty),
//   sync: pushes kept in `files`,
//   localabstract:scrcpy_* a scripted scrcpy server (video packets from `video`, control messages kept in `controls`).
// Every command it ran is in `commands`.
import crypto from 'node:crypto';
import net from 'node:net';
import { A, Parser, VERSION, packet } from '../lib/adb.mjs';

export async function fakeAdbd({ auth = true, onCommand = () => '', video = null, maxdata = 4096 } = {}) {
  const S = { commands: [], files: new Map(), controls: [], keys: [], conns: 0, scrcpy: null, onCommand, video };
  const socks = new Set();
  const server = net.createServer((sock) => {
    if (S.gone) return void sock.destroy(); // switched off
    S.conns++;
    socks.add(sock);
    sock.on('close', () => { socks.delete(sock); if ([...streams.values()].some((st) => S.scrcpy?.sockets.includes(st))) S.scrcpy.closed = true; });
    const streams = new Map();
    let nextId = 100;
    let authed = !auth;
    let token = crypto.randomBytes(20);
    const send = (cmd, a0, a1, data) => { if (!sock.destroyed) sock.write(packet(cmd, a0, a1, data)); };
    const parser = new Parser(async (m) => {
      if (m.cmd === A.CNXN) {
        if (authed) return send(A.CNXN, VERSION, maxdata, Buffer.from('device::ro.product.name=fake;ro.product.model=Fake phone;features=cmd\0'));
        return send(A.AUTH, 1, 0, token);
      }
      if (m.cmd === A.AUTH) {
        if (m.arg0 === 2) { // a signature: we don't know the key yet (like a fresh phone) → ask again
          S.signatures = (S.signatures ?? 0) + 1;
          if (S.knownKey) {
            const ok = crypto.publicDecrypt({ key: S.knownKey, padding: crypto.constants.RSA_PKCS1_PADDING }, m.data).subarray(-20).equals(token);
            if (ok) { authed = true; return send(A.CNXN, VERSION, maxdata, Buffer.from('device::ro.product.name=fake;\0')); }
          }
          token = crypto.randomBytes(20);
          return send(A.AUTH, 1, 0, token);
        }
        if (m.arg0 === 3) { S.publicKey = m.data.toString().replace(/\0$/, ''); authed = true; return send(A.CNXN, VERSION, maxdata, Buffer.from('device::ro.product.name=fake;\0')); }
      }
      if (!authed) return;
      if (m.cmd === A.OPEN) {
        const service = m.data.toString().replace(/\0$/, '');
        const local = nextId++;
        const st = { local, remote: m.arg0, service, inflight: false, queue: [], buf: Buffer.alloc(0), onData: null };
        const write = (data) => { st.queue.push(Buffer.from(data)); flush(st); };
        const flush = (s) => {
          if (s.inflight || !s.queue.length) return;
          let d = s.queue.shift();
          if (d.length > maxdata) { s.queue.unshift(d.subarray(maxdata)); d = d.subarray(0, maxdata); }
          s.inflight = true;
          send(A.WRTE, s.local, s.remote, d);
        };
        st.flush = () => flush(st);
        st.write = write;
        st.close = () => { const fin = () => { if (st.inflight || st.queue.length) return setTimeout(fin, 5); streams.delete(local); send(A.CLSE, local, st.remote); }; fin(); };
        if (service.startsWith('exec:') || service.startsWith('shell:')) {
          const cmd = service.replace(/^(exec|shell):/, '');
          S.commands.push(cmd);
          if (/com\.genymobile\.scrcpy\.Server/.test(cmd)) {
            const scid = /scid=([0-9a-f]+)/.exec(cmd)?.[1];
            if (S.scrcpy) S.scrcpy.closed = true; // started anew (with sound, without)
            S.scrcpy = { scid, sockets: [], cmd, audio: /audio=true/.test(cmd) };
            streams.set(local, st);
            send(A.OKAY, local, st.remote);
            st.onData = () => {};
            return;
          }
          let out = await S.onCommand(cmd, S);
          if (out == null) out = '';
          streams.set(local, st);
          send(A.OKAY, local, st.remote);
          if (out.length) write(out);
          return st.close();
        }
        if (service === 'sync:') {
          streams.set(local, st);
          send(A.OKAY, local, st.remote);
          let cur = null;
          st.onData = (d) => {
            st.buf = Buffer.concat([st.buf, d]);
            for (;;) {
              if (st.buf.length < 8) return;
              const id = st.buf.subarray(0, 4).toString();
              const n = st.buf.readUInt32LE(4);
              if (id === 'DONE') { st.buf = st.buf.subarray(8); S.files.set(cur.path, Buffer.concat(cur.parts)); write(Buffer.concat([Buffer.from('OKAY'), Buffer.alloc(4)])); continue; }
              if (st.buf.length < 8 + n) return;
              const body = st.buf.subarray(8, 8 + n);
              st.buf = st.buf.subarray(8 + n);
              if (id === 'SEND') { const s = body.toString(); cur = { path: s.slice(0, s.lastIndexOf(',')), mode: Number(s.slice(s.lastIndexOf(',') + 1)), parts: [] }; }
              else if (id === 'DATA') cur.parts.push(Buffer.from(body));
              else if (id === 'QUIT') return st.close();
            }
          };
          return;
        }
        const ab = /^localabstract:scrcpy_([0-9a-f]+)$/.exec(service);
        if (ab && S.scrcpy && S.scrcpy.scid === ab[1]) {
          streams.set(local, st);
          send(A.OKAY, local, st.remote);
          const n = S.scrcpy.sockets.push(st);
          const want = S.scrcpy.audio ? 3 : 2;
          if (n === 1) write(Buffer.from([0])); // dummy byte
          if (n === want) startScrcpy(S, S.scrcpy.sockets);
          if (n === want) st.onData = (d) => { S.controls.push(Buffer.from(d)); };
          return;
        }
        return send(A.CLSE, 0, m.arg0); // refused
      }
      const st = streams.get(m.arg1);
      if (!st) return;
      if (m.cmd === A.OKAY) { st.inflight = false; st.flush(); }
      else if (m.cmd === A.WRTE) { send(A.OKAY, st.local, st.remote); st.onData?.(m.data); }
      else if (m.cmd === A.CLSE) { streams.delete(st.local); if (S.scrcpy?.sockets.includes(st)) S.scrcpy.closed = true; }
    });
    sock.on('data', (c) => { try { parser.push(c); } catch { sock.destroy(); } });
    sock.on('error', () => {});
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  S.port = server.address().port;
  S.close = () => new Promise((r) => { server.close(r); for (const s of socks) s.destroy(); });
  S.drop = () => { for (const s of socks) s.destroy(); }; // the device goes away (a stop)
  S.server = server;
  return S;
}

// The scrcpy server's side: device name, codec, a session packet, then the scripted packets (config/key/delta).
function startScrcpy(S, [video]) {
  const name = Buffer.alloc(64);
  name.write('Fake phone');
  const codec = Buffer.alloc(4);
  codec.writeUInt32BE(0x68323634);
  video.write(Buffer.concat([name, codec]));
  let v = S.video ?? { w: 720, h: 1280, packets: [] };
  const size = (x) => {
    const session = Buffer.alloc(12);
    session[0] = 0x80;
    session.writeUInt32BE(x.w, 4);
    session.writeUInt32BE(x.h, 8);
    video.write(session);
  };
  size(v);
  S.sendPacket = (p) => {
    const h = Buffer.alloc(12);
    let flags = BigInt(p.pts ?? 0);
    if (p.config) flags |= 1n << 62n;
    if (p.key) flags |= 1n << 61n;
    h.writeBigUInt64BE(flags, 0);
    h.writeUInt32BE(p.data.length, 8);
    video.write(Buffer.concat([h, p.data]));
  };
  let i = 0;
  let now = v;
  const mine = S.scrcpy;
  const tick = () => {
    if (mine.closed) return;
    // `S.video` is another one: the phone was turned. A new session, as scrcpy's, in the same stream.
    if (S.video && S.video !== now) (now = v = S.video), size(v), (i = 0);
    if (!v.packets.length) return;
    S.sendPacket(v.packets[i % v.packets.length]);
    i++;
    if (i < v.packets.length || v.loop) setTimeout(tick, v.intervalMs ?? 0);
  };
  tick();
}
