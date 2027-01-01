import assert from 'node:assert/strict';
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
