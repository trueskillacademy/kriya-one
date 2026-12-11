import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { paths } from './config.ts';
import { isNative } from './runtime.ts';
import { onPath } from './safeenv.ts';

// S1 · OS-protected custody of the vault master key (native mode).
//
// In the container the server (uid upa) and the sessions (uid agent) are different users, so a 0600 .one/vault.key is
// out of the engines' reach. Natively everything runs as the one desktop user, so the key moves into the OS keyring:
//
//   macOS    login Keychain generic password, service `in.getkriya.one.vault.<instance>` (the `security` CLI; the value
//            goes over stdin in `security -i` mode, never argv). Guarded shells cannot reach securityd (S5).
//   Windows  DPAPI (ProtectedData, CurrentUser scope) blob in .one/vault.key.dpapi: useless off this Windows account.
//   Linux    Secret Service (libsecret `secret-tool`, GNOME Keyring / KWallet) when a session keyring is available;
//            otherwise an honest 0600 file fallback (headless boxes), reported as such in Settings → Security.
//
// The key is the same 32 random bytes as before (hex in the keyring). A key still in .one/vault.key is migrated once
// (stored, read back, compared) and only then deleted. KRIYA_ONE_VAULT_KEY_FILE keeps its meaning (a Docker secret or
// a key folder of its own) and wins over the keyring. KRIYA_VAULT_KEYSTORE=file|keychain|dpapi|secret-service forces one.

export type KeyStoreKind = 'macos-keychain' | 'windows-dpapi' | 'linux-secret-service' | 'file' | 'env-file';

export interface KeyStoreStatus {
  kind: KeyStoreKind;
  /** True when the key is held by an OS-protected store (not a plain file next to the vault). */
  osProtected: boolean;
  /** One line for Settings → Security. */
  note: string;
}

export interface KeyStore {
  readonly kind: KeyStoreKind;
  /** Usable on this machine right now (binary present, session keyring reachable). */
  available(): boolean;
  /** The stored 32-byte key, or null when none is stored. Throws when the store failed (not merely empty). */
  get(): Buffer | null;
  /** Store (or replace) the key. Throws when the store refused it. */
  set(key: Buffer): void;
  remove(): void;
}

export type Runner = (file: string, args: string[], input?: string) => { status: number | null; stdout: string; stderr: string; error?: Error };

const defaultRunner: Runner = (file, args, input) => {
  const r = spawnSync(file, args, { encoding: 'utf8', timeout: 15_000, input, windowsHide: true, env: process.env });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error };
};

let runner: Runner = defaultRunner;
/** Tests: replace the process runner (fake `security` / `secret-tool` / PowerShell). */
export function setKeychainRunner(r: Runner | null): void {
  runner = r ?? defaultRunner;
}

/** A short stable id for this Kriya instance (its agent home), so two instances never share a key slot. */
export function instanceId(home: string = paths.home): string {
  return crypto.createHash('sha256').update(path.resolve(home)).digest('hex').slice(0, 12);
}

export const KEYCHAIN_SERVICE_PREFIX = 'in.getkriya.one.vault';
export const serviceName = (home: string = paths.home) => `${KEYCHAIN_SERVICE_PREFIX}.${instanceId(home)}`;
const ACCOUNT = 'vault-master-key';

const RE_HEX_KEY = /^[0-9a-f]{64}$/i;
function parseHexKey(s: string): Buffer | null {
  const t = s.trim();
  return RE_HEX_KEY.test(t) ? Buffer.from(t, 'hex') : null;
}

// ---------------------------------------------------------------- macOS Keychain

const SECURITY_BIN = '/usr/bin/security';
/** Quote one argument for `security -i` (its own shell-like tokenizer: double quotes, backslash escapes). */
const secQuote = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

