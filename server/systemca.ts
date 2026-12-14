import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import tls from 'node:tls';

// NAT-TLS1 · Company networks that inspect TLS (a proxy re-signs every site with the company's own root, which IT
// installs in the OS trust store) broke every download on a corporate Mac: "self-signed certificate in certificate
// chain" for huggingface.co and github.com. Node trusts only its own bundled roots unless told to read the OS store
// (NODE_USE_SYSTEM_CA=1 / --use-system-ca, Node 22.15+/23.8+). So the backend:
//   · at start, adds the OS store's certificates to its default CA list (tls.getCACertificates('system') +
//     tls.setDefaultCACertificates: exactly what NODE_USE_SYSTEM_CA=1 does, whatever started the server);
//   · sets NODE_USE_SYSTEM_CA=1 in its own environment, which its children inherit (safeenv.ts allow-list): npm
//     installing an engine, the Node-based engines and tools Kriya starts;
//   · on a Node without setDefaultCACertificates (Node 22 on an Intel Mac), exports the macOS System keychain and the
//     system roots as a PEM bundle for children (NODE_EXTRA_CA_CERTS), unless the user set their own;
//   · when it still fails, says so naming the proxy (tlsTrustText), never "offline".
// NODE_USE_SYSTEM_CA=0 or KRIYA_SYSTEM_CA=0 turns all of it off.

export type TlsApi = { getCACertificates?: (type?: 'default' | 'system' | 'bundled' | 'extra') => string[]; setDefaultCACertificates?: (certs: string[]) => void };
export type CaReport = { mode: 'off' | 'node' | 'bundle' | 'none'; system: number; bundle?: string; why?: string };

export const wantSystemCa = (env: NodeJS.ProcessEnv = process.env) => env.NODE_USE_SYSTEM_CA !== '0' && env.KRIYA_SYSTEM_CA !== '0';

/** macOS: the System keychain (where IT installs a proxy root) and the system roots, as PEM. */
export function exportMacSystemCa(): string | null {
  try {
    return execFileSync('/usr/bin/security', ['find-certificate', '-a', '-p', '/Library/Keychains/System.keychain', '/System/Library/Keychains/SystemRootCertificates.keychain'], { encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
}

/** Trust the OS store in this process and its children (see the top of this file). Never throws. */
export function applySystemCa(o: { env?: NodeJS.ProcessEnv; tlsApi?: TlsApi; platform?: NodeJS.Platform; bundleFile?: string; exportMac?: () => string | null } = {}): CaReport {
  const env = o.env ?? process.env;
  if (!wantSystemCa(env)) return { mode: 'off', system: 0 };
  const api: TlsApi = o.tlsApi ?? (tls as unknown as TlsApi);
  const platform = o.platform ?? process.platform;
  env.NODE_USE_SYSTEM_CA = '1';
  let system: string[] = [];
  try {
    system = api.getCACertificates?.('system') ?? [];
  } catch {}
  if (api.getCACertificates && api.setDefaultCACertificates) {
    try {
      const def = api.getCACertificates('default');
      const have = new Set(def);
      const add = system.filter((c) => !have.has(c));
      if (add.length) api.setDefaultCACertificates([...def, ...add]);
      return { mode: 'node', system: system.length };
    } catch (e) {
      return { mode: 'none', system: system.length, why: (e as Error).message };
    }
  }
  if (platform === 'darwin' && o.bundleFile) {
    const pem = (o.exportMac ?? exportMacSystemCa)();
    if (pem && /BEGIN CERTIFICATE/.test(pem)) {
      try {
        fs.mkdirSync(path.dirname(o.bundleFile), { recursive: true });
        fs.writeFileSync(o.bundleFile, pem, { mode: 0o644 });
        env.NODE_EXTRA_CA_CERTS ||= o.bundleFile;
        return { mode: 'bundle', system: (pem.match(/BEGIN CERTIFICATE/g) ?? []).length, bundle: o.bundleFile };
      } catch (e) {
        return { mode: 'none', system: 0, why: (e as Error).message };
      }
    }
  }
  return { mode: 'none', system: system.length, why: 'this Node cannot read the system trust store' };
}

const TLS_CODES = /\b(SELF_SIGNED_CERT_IN_CHAIN|DEPTH_ZERO_SELF_SIGNED_CERT|UNABLE_TO_GET_ISSUER_CERT_LOCALLY|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT|CERT_UNTRUSTED)\b/;
const TLS_TEXT = /self[- ]signed certificate in certificate chain|unable to get local issuer certificate|unable to verify the first certificate|SSL certificate problem|certificate verify failed|invalid peer certificate: UnknownIssuer/i;

/** Is this (an error, a fetch error's cause, or a program's output) a certificate the computer doesn't trust? */
export function isTlsTrustError(e: unknown): boolean {
  if (typeof e === 'string') return TLS_CODES.test(e) || TLS_TEXT.test(e);
  for (let x = e as (Error & { code?: string; cause?: unknown; errors?: unknown[] }) | undefined, i = 0; x && i < 5; x = x.cause as typeof x, i++) {
    if ((x.code && TLS_CODES.test(x.code)) || TLS_TEXT.test(String(x.message ?? ''))) return true;
    if (Array.isArray(x.errors) && x.errors.some((y) => isTlsTrustError(y))) return true;
  }
  return false;
}

/** What to tell the user when a secure connection fails its certificate check. */
export const tlsTrustText = (host: string) =>
  `Kriya couldn’t verify the secure connection to ${host} (“self-signed certificate in certificate chain”). This usually means a company network or proxy inspects secure traffic with its own certificate. Kriya trusts the certificates installed on this computer, so ask your IT team to install the proxy’s root certificate in the system trust store (macOS: the System keychain, set to Always Trust; Windows: Trusted Root Certification Authorities; Linux: the system CA bundle), then try again.`;

/** Short form for a line that already names the URL. */
export const TLS_PROXY_HINT = 'a company network or proxy may be inspecting secure traffic: install its root certificate in this computer’s trust store';
