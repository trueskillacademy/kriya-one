import assert from 'node:assert/strict';
import dns from 'node:dns';
import http from 'node:http';
import net from 'node:net';
import { test } from 'node:test';
import { startEgressProxy } from '../server/egressproxy.ts';

// A name with an IPv6 address that doesn't answer and an IPv4 one that does: the proxy reaches it over the second, for
// tunnels and plain HTTP. All of a name's addresses are still checked first, and only the checked ones are used.

test('the proxy tries the next checked address when the first doesn’t answer; one bad address still refuses the name', async () => {
  const site = http.createServer((_q, r) => r.end('reached'));
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()));
  const port = (site.address() as net.AddressInfo).port;
  const names: Record<string, string[]> = { 'two.test': ['::1', '127.0.0.1'], 'mixed.test': ['127.0.0.1', '169.254.169.254'] };
  let lookups = 0;
  const proxy = await startEgressProxy({ allowLan: false, allow: [], loopbackPorts: [port] }, { resolver: async (h) => (lookups++, names[h] ?? []) });
  const tunnel = (host: string) =>
    new Promise<string>((resolve, reject) => {
      const s = net.connect(proxy.port, '127.0.0.1', () => s.write(`CONNECT ${host}:${port} HTTP/1.1\r\n\r\n`));
      let got = '';
      s.on('data', (d) => {
        got += d;
        if (got.endsWith('Established\r\n\r\n')) s.write(`GET / HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
      });
      s.on('close', () => resolve(got));
      s.on('error', reject);
    });
  const plain = (host: string) =>
    new Promise<string>((resolve, reject) =>
      http.get({ host: '127.0.0.1', port: proxy.port, path: `http://${host}:${port}/`, headers: { host } }, (r) => {
        let got = String(r.statusCode);
        r.on('data', (d) => (got += ` ${d}`)).on('end', () => resolve(got));
      }).on('error', reject));
  try {
    assert.match(await tunnel('two.test'), /200 Connection Established[\s\S]*reached/);
    assert.equal(await plain('two.test'), '200 reached');
    assert.equal(lookups, 2, 'looked up once for each request');
    assert.match(await tunnel('mixed.test'), /403 Forbidden[\s\S]*cloud-metadata/);
    assert.match(await plain('mixed.test'), /^403/);
  } finally {
    await proxy.close();
    site.close();
  }
});

test('each request goes only to an address of its own check: no second lookup, no connection kept from an earlier one', async () => {
  const site = (ip: string, port = 0) =>
    new Promise<http.Server>((r) => {
      const s = http.createServer((_q, a) => a.end(ip));
      s.keepAliveTimeout = 30_000;
      s.listen(port, ip, () => r(s));
    });
  const one = await site('127.0.0.1');
  const port = (one.address() as net.AddressInfo).port;
  const two = await site('127.0.0.2', port);
  // The name's answer changes with each lookup: first .1, then .2, then cloud metadata.
  const answers = [['127.0.0.1'], ['127.0.0.2'], ['169.254.169.254']];
  let lookups = 0;
  const proxy = await startEgressProxy({ allowLan: false, allow: [], loopbackPorts: [port] }, { resolver: async () => answers[lookups++]! });
  const agent = new http.Agent({ keepAlive: true });
  const get = () =>
    new Promise<string>((resolve, reject) =>
      http.get({ host: '127.0.0.1', port: proxy.port, path: `http://swap.test:${port}/`, agent }, (r) => {
        let got = `${r.statusCode} `;
        r.on('data', (d) => (got += d)).on('end', () => resolve(got));
      }).on('error', reject));
  const real = dns.lookup;
  const asked: string[] = [];
  (dns as { lookup: unknown }).lookup = (host: string, ...a: unknown[]) => {
    asked.push(host);
    return (real as (...x: unknown[]) => unknown)(host, ...a);
  };
  try {
    assert.equal(await get(), '200 127.0.0.1');
    await new Promise((r) => setTimeout(r, 50)); // a kept connection would be free again by now
    assert.equal(await get(), '200 127.0.0.2', 'the address of this check, not the one before');
    assert.match(await get(), /^403 .*cloud-metadata/);
    assert.equal(lookups, 3, 'one lookup for each request');
    assert.deepEqual(asked.filter((h) => h === 'swap.test'), [], 'the system is never asked again');
  } finally {
    (dns as { lookup: unknown }).lookup = real;
    agent.destroy();
    await proxy.close();
    for (const s of [one, two]) (s.closeAllConnections(), s.close());
  }
});