export function macKeychainStore(home: string = paths.home, bin = process.env.KRIYA_SECURITY_BIN || SECURITY_BIN): KeyStore {
  const svc = serviceName(home);
  return {
    kind: 'macos-keychain',
    available: () => process.platform === 'darwin' || !!process.env.KRIYA_SECURITY_BIN,
    get() {
      const r = runner(bin, ['find-generic-password', '-s', svc, '-a', ACCOUNT, '-w']);
      if (r.error) throw r.error;
      // 44: errSecItemNotFound ("The specified item could not be found in the keychain.")
      if (r.status === 44 || /could not be found/i.test(r.stderr)) return null;
      if (r.status !== 0) throw new Error(`security find-generic-password failed (${r.status}): ${r.stderr.trim()}`);
      const k = parseHexKey(r.stdout);
      if (!k) throw new Error('the Keychain item for the vault key is damaged (not a 32-byte hex key)');
      return k;
    },
    set(key) {
      // `security -i` reads commands from stdin, so the key never shows up in the process list.
      const cmd = `add-generic-password -U -s ${secQuote(svc)} -a ${secQuote(ACCOUNT)} -l ${secQuote('Kriya One vault key')} -w ${secQuote(key.toString('hex'))}\n`;
      const r = runner(bin, ['-i'], cmd);
      if (r.error) throw r.error;
      if (r.status !== 0 || /error|failed/i.test(r.stderr)) throw new Error(`security add-generic-password failed (${r.status}): ${r.stderr.trim()}`);
    },
    remove() {
      runner(bin, ['delete-generic-password', '-s', svc, '-a', ACCOUNT]);
    },
  };
}

// ---------------------------------------------------------------- Windows DPAPI

const PS_PROTECT =
  "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;" +
  '$hex=[Console]::In.ReadLine().Trim();$b=[byte[]]::new($hex.Length/2);' +
  'for($i=0;$i -lt $b.Length;$i++){$b[$i]=[Convert]::ToByte($hex.Substring($i*2,2),16)};' +
  "$e=[Text.Encoding]::UTF8.GetBytes('kriya-one-vault');" +
  '$p=[Security.Cryptography.ProtectedData]::Protect($b,$e,[Security.Cryptography.DataProtectionScope]::CurrentUser);' +
  '[Console]::Out.Write([Convert]::ToBase64String($p))';
const PS_UNPROTECT =
  "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;" +
  '$p=[Convert]::FromBase64String([Console]::In.ReadLine().Trim());' +
  "$e=[Text.Encoding]::UTF8.GetBytes('kriya-one-vault');" +
  '$b=[Security.Cryptography.ProtectedData]::Unprotect($p,$e,[Security.Cryptography.DataProtectionScope]::CurrentUser);' +
  "[Console]::Out.Write(($b|ForEach-Object{$_.ToString('x2')})-join'')";

