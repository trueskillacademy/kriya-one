// Loaded into the server of a review copy: what it wants to reach outside is refused with plain words and written down, so
// that the person is told. The wall is the box around it (no network at all); this file only says what was tried.
import dns from 'node:dns';
import fs from 'node:fs';
import net from 'node:net';

const FILE = process.env.KRIYA_HELD_FILE;
const said = new Set();
export function note(where) {
  const w = String(where ?? '').replace(/^\w+:\/\//, '').replace(/[/?#].*$/, '').slice(0, 120);
  if (!FILE || !w || said.has(w) || said.size > 50) return;
  said.add(w);
  try {
    fs.appendFileSync(FILE, `${JSON.stringify({ to: w })}\n`);
  } catch {}
}
const here = (h) => !h || h === 'localhost' || h === '::1' || /^127\./.test(h) || h === '0.0.0.0' || h === '::';
const refusal = (h) => Object.assign(new Error(`Held back: this is a review copy, it can’t reach ${h}.`), { code: 'EHELDBACK', hostname: h });

const lookup = dns.lookup;
dns.lookup = (h, o, f) => {
  const done = typeof o === 'function' ? o : f;
  if (here(h) || net.isIP(h)) return lookup(h, o, f);
  note(h);
  process.nextTick(done, refusal(h));
};
const promised = dns.promises.lookup;
dns.promises.lookup = (h, o) => (here(h) || net.isIP(h) ? promised(h, o) : (note(h), Promise.reject(refusal(h))));

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...a) {
  const o = Array.isArray(a[0]) ? a[0][0] : a[0];
  const host = typeof o === 'object' ? o?.host : typeof a[1] === 'string' ? a[1] : '';
  if (typeof o === 'object' && o?.path) return connect.apply(this, a);
  if (net.isIP(host ?? '') && !here(host)) {
    note(host);
    process.nextTick(() => this.destroy(refusal(host)));
    return this;
  }
  return connect.apply(this, a);
};
