import crypto from 'node:crypto';

// Authenticator codes (RFC 6238 TOTP over RFC 4226 HOTP) for vault fields of type "totp" (launchpad/server/vault.ts, and
// server/onevault.ts in Kriya One). No Kriya imports: the launchpad image copies this file as it does server/screen.ts.
// The secret stays in the vault; only the current code goes to the code that types it.

export type Totp = { secret: string; digits: number; period: number; algorithm: 'SHA1' | 'SHA256' | 'SHA512' };

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[\s-]/g, '').replace(/=+$/, '');
  if (!clean || /[^A-Z2-7]/.test(clean)) throw new Error('not a base32 secret');
  let bits = 0;
  let acc = 0;
  const out: number[] = [];
  for (const c of clean) {
    acc = (acc << 5) | B32.indexOf(c);
    bits += 5;
    if (bits >= 8) {
      out.push((acc >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function base32Encode(b: Buffer): string {
  let bits = 0;
  let acc = 0;
  let out = '';
  for (const byte of b) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(acc >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits) out += B32[(acc << (5 - bits)) & 31];
  return out;
}

/**
 * What the user pastes: the base32 secret a site shows under its QR code ("JBSW Y3DP …"), or the QR code's
 * otpauth://totp/…?secret=…&digits=…&period=…&algorithm=… link. Throws a plain message on anything else.
 */
export function parseTotp(raw: string): Totp {
  const s = raw.trim();
  let secret = s;
  let digits = 6;
  let period = 30;
  let algorithm: Totp['algorithm'] = 'SHA1';
  if (/^otpauth:/i.test(s)) {
    let u: URL;
    try {
      u = new URL(s);
    } catch {
      throw new Error('that otpauth:// link is not valid');
    }
    if (u.host.toLowerCase() !== 'totp') throw new Error('only time-based (TOTP) authenticator codes are supported');
    secret = u.searchParams.get('secret') ?? '';
    digits = Number(u.searchParams.get('digits') ?? 6);
    period = Number(u.searchParams.get('period') ?? 30);
    const alg = (u.searchParams.get('algorithm') ?? 'SHA1').toUpperCase();
    if (alg !== 'SHA1' && alg !== 'SHA256' && alg !== 'SHA512') throw new Error(`unsupported algorithm ${alg}`);
    algorithm = alg;
  }
  if (![6, 7, 8].includes(digits)) throw new Error('an authenticator code has 6 to 8 digits');
  if (!Number.isInteger(period) || period < 10 || period > 300) throw new Error('the code period must be 10 to 300 seconds');
  let key: Buffer;
  try {
    key = base32Decode(secret);
  } catch {
    throw new Error('the authenticator secret must be the base32 key (letters A–Z and digits 2–7) or an otpauth:// link');
  }
  if (key.length < 10) throw new Error('that authenticator secret is too short');
  return { secret: base32Encode(key), digits, period, algorithm };
}

export function hotp(key: Buffer, counter: number, digits = 6, algorithm: Totp['algorithm'] = 'SHA1'): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = crypto.createHmac(algorithm.toLowerCase(), key).update(msg).digest();
  const off = mac[mac.length - 1]! & 0x0f;
  const bin = ((mac[off]! & 0x7f) << 24) | (mac[off + 1]! << 16) | (mac[off + 2]! << 8) | mac[off + 3]!;
  return String(bin % 10 ** digits).padStart(digits, '0');
}

/** The code at `at` (ms) and how many seconds it stays valid. */
export function totpNow(t: Totp, at = Date.now()): { code: string; validFor: number } {
  const step = Math.floor(at / 1000 / t.period);
  return { code: hotp(base32Decode(t.secret), step, t.digits, t.algorithm), validFor: t.period - (Math.floor(at / 1000) % t.period) };
}