function powershellBin(): string {
  if (process.env.KRIYA_POWERSHELL_BIN) return process.env.KRIYA_POWERSHELL_BIN;
  const sys = process.env.SystemRoot || 'C:\\Windows';
  const builtin = path.win32.join(sys, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return fs.existsSync(builtin) ? builtin : 'powershell.exe';
}

export function dpapiStore(blobFile: string): KeyStore {
  const ps = () => powershellBin();
  const run = (script: string, input: string) => runner(ps(), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], `${input}\n`);
  return {
    kind: 'windows-dpapi',
    available: () => process.platform === 'win32' || !!process.env.KRIYA_POWERSHELL_BIN,
    get() {
      let blob: string;
      try {
        blob = fs.readFileSync(blobFile, 'utf8').trim();
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw e;
      }
      const r = run(PS_UNPROTECT, blob);
      if (r.error) throw r.error;
      if (r.status !== 0) throw new Error(`DPAPI Unprotect failed (${r.status}): ${r.stderr.trim()}`);
      const k = parseHexKey(r.stdout);
      if (!k) throw new Error('the DPAPI-protected vault key is damaged');
      return k;
    },
    set(key) {
      const r = run(PS_PROTECT, key.toString('hex'));
      if (r.error) throw r.error;
      const out = r.stdout.trim();
      if (r.status !== 0 || !/^[A-Za-z0-9+/=]{40,}$/.test(out)) throw new Error(`DPAPI Protect failed (${r.status}): ${r.stderr.trim()}`);
      fs.mkdirSync(path.dirname(blobFile), { recursive: true, mode: 0o700 });
      const tmp = `${blobFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, out + '\n', { mode: 0o600 });
      fs.renameSync(tmp, blobFile);
    },
    remove() {
      fs.rmSync(blobFile, { force: true });
    },
  };
}

// ---------------------------------------------------------------- Linux Secret Service (libsecret)

export function secretToolStore(home: string = paths.home, bin = process.env.KRIYA_SECRET_TOOL_BIN || onPath('secret-tool') || ''): KeyStore {
  const attrs = ['service', KEYCHAIN_SERVICE_PREFIX, 'instance', instanceId(home), 'account', ACCOUNT];
  return {
    kind: 'linux-secret-service',
    // A session bus is needed to reach the keyring daemon (headless servers have none: honest file fallback).
    available: () => !!bin && fs.existsSync(bin) && !!(process.env.DBUS_SESSION_BUS_ADDRESS || process.env.KRIYA_SECRET_TOOL_BIN),
    get() {
      const r = runner(bin, ['lookup', ...attrs]);
      if (r.error) throw r.error;
      // secret-tool exits 1 with no output for "not found"; a bus/daemon error prints a message.
      if (r.status !== 0) {
        if (!r.stderr.trim()) return null;
        throw new Error(`secret-tool lookup failed: ${r.stderr.trim()}`);
      }
      if (!r.stdout.trim()) return null;
      const k = parseHexKey(r.stdout);
      if (!k) throw new Error('the keyring item for the vault key is damaged (not a 32-byte hex key)');
      return k;
    },
    set(key) {
      const r = runner(bin, ['store', `--label=Kriya One vault key (${instanceId(home)})`, ...attrs], key.toString('hex'));
      if (r.error) throw r.error;
      if (r.status !== 0) throw new Error(`secret-tool store failed (${r.status}): ${r.stderr.trim()}`);
    },
    remove() {
      runner(bin, ['clear', ...attrs]);
    },
  };
}

// ---------------------------------------------------------------- selection

export type ForcedStore = 'auto' | 'file' | 'keychain' | 'dpapi' | 'secret-service';

/**
 * The OS store for the vault key on this machine, or null for the plain-file custody (container, headless Linux
 * without a keyring, KRIYA_VAULT_KEYSTORE=file).
 */
export function osKeyStore(
  dpapiBlob: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = paths.home,
): KeyStore | null {
  const forced = (env.KRIYA_VAULT_KEYSTORE || 'auto').trim().toLowerCase() as ForcedStore;
  if (forced === 'file') return null;
  if (forced === 'keychain') return macKeychainStore(home);
  if (forced === 'dpapi') return dpapiStore(dpapiBlob);
  if (forced === 'secret-service') return secretToolStore(home);
  if (!isNative(env)) return null;
  let s: KeyStore | null = null;
  if (platform === 'darwin') s = macKeychainStore(home);
  else if (platform === 'win32') s = dpapiStore(dpapiBlob);
  else if (platform === 'linux') s = secretToolStore(home);
  // A store for another platform (tests, plans made for a remote OS) is not probed here.
  return s && (platform !== process.platform || s.available()) ? s : null;
}

let lastStatus: KeyStoreStatus | null = null;
export function recordKeyStoreStatus(s: KeyStoreStatus): void {
  lastStatus = s;
}

const NOTES: Record<KeyStoreKind, string> = {
  'macos-keychain': 'Vault key in the macOS login Keychain (worker shells cannot reach securityd)',
  'windows-dpapi': 'Vault key sealed with Windows DPAPI (CurrentUser): a copied data folder cannot open it',
  'linux-secret-service': 'Vault key in the desktop keyring (Secret Service / libsecret)',
  file: 'Vault key in a 0600 file in the server folder: no OS keyring on this machine (install libsecret-tools and a keyring, or set KRIYA_ONE_VAULT_KEY_FILE to a folder of its own)',
  'env-file': 'Vault key in its own file (KRIYA_ONE_VAULT_KEY_FILE), apart from the data folder',
};

export function describeKeyStore(kind: KeyStoreKind, extra = ''): KeyStoreStatus {
  return { kind, osProtected: kind === 'macos-keychain' || kind === 'windows-dpapi' || kind === 'linux-secret-service', note: NOTES[kind] + (extra ? ` (${extra})` : '') };
}

/** What custody the vault key has (Settings → Security; /api/one/state). Before first use: what it would get. */
export function vaultKeyStoreStatus(dpapiBlob: string, env: NodeJS.ProcessEnv = process.env): KeyStoreStatus {
  if (lastStatus) return lastStatus;
  if (env.KRIYA_ONE_VAULT_KEY_FILE) return describeKeyStore('env-file');
  const s = osKeyStore(dpapiBlob, env);
  return describeKeyStore(s ? s.kind : 'file');
}

export const _resetKeyStoreStatus = () => void (lastStatus = null);
