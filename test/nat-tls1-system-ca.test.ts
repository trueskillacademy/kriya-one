import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { after, test } from 'node:test';

// NAT-TLS1 · On a corporate Mac (a TLS-inspecting proxy), every download said "self-signed certificate in certificate
// chain" (huggingface.co, github.com): Node trusts only its own bundled roots, never the proxy's root that IT
// installed in the OS trust store. Now the backend trusts the OS store too (Node 24: tls.getCACertificates('system'),
// as NODE_USE_SYSTEM_CA=1 does), its children inherit NODE_USE_SYSTEM_CA=1, the service units set it, and when it
// still fails the error names the proxy and what to do, never only "offline".

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'nat-tls1-'));
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));
const sysca = await import('../server/systemca.ts');

/** A throwaway CA and a server certificate it signed (openssl), as a company proxy would present. */
function makeCa() {
  const o = (args: string[]) => execFileSync('openssl', args, { cwd: ROOT, stdio: 'pipe' });
  o(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem', '-days', '2', '-subj', '/CN=Corp Proxy Root (test)']);
  o(['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'srv.key', '-out', 'srv.csr', '-subj', '/CN=localhost']);
  fs.writeFileSync(path.join(ROOT, 'ext.cnf'), 'subjectAltName=DNS:localhost,IP:127.0.0.1\n');
  o(['x509', '-req', '-in', 'srv.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'srv.pem', '-days', '2', '-extfile', 'ext.cnf']);
  return { ca: fs.readFileSync(path.join(ROOT, 'ca.pem'), 'utf8'), key: fs.readFileSync(path.join(ROOT, 'srv.key')), cert: fs.readFileSync(path.join(ROOT, 'srv.pem')) };
}

const get = (port: number) =>
  new Promise<number>((ok, bad) => {
    // agent:false: a fresh TLS context per request, so the process's default CA list is what is checked.
    https.get({ host: '127.0.0.1', port, servername: 'localhost', path: '/', agent: false }, (r) => (r.resume(), ok(r.statusCode ?? 0))).on('error', bad);
  });

test('the backend trusts the OS trust store: a proxy root installed there makes the download work', async () => {
  const { ca, key, cert } = makeCa();
  const srv = https.createServer({ key, cert: Buffer.concat([cert, Buffer.from(ca)]) }, (_q, s) => s.end('ok'));
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as { port: number }).port;
  const keep = tls.getCACertificates('default');
  try {
    // Before: Node's own roots only, as 0.5.1 ran: the corporate proxy's chain is refused.
    const err = await get(port).then(() => null, (e) => e);
    assert.ok(err, 'without the system store the proxy chain must fail');
    assert.ok(sysca.isTlsTrustError(err), `a TLS trust error: ${err?.code} ${err?.message}`);
    // The OS store has the proxy's root (IT installed it): applySystemCa reads it the way NODE_USE_SYSTEM_CA=1 does.
    const env: NodeJS.ProcessEnv = {};
    const rep = sysca.applySystemCa({ env, tlsApi: { getCACertificates: (t?: string) => (t === 'system' ? [ca] : tls.getCACertificates('default')), setDefaultCACertificates: tls.setDefaultCACertificates } });
    assert.equal(rep.mode, 'node');
    assert.equal(rep.system, 1);
    assert.equal(env.NODE_USE_SYSTEM_CA, '1', 'children (npm, engines) inherit it');
    assert.equal(await get(port), 200);
  } finally {
    tls.setDefaultCACertificates(keep);
    srv.close();
  }
});

test('NODE_USE_SYSTEM_CA=0 (or KRIYA_SYSTEM_CA=0) turns it off; a Node without the API falls back to an exported bundle on macOS', () => {
  let set = 0;
  const api = { getCACertificates: () => ['X'], setDefaultCACertificates: () => void set++ };
  assert.equal(sysca.applySystemCa({ env: { NODE_USE_SYSTEM_CA: '0' }, tlsApi: api }).mode, 'off');
  assert.equal(sysca.applySystemCa({ env: { KRIYA_SYSTEM_CA: '0' }, tlsApi: api }).mode, 'off');
  assert.equal(set, 0);
  // Node 22 before setDefaultCACertificates (the Intel Mac lane): the System keychain exported as a PEM bundle for children.
  const env: NodeJS.ProcessEnv = {};
  const bundle = path.join(ROOT, 'system-ca.pem');
  const rep = sysca.applySystemCa({ env, platform: 'darwin', tlsApi: {}, bundleFile: bundle, exportMac: () => '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n' });
  assert.equal(rep.mode, 'bundle');
  assert.equal(env.NODE_EXTRA_CA_CERTS, bundle);
  assert.equal(env.NODE_USE_SYSTEM_CA, '1');
  assert.match(fs.readFileSync(bundle, 'utf8'), /BEGIN CERTIFICATE/);
  // The user's own NODE_EXTRA_CA_CERTS wins.
  const own: NodeJS.ProcessEnv = { NODE_EXTRA_CA_CERTS: '/corp/ca.pem' };
  sysca.applySystemCa({ env: own, platform: 'darwin', tlsApi: {}, bundleFile: bundle, exportMac: () => '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n' });
  assert.equal(own.NODE_EXTRA_CA_CERTS, '/corp/ca.pem');
  // Linux/Windows with no API: nothing to do, said so.
  assert.equal(sysca.applySystemCa({ env: {}, platform: 'linux', tlsApi: {} }).mode, 'none');
});

test('the error names the proxy: fetch causes, npm output and plain messages', () => {
  const fetchErr = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('self-signed certificate in certificate chain'), { code: 'SELF_SIGNED_CERT_IN_CHAIN' }) });
  assert.equal(sysca.isTlsTrustError(fetchErr), true);
  assert.equal(sysca.isTlsTrustError(Object.assign(new Error('x'), { code: 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' })), true);
  assert.equal(sysca.isTlsTrustError('npm error code SELF_SIGNED_CERT_IN_CHAIN\nnpm error errno SELF_SIGNED_CERT_IN_CHAIN'), true);
  assert.equal(sysca.isTlsTrustError('curl: (60) SSL certificate problem: self-signed certificate in certificate chain'), true);
  assert.equal(sysca.isTlsTrustError(Object.assign(new Error('getaddrinfo ENOTFOUND huggingface.co'), { code: 'ENOTFOUND' })), false);
  const t = sysca.tlsTrustText('huggingface.co');
  assert.match(t, /huggingface\.co/);
  assert.match(t, /proxy/i);
  assert.match(t, /trust store|certificate/i);
  assert.doesNotMatch(t, /offline/i);
});

test('children inherit NODE_USE_SYSTEM_CA (safeenv allow-list) and the service units set it', async () => {
  const { scrubbedEnv } = await import('../server/safeenv.ts');
  assert.equal(scrubbedEnv({ NODE_USE_SYSTEM_CA: '1', UPA_PASSWORD: 'x' }).NODE_USE_SYSTEM_CA, '1');
  const ns = await import(path.join(import.meta.dirname, '..', 'scripts', 'native-start.mjs'));
  const o = { name: 't', appRoot: '/app', instanceDir: '/k/t', nodeBin: '/n/bin/node', port: 19700, bind: '127.0.0.1', home: '/home/u' };
  assert.match(ns.renderLaunchdPlist(o), /<key>NODE_USE_SYSTEM_CA<\/key>\s*<string>1<\/string>/);
  assert.match(ns.renderSystemdUnit(o), /^Environment=NODE_USE_SYSTEM_CA=1$/m);
  assert.equal(ns.buildNativeEnv(o, { PATH: '/usr/bin', HOME: '/home/u' }, 'win32').NODE_USE_SYSTEM_CA, '1');
  assert.equal(ns.buildNativeEnv(o, { PATH: '/usr/bin', HOME: '/home/u', NODE_USE_SYSTEM_CA: '0' }, 'linux').NODE_USE_SYSTEM_CA, '0', 'the user can turn it off');
});

test('engine installs: a TLS trust failure is not "offline" and its error names the proxy', async () => {
  Object.assign(process.env, { HOME: path.join(ROOT, 'h'), UPA_HOME: path.join(ROOT, 'data'), UPA_ENGINE_INSTALL: '1', NPM_CONFIG_PREFIX: path.join(ROOT, 'h', '.npm-global'), PATH: '/usr/bin:/bin' });
  const ei = await import('../server/engineinstall.ts');
  const tlsFail = (async () => {
    throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('self-signed certificate in certificate chain'), { code: 'SELF_SIGNED_CERT_IN_CHAIN' }) });
  }) as unknown as typeof fetch;
  const r = await ei.reach('registry.npmjs.org', tlsFail);
  assert.equal(r.ok, false);
  assert.equal(r.tls, true);
  ei._test.fetcher = tlsFail;
  const s = await ei.install('codex', 'test');
  assert.equal(s.state, 'failed');
  assert.match(s.error!, /proxy/i);
  assert.match(s.error!, /registry\.npmjs\.org/);
  assert.equal(ei.online.length >= 1, true, 'online() still answers yes/no for older callers');
});

test('voice model downloads: a TLS trust failure says proxy', async () => {
  const { netDetail } = await import('../server/voicemodels.ts');
  const d = netDetail(Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('self-signed certificate in certificate chain'), { code: 'SELF_SIGNED_CERT_IN_CHAIN' }) }));
  assert.equal(d.code, 'SELF_SIGNED_CERT_IN_CHAIN');
  assert.match(d.message, /proxy/i);
});
