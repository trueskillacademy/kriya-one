import dns from 'node:dns';
import https from 'node:https';
import net from 'node:net';

// Who asks. A client's id is an https address, and there lies its own description: its name and the addresses the
// answer may go to (OAuth Client ID Metadata Document; the way of MCP 2026-07-28). Anybody can put one up, so nothing
// in it is trusted: the consent page shows the domain, not only the name. And the address comes from a stranger, so it
// is fetched with guards: public addresses only (also after the name was looked up), no redirects, short, small.

const bad = (m) => Object.assign(new Error(m), { client: true });
const MAX = 16 * 1024;
const HIDDEN = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}]/gu;

export function checkClientId(v) {
  if (typeof v !== 'string' || v.length > 500 || !URL.canParse(v)) throw bad('This client has no proper id.');
  const u = new URL(v);
  const named = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z][a-z0-9-]*$/.test(u.hostname) && !/(^|\.)(localhost|local|internal)$/.test(u.hostname);
  if (u.protocol !== 'https:' || u.href !== v || u.pathname === '/' || u.username || u.password || u.hash || u.port || !named) throw bad('This client’s id is not a public https address.');
  return u;
}

const closed = new net.BlockList();
for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]]) closed.addSubnet(a, n, 'ipv4');
const open6 = new net.BlockList();
open6.addSubnet('2000::', 3, 'ipv6'); // the only public range; what wraps an IPv4 address inside it is shut again
const closed6 = new net.BlockList();
for (const [a, n] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16]]) closed6.addSubnet(a, n, 'ipv6');
export function isPublic(ip) {
  const kind = net.isIP(ip);
  if (kind === 4) return !closed.check(ip, 'ipv4');
  return kind === 6 && open6.check(ip, 'ipv6') && !closed6.check(ip, 'ipv6');
}

/** Used for the connection itself, so the address that was checked is the one that is called. */
const lookup = (host, o, done) =>
  dns.lookup(host, { ...o, all: true }, (e, all) => {
    if (e) return done(e);
    if (!all.length || !all.every((a) => isPublic(a.address))) return done(bad('This client’s address is not public.'));
    if (o.all) done(null, all);
    else done(null, all[0].address, all[0].family);
  });

export const fetchDoc = (url) =>
  new Promise((resolve, reject) => {
    const q = https.get(url, { lookup, agent: false, headers: { accept: 'application/json' }, signal: AbortSignal.timeout(3000) }, (r) => {
      const no = (m) => (r.destroy(), reject(bad(m)));
      if (r.statusCode !== 200) return no('This client’s description could not be read.');
      if (!/^application\/([a-z0-9.-]+\+)?json\b/i.test(r.headers['content-type'] ?? '')) return no('This client’s description is not JSON.');
      const parts = [];
      let n = 0;
      r.on('data', (d) => ((n += d.length) > MAX ? no('This client’s description is too long.') : parts.push(d)));
      r.on('error', reject);
      r.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(parts).toString('utf8')));
        } catch {
          reject(bad('This client’s description is not JSON.'));
        }
      });
    });
    q.on('error', (e) => reject(e.client ? e : bad('This client’s description could not be reached.')));
  });

export function readClient(doc, id) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) || doc.client_id !== id) throw bad('This client’s description belongs to another one.');
  const name = typeof doc.client_name === 'string' ? doc.client_name.normalize('NFC').replace(/\s+/g, ' ').replace(HIDDEN, '').trim().slice(0, 60) : '';
  const uris = doc.redirect_uris;
  if (!name) throw bad('This client does not say its name.');
  if (!Array.isArray(uris) || !uris.length || uris.length > 30 || !uris.every((u) => typeof u === 'string' && u.length <= 500)) throw bad('This client does not say where the answer goes.');
  return { id, name, host: new URL(id).hostname, uris };
}

const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?(\/[^#]*)?$/;
/**
 * The address the answer goes to: letter for letter one the client listed. Only for a program on the person's own
 * computer the port may differ (RFC 8252, 7.3; Claude Code needs it for `localhost` too). https or this computer only.
 */
export function matchRedirect(uris, given) {
  if (typeof given !== 'string' || !URL.canParse(given) || given.includes('#')) return null;
  const u = new URL(given);
  const local = given.match(LOCAL);
  if (local) {
    const same = uris.some((x) => {
      const m = typeof x === 'string' && x.match(LOCAL);
      return m && m[1] === local[1] && (m[3] ?? '/') === (local[3] ?? '/');
    });
    return same ? { uri: given, host: u.host, local: true } : null;
  }
  return u.protocol === 'https:' && !u.username && !u.password && u.hostname !== 'localhost' && uris.includes(given) ? { uri: given, host: u.host, local: false } : null;
}

export function createClients({ fetchDoc: get = fetchDoc, now = Date.now } = {}) {
  const seen = new Map();
  return {
    async get(id) {
      const url = checkClientId(id);
      const had = seen.get(id);
      if (had && had.until > now()) return had.client;
      const client = readClient(await get(url), id);
      if (seen.size >= 200) seen.delete(seen.keys().next().value);
      seen.set(id, { client, until: now() + 10 * 60_000 });
      return client;
    },
  };
}
