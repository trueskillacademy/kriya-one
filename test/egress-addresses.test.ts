import assert from 'node:assert/strict';
import dns from 'node:dns';
import http from 'node:http';
import net from 'node:net';
import { test } from 'node:test';
import { classifyAddress, startEgressProxy } from '../server/egressproxy.ts';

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

test('a blocked address stays blocked however it is written', async () => {
  const kinds: Record<string, string[]> = {
    metadata: ['169.254.169.254', '::ffff:169.254.169.254', '::ffff:a9fe:a9fe', '0:0:0:0:0:ffff:a9fe:a9fe', '[::FFFF:A9FE:A9FE]', '64:ff9b::a9fe:a9fe', '2002:a9fe:a9fe::1', '::a9fe:a9fe', 'fd00:0ec2:0::0254', 'fe80::1%eth0', 'febf::1'],
    loopback: ['127.0.0.1', '::1', '0:0:0:0:0:0:0:1', '::1%lo', '::ffff:7f00:1', '::ffff:0:7f00:1', '::127.0.0.1'],
    private: ['::ffff:c0a8:101', '::ffff:a00:1', '64:ff9b::10.0.0.1', '64:ff9b:1::1', 'fc00::1', 'fdff::1', 'fec0::1', 'ff02::1'],
    unspecified: ['::', '0::0', '0.0.0.0', '::ffff:0:0'],
    public: ['104.16.0.1', '::ffff:104.16.0.1', '64:ff9b::6810:1', '2606:4700::1111', '2001:4860:4860:0:0:0:0:8888'],
  };
  for (const [kind, all] of Object.entries(kinds)) for (const a of all) assert.equal(classifyAddress(a), kind, a);
  // For real: a service on this computer, asked for by its IPv4-in-IPv6 address.
  const site = http.createServer((_q, r) => r.end('reached'));
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()));
  const port = (site.address() as net.AddressInfo).port;
  const proxy = await startEgressProxy({ allowLan: false, allow: [], loopbackPorts: [] });
  try {
    for (const host of ['[::ffff:7f00:1]', '[0:0:0:0:0:ffff:7f00:1]', '127.1', '2130706433']) {
      const got = await new Promise<string>((resolve, reject) => {
        const s = net.connect(proxy.port, '127.0.0.1', () => s.write(`CONNECT ${host}:${port} HTTP/1.1\r\n\r\n`));
        s.once('data', (d) => (resolve(String(d)), s.destroy())).on('error', reject);
      });
      assert.match(got, /^HTTP\/1\.1 403/, host);
    }
  } finally {
    await proxy.close();
    site.close();
  }
});
