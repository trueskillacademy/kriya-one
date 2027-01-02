import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { WorkError } from './localwork.ts';
import { config } from './config.ts';
import { _resetKeyStoreStatus, describeKeyStore, osKeyStore, recordKeyStoreStatus, vaultKeyStoreStatus, type KeyStore } from './keychain.ts';
import { oneFile, readOwn, trustedOwner, writeOwn } from './one.ts';
import { setupChanged } from './setupevents.ts';
import { parseTotp, totpNow } from './totp.ts';

// Kriya One's browser vault (KRIYA_MODE=one; docs/VAULT-SECURITY.md): the launchpad's vault (launchpad/server/vault.ts
// and otp.ts) hosted in the agent server itself, for its one person. The agent side is unchanged: vault.ts,
// vaultweb.ts, otp.ts and mailbox.ts call `workApi('POST', '/vault/reveal', …)` as under a launchpad, and
// company.ts answers those calls here, in-process, instead of over HTTP. So the web-browser tool's verbs
// (browser_list_secrets, browser_fill_secret, browser_check_secret, browser_unlock_pdf, the HTTP / expired-session
// login, browser_fill_otp) keep their site check, first-use approval per Claude session and audit log.
//
// The security model is the launchpad's: a random 32-byte key in a file, not a passphrase. Here the files are in the
// server's own folder ($UPA_HOME/.one, uid `upa`, 0700/0600, one.ts), which the Claude sessions (user `agent`) can't
// read; a file there that isn't the server's own is not trusted (a planted key or vault is refused, never used).
//
//   entries   .one/vault.json: names, sites, field labels, and each value AES-256-GCM encrypted, the entry id and the
//             field label bound in (AAD), the same format as the launchpad's (schema 1)
//   key       .one/vault.key (or KRIYA_ONE_VAULT_KEY_FILE, e.g. a Docker secret), made on first use
//   audit     .one/vault-audit.jsonl: every use and refusal, and every change on the settings page; never a value
//   codes     .one/otp.json: one-time codes from email (rules per site) and authenticator (TOTP) fields, off by
//             default. SMS codes need the Kriya phone app paired with a launchpad: refused here, with a note.
//
// Values leave this file only through reveal(), to the agent-side code in this same process that types them into a
// page; the settings page only ever sees "set".

export class VaultStoreError extends WorkError {}

export type Field = { label: string; iv: string; tag: string; ct: string; type?: 'totp' };
export type Entry = { id: string; name: string; domains: string[]; scope: 'personal'; owner: null; fields: Field[]; createdAt: string; updatedAt: string; updatedBy: string };

const MAX_ENTRIES = 500;
const MAX_FIELDS = 12;
const MAX_VALUE = 2048;
const MAX_AUDIT_BYTES = 4 * 1024 * 1024;
const NAME_RE = /^[^\u0000-\u001f<>]{1,60}$/u;
const LABEL_RE = /^[^\u0000-\u001f<>]{1,40}$/u;
const HOST_RE = /^(?=.{1,253}$)(?:\*\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const WHERE = 'Kriya One settings → Vault';

const keyFile = () => process.env.KRIYA_ONE_VAULT_KEY_FILE || oneFile('vault.key');
const auditFile = () => oneFile('vault-audit.jsonl');
const ME = 'you';

// ---------------------------------------------------------------- the key and the cipher

let keyCache: { file: string; key: Buffer } | null = null;

/**
 * The vault key: made on first use (0600), then read back. One that isn't ours or isn't 32 bytes is an error, never
 * replaced; a missing key while sealed values exist is an error too (a new key couldn't open them).
 */
function key(): Buffer {
  const f = keyFile();
  if (keyCache?.file === f) return keyCache.key;
  moveKeyApart();
  // S1: natively the key lives in the OS keyring (keychain.ts), not in a file the engines' user can read.
  if (!process.env.KRIYA_ONE_VAULT_KEY_FILE) {
    const store = osKeyStore(dpapiBlobFile());
    if (store) {
      const k = keyFromStore(store, f);
      if (k) {
        keyCache = { file: f, key: k };
        return k;
      }
    }
  }
  recordKeyStoreStatus(describeKeyStore(process.env.KRIYA_ONE_VAULT_KEY_FILE ? 'env-file' : 'file', keyStoreFallbackNote));
  let k: Buffer;
  try {
    const s = fs.lstatSync(f);
    if (!s.isFile() || (!process.env.KRIYA_ONE_VAULT_KEY_FILE && !trustedOwner(s))) throw new VaultStoreError('the vault key is not this server\'s own file: refused (restore it from a backup)', 500);
    k = fs.readFileSync(f);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    const sealed = read().some((x) => x.fields.length);
    // The OS store holds the key and did not hand it over (late, or it failed): it is not missing, and no backup is needed.
    if (sealed && keyStoreFallbackNote) throw new VaultStoreError(`The vault’s key can’t be read right now (${keyStoreFallbackNote}). Nothing is lost: try again in ten minutes, or restart the computer.`, 503);
    if (sealed) throw new VaultStoreError('the vault key is missing, so the saved values can\'t be opened: restore .one/vault.key from a backup', 500);
    k = crypto.randomBytes(32);
    fs.writeFileSync(f, k, { mode: 0o600, flag: 'wx' });
  }
  if (k.length !== 32) throw new VaultStoreError('the vault key file is damaged (not 32 bytes); restore it from a backup', 500);
  keyCache = { file: f, key: k };
  return k;
}

const dpapiBlobFile = () => oneFile('vault.key.dpapi');
let keyStoreFallbackNote = '';

/** Does `k` open the first sealed value (true when nothing is sealed yet)? */
function opensVault(k: Buffer): boolean {
  const e = read().find((x) => x.fields.length);
  if (!e) return true;
  const f = e.fields[0]!;
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', k, Buffer.from(f.iv, 'base64'));
    d.setAAD(Buffer.from(`kriya-vault:${e.id}:${f.label}`));
    d.setAuthTag(Buffer.from(f.tag, 'base64'));
    Buffer.concat([d.update(Buffer.from(f.ct, 'base64')), d.final()]);
    return true;
  } catch {
    return false;
  }
}

function storeVerified(store: KeyStore, k: Buffer): void {
  store.set(k);
  const back = store.get();
  if (!back || !back.equals(k)) throw new Error('the key read back from the OS store differs');
}

/**
 * S1: the vault key from the OS store (Keychain / DPAPI / Secret Service). A key still in .one/vault.key is migrated
 * once (stored, read back, compared) and only then deleted. Returns null when the OS store fails, so the caller falls
 * back to the file custody (reported as such in Settings → Security), never to a new key over sealed values.
 */
function keyFromStore(store: KeyStore, legacyFile: string): Buffer | null {
  let legacy: Buffer | null = null;
  try {
    const s = fs.lstatSync(legacyFile);
    if (s.isFile() && trustedOwner(s)) {
      const b = fs.readFileSync(legacyFile);
      if (b.length === 32) legacy = b;
    }
  } catch {}
  let k: Buffer | null;
  try {
    k = store.get();
    if (k && legacy && !k.equals(legacy) && !opensVault(k) && opensVault(legacy)) {
      // The OS store holds a stale key; the file's key is the one that opens the saved values.
      storeVerified(store, legacy);
      k = legacy;
    }
    if (!k) {
      if (legacy) k = legacy;
      else {
        if (read().some((x) => x.fields.length)) throw new VaultStoreError(`the vault key is missing from the ${store.kind} store, so the saved values can't be opened: restore it from a backup`, 500);
        k = crypto.randomBytes(32);
      }
      storeVerified(store, k);
    }
  } catch (e) {
    if (e instanceof VaultStoreError) throw e;
    keyStoreFallbackNote = `${store.kind} unavailable: ${(e as Error).message}`;
    console.error(`kriya-one: vault key: ${keyStoreFallbackNote}; using the file custody`);
    return null;
  }
  if (legacy) {
    if (legacy.equals(k)) {
      try {
        fs.rmSync(legacyFile);
        audit({ action: 'key-moved', to: store.kind });
        console.log(`kriya-one: the vault key moved into the OS store (${store.kind}); ${legacyFile} removed`);
      } catch (e) {
        console.error(`kriya-one: could not remove ${legacyFile}: ${(e as Error).message}`);
      }
    } else {
      console.error(`kriya-one: two different vault keys: the ${store.kind} one (used) and ${legacyFile} (left as it is)`);
    }
  }
  keyStoreFallbackNote = '';
  recordKeyStoreStatus(describeKeyStore(store.kind));
  return k;
}

/** S1/S8: the vault key's custody for Settings → Security and /api/one/state. */
export const vaultKeyStatus = () => vaultKeyStoreStatus(dpapiBlobFile());

/**
 * SEC1: the key kept apart from the vault (KRIYA_ONE_VAULT_KEY_FILE: a folder of its own on the host, mounted by
 * install.sh --vault-key-dir, or a Docker secret). An install from before keeps its key in .one/vault.key: it is
 * copied to the new file once (never over one that is there), read back, and only then removed from .one/, so a copy
 * of the data folder alone no longer opens the vault. A read-only target (a Docker secret the user made from the old
 * key) that matches: the old copy is removed too. Anything else is left as it is and said in the log.
 */
export function moveKeyApart(): 'none' | 'moved' | 'removed-copy' | 'kept' {
  const target = process.env.KRIYA_ONE_VAULT_KEY_FILE;
  const legacy = oneFile('vault.key');
  if (!target || path.resolve(target) === path.resolve(legacy)) return 'none';
  let old: Buffer;
  try {
    const s = fs.lstatSync(legacy);
    if (!s.isFile() || !trustedOwner(s)) return 'none';
    old = fs.readFileSync(legacy);
  } catch {
    return 'none';
  }
  if (old.length !== 32) return 'kept';
  try {
    if (!fs.existsSync(target)) {
      fs.writeFileSync(target, old, { mode: 0o600, flag: 'wx' });
      if (!fs.readFileSync(target).equals(old)) throw new Error('read back differs');
      fs.rmSync(legacy);
      audit({ action: 'key-moved', to: target });
      console.log(`kriya-one: the vault key moved to ${target} (out of the data folder)`);
      return 'moved';
    }
    if (fs.readFileSync(target).equals(old)) {
      fs.rmSync(legacy);
      audit({ action: 'key-copy-removed', to: target });
      return 'removed-copy';
    }
    console.error(`kriya-one: two different vault keys: ${target} (used) and ${legacy} (left as it is: values sealed with it can't be opened)`);
    return 'kept';
  } catch (e) {
    console.error(`kriya-one: the vault key stays in ${legacy} (${(e as Error).message})`);
    return 'kept';
  }
}

/** The entry id and field label are bound in (AAD), so a value can't be moved to another entry or field. */
export function seal(entryId: string, label: string, value: string): Field {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  c.setAAD(Buffer.from(`kriya-vault:${entryId}:${label}`));
  const ct = Buffer.concat([c.update(value, 'utf8'), c.final()]);
  return { label, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), ct: ct.toString('base64') };
}

export function open(entryId: string, f: Field): string {
  const d = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(f.iv, 'base64'));
  d.setAAD(Buffer.from(`kriya-vault:${entryId}:${f.label}`));
  d.setAuthTag(Buffer.from(f.tag, 'base64'));
  try {
    return Buffer.concat([d.update(Buffer.from(f.ct, 'base64')), d.final()]).toString('utf8');
  } catch {
    throw new VaultStoreError(`the saved value of “${f.label}” can't be opened (the vault key changed?): type it again in ${WHERE}`, 500);
  }
}

// ---------------------------------------------------------------- storage

function read(): Entry[] {
  const raw = readOwn<{ entries?: Entry[] }>('vault.json');
  return Array.isArray(raw?.entries) ? raw!.entries! : [];
}

const save = (list: Entry[]) => (writeOwn('vault.json', { schema: 1, entries: list }), setupChanged('vault'));
/** Entry names and sites only (the master's instructions: which setup sections apply). */
export const entryNames = () => read().map((e) => ({ name: e.name, domains: e.domains }));

export function audit(row: Record<string, unknown>) {
  try {
    const f = auditFile();
    // Keep it bounded: past the limit, the newer half stays.
    try {
      if (fs.statSync(f).size > MAX_AUDIT_BYTES) {
        const lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);
        fs.writeFileSync(f, lines.slice(Math.floor(lines.length / 2)).join('\n') + '\n', { mode: 0o600 });
      }
    } catch {}
    fs.appendFileSync(f, JSON.stringify({ ts: new Date().toISOString(), agent: 'one', agentName: config.agentName || 'Assistant', user: null, ...row }) + '\n', { mode: 0o600 });
  } catch (e) {
    console.error('kriya-one: vault audit:', (e as Error).message);
  }
}

export function auditLog(limit = 100) {
  let lines: string[] = [];
  try {
    const s = fs.lstatSync(auditFile());
    if (s.isFile() && trustedOwner(s)) lines = fs.readFileSync(auditFile(), 'utf8').split('\n').filter(Boolean);
  } catch {}
  const out: any[] = [];
  for (const l of lines.slice(-Math.max(1, Math.min(limit, 2000)))) {
    try {
      out.push(JSON.parse(l));
    } catch {}
  }
  return out.reverse();
}

// ---------------------------------------------------------------- validation (as the launchpad's)

/** A site: a host name (example.test, *.example.test) or IPv4; a pasted URL is cut down to its host. */
export function cleanDomain(raw: unknown): string {
  let s = String(raw ?? '').trim().toLowerCase();
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(s)) {
    try {
      s = new URL(s).hostname;
    } catch {}
  }
  s = s.replace(/\/.*$/, '').replace(/:\d+$/, '').replace(/\.$/, '');
  if (!HOST_RE.test(s)) throw new VaultStoreError(`“${String(raw ?? '')}” is not a site name, e.g. incometax.gov.in`);
  return s;
}

/** Does the page's host belong to one of the entry's sites? (the site itself or a subdomain of it) */
export function hostMatches(host: string, domains: string[]) {
  const h = String(host ?? '').toLowerCase().replace(/\.$/, '');
  if (!h) return false;
  return domains.some((d) => {
    const base = d.replace(/^\*\./, '');
    return h === base || h.endsWith(`.${base}`);
  });
}

const text = (raw: unknown, re: RegExp, what: string) => {
  const s = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!re.test(s)) throw new VaultStoreError(`${what} is required (no < or >)`);
  return s;
};

const domainsFrom = (raw: unknown) => [...new Set((Array.isArray(raw) ? raw : String(raw ?? '').split(/[\s,]+/)).filter((d: unknown) => String(d ?? '').trim()).map(cleanDomain))] as string[];

function checkName(list: Entry[], name: string, except?: string) {
  if (list.some((e) => e.id !== except && e.name.toLowerCase() === name.toLowerCase())) throw new VaultStoreError(`there is already an entry called “${name}”`, 409);
}

function fieldsFrom(id: string, raw: unknown, old: Field[] = []): Field[] {
  if (!Array.isArray(raw) || !raw.length) throw new VaultStoreError('an entry has at least one field, e.g. Password');
  if (raw.length > MAX_FIELDS) throw new VaultStoreError(`at most ${MAX_FIELDS} fields`);
  const seen = new Set<string>();
  return raw.map((f: any) => {
    const label = text(f?.label, LABEL_RE, 'a field name (1 to 40 characters)');
    if (seen.has(label.toLowerCase())) throw new VaultStoreError(`two fields are called “${label}”`);
    seen.add(label.toLowerCase());
    const type = f?.type === 'totp' ? 'totp' : undefined;
    const value = f?.value === undefined || f?.value === null ? null : String(f.value);
    if (value === null || value === '') {
      // No new value: keep the stored one (values are replace-only and never shown); a renamed field is sealed again.
      const kept = old.find((x) => x.label.toLowerCase() === label.toLowerCase()) ?? (typeof f?.was === 'string' ? old.find((x) => x.label.toLowerCase() === f.was.toLowerCase()) : undefined);
      if (!kept || (f?.type !== undefined && kept.type !== type)) throw new VaultStoreError(`type the value of “${label}”`);
      return kept.label === label ? kept : { ...seal(id, label, open(id, kept)), ...(kept.type ? { type: kept.type } : {}) };
    }
    if (value.length > MAX_VALUE) throw new VaultStoreError(`the value of “${label}” is too long`);
    if (!type) return seal(id, label, value);
    let t;
    try {
      t = parseTotp(value);
    } catch (e) {
      throw new VaultStoreError(`“${label}”: ${(e as Error).message}`);
    }
    return { ...seal(id, label, JSON.stringify(t)), type };
  });
}

// ---------------------------------------------------------------- the settings page (values never shown)

const view = (e: Entry) => ({ id: e.id, name: e.name, domains: e.domains, fields: e.fields.map((f) => ({ label: f.label, set: true, ...(f.type ? { type: f.type } : {}) })), updatedAt: e.updatedAt });

export const list = () => read().map(view);

export function create(b: any) {
  const all = read();
  if (all.length >= MAX_ENTRIES) throw new VaultStoreError(`at most ${MAX_ENTRIES} entries`);
  const name = text(b?.name, NAME_RE, 'a name (1 to 60 characters)');
  checkName(all, name);
  const domains = domainsFrom(b?.domains);
  if (!domains.length) throw new VaultStoreError('add the site(s) it is for, e.g. incometax.gov.in: it is only ever typed there');
  const id = `v_${crypto.randomBytes(6).toString('hex')}`;
  const ts = new Date().toISOString();
  const e: Entry = { id, name, domains, scope: 'personal', owner: null, fields: fieldsFrom(id, b?.fields), createdAt: ts, updatedAt: ts, updatedBy: ME };
  save([...all, e]);
  audit({ kind: 'settings', entry: id, entryName: name, field: e.fields.map((f) => f.label).join(', ').slice(0, 120), host: '', result: 'added on the settings page' });
  return view(e);
}

function find(id: string, all: Entry[]) {
  const e = all.find((x) => x.id === id);
  if (!e) throw new VaultStoreError('no such entry', 404);
  return e;
}

export function update(id: string, b: any) {
  const all = read();
  const e = find(id, all);
  if (b?.name !== undefined) {
    const name = text(b.name, NAME_RE, 'a name (1 to 60 characters)');
    checkName(all, name, e.id);
    e.name = name;
  }
  if (b?.domains !== undefined) {
    const domains = domainsFrom(b.domains);
    if (!domains.length) throw new VaultStoreError('an entry needs at least one site');
    e.domains = domains;
  }
  if (b?.fields !== undefined) e.fields = fieldsFrom(e.id, b.fields, e.fields);
  e.updatedAt = new Date().toISOString();
  e.updatedBy = ME;
  save(all);
  const changed = Array.isArray(b?.fields) ? b.fields.filter((f: any) => f?.value).map((f: any) => String(f.label)) : [];
  audit({ kind: 'settings', entry: id, entryName: e.name, field: changed.join(', ').slice(0, 120), host: '', result: changed.length ? 'values replaced on the settings page' : 'changed on the settings page' });
  return view(e);
}

export function remove(id: string) {
  const all = read();
  const e = find(id, all);
  save(all.filter((x) => x.id !== id));
  audit({ kind: 'settings', entry: id, entryName: e.name, field: '', host: '', result: 'deleted on the settings page' });
  return { ok: true };
}

// ---------------------------------------------------------------- one-time codes (the settings)

export type EmailRule = { site: string; sender: string; kind: 'code' | 'link' };
export type OtpSettings = { email: { on: boolean; rules: EmailRule[] }; sms: { on: false; rules: []; available: false }; totp: { on: boolean } };
const SENDER_RE = /^[^\u0000-\u001f<>\s]{2,120}$/u;
const MAX_RULES = 50;

export function otpSettings(): OtpSettings {
  const s = readOwn<any>('otp.json');
  return {
    email: { on: s?.email?.on === true, rules: Array.isArray(s?.email?.rules) ? s.email.rules : [] },
    sms: { on: false, rules: [], available: false },
    totp: { on: s?.totp?.on === true },
  };
}

export function saveOtp(b: any): OtpSettings {
  const raw = b?.email?.rules ?? [];
  if (!Array.isArray(raw)) throw new VaultStoreError('rules must be a list');
  if (raw.length > MAX_RULES) throw new VaultStoreError(`at most ${MAX_RULES} rules`);
  const rules = raw.map((r: any) => {
    const sender = String(r?.sender ?? '').trim();
    if (!SENDER_RE.test(sender)) throw new VaultStoreError(`“${sender}” is not a sender: an email address or a domain (@bank.example)`);
    return { site: cleanDomain(r?.site), sender: sender.toLowerCase(), kind: r?.kind === 'link' ? 'link' : 'code' } as EmailRule;
  });
  if (b?.sms?.on === true) throw new VaultStoreError('SMS codes need the Kriya phone app, which Kriya One does not pair yet');
  const s = { schema: 1, email: { on: b?.email?.on === true, rules }, totp: { on: b?.totp?.on === true } };
  writeOwn('otp.json', s);
  setupChanged('one-time codes');
  audit({ kind: 'settings', entryName: 'One-time codes', field: '', host: '', result: `email ${s.email.on ? 'on' : 'off'} (${rules.length} site${rules.length === 1 ? '' : 's'}), authenticator ${s.totp.on ? 'on' : 'off'}` });
  return otpSettings();
}

// ---------------------------------------------------------------- the agent side's calls (company.ts launchpad())

/** The entry the agent names: its id, or its name. */
function findFor(ref: unknown) {
  const want = String(ref ?? '').trim().toLowerCase();
  const all = read();
  return all.find((e) => e.id === want) ?? all.find((e) => e.name.toLowerCase() === want) ?? null;
}

/** GET /vault: names, sites and field labels only. */
export const agentList = () => ({
  entries: read().map((e) => ({ id: e.id, name: e.name, domains: e.domains, scope: e.scope, fields: e.fields.map((f) => f.label), totp: e.fields.filter((f) => f.type === 'totp').map((f) => f.label) })),
});

const whoRow = (b: any) => ({ session: String(b?.session ?? '').slice(0, 64), browserSession: String(b?.browser_session ?? '').slice(0, 64), host: String(b?.host ?? '').slice(0, 253) });

/**
 * POST /vault/reveal {entry, field, host, session, browser_session, check_only?, purpose?}: the one place a value
 * leaves the vault, to the agent-side code about to type it into a page on `host`. A host outside the entry's sites is
 * refused (and logged). `check_only` checks without releasing anything (asked before the user is asked to approve).
 */
export function reveal(b: any) {
  const e = findFor(b?.entry);
  const row = whoRow(b);
  if (!e) {
    audit({ ...row, entryName: String(b?.entry ?? '').slice(0, 60), field: String(b?.field ?? '').slice(0, 40), result: 'refused: unknown entry' });
    throw new VaultStoreError(`no vault entry “${String(b?.entry ?? '')}” (the user adds it in ${WHERE})`, 404);
  }
  const f = e.fields.find((x) => x.label.toLowerCase() === String(b?.field ?? '').trim().toLowerCase());
  const ref = { entry: e.id, entryName: e.name, field: f?.label ?? String(b?.field ?? '').slice(0, 40) };
  if (!f) {
    audit({ ...row, ...ref, result: 'refused: unknown field' });
    throw new VaultStoreError(`“${e.name}” has no field “${String(b?.field ?? '')}” (it has ${e.fields.map((x) => x.label).join(', ')})`, 404);
  }
  if (!hostMatches(row.host, e.domains)) {
    audit({ ...row, ...ref, result: 'refused: wrong site' });
    throw new VaultStoreError(`refused: this page (${row.host || 'no page'}) is not one of “${e.name}”'s sites (${e.domains.join(', ')})`, 403);
  }
  if (f.type === 'totp') {
    // An authenticator secret: never released, never compared; only its current code, while the user allows it.
    if (b?.purpose === 'check') {
      audit({ ...row, ...ref, result: 'refused: an authenticator secret is not compared' });
      throw new VaultStoreError(`“${f.label}” is an authenticator secret: it can only be typed as a code (browser_fill_secret or browser_fill_otp)`, 400);
    }
    if (!otpSettings().totp.on) {
      audit({ ...row, ...ref, result: 'refused: authenticator codes are off' });
      throw new VaultStoreError('authenticator codes are off: the user turns them on in Kriya One settings → One-time codes', 403);
    }
    if (b?.check_only) return { ok: true, entry: e.name, field: f.label, type: 'totp' };
    const { code, validFor } = totpNow(JSON.parse(open(e.id, f)));
    audit({ ...row, ...ref, approval: String(b?.approval_id ?? '').slice(0, 40) || null, result: 'released an authenticator code' });
    return { ok: true, entry: e.name, field: f.label, type: 'totp', value: code, valid_for: validFor };
  }
  if (b?.check_only) return { ok: true, entry: e.name, field: f.label };
  const value = open(e.id, f);
  audit({ ...row, ...ref, approval: String(b?.approval_id ?? '').slice(0, 40) || null, result: ({ check: 'released for a check', http: 'released for an HTTP login', pdf: 'released to open a PDF', mail: 'released for Gmail (IMAP/SMTP)' } as Record<string, string>)[String(b?.purpose)] ?? 'released' });
  return { ok: true, entry: e.name, field: f.label, value };
}

/** POST /vault/dictated {host, field, value, session}: secure dictation's "Save to the vault for this site". */
export function saveDictated(b: any) {
  const host = cleanDomain(b?.host);
  if (host.startsWith('*.')) throw new VaultStoreError('save it for one site');
  const label = text(b?.field ?? 'Password', LABEL_RE, 'a field name (1 to 40 characters)');
  const value = typeof b?.value === 'string' ? b.value : '';
  if (!value) throw new VaultStoreError('nothing to save');
  if (value.length > MAX_VALUE) throw new VaultStoreError('the value is too long');
  const all = read();
  let e = all.find((x) => x.name.toLowerCase() === host);
  const ts = new Date().toISOString();
  if (e) {
    const sealed = seal(e.id, label, value);
    const i = e.fields.findIndex((f) => f.label.toLowerCase() === label.toLowerCase());
    if (i >= 0) e.fields[i] = { ...sealed, label: e.fields[i]!.label };
    else if (e.fields.length >= MAX_FIELDS) throw new VaultStoreError(`at most ${MAX_FIELDS} fields`);
    else e.fields.push(sealed);
    if (!e.domains.includes(host)) e.domains.push(host);
    Object.assign(e, { updatedAt: ts, updatedBy: ME });
    save(all);
  } else {
    if (all.length >= MAX_ENTRIES) throw new VaultStoreError(`at most ${MAX_ENTRIES} entries`);
    const id = `v_${crypto.randomBytes(6).toString('hex')}`;
    e = { id, name: host, domains: [host], scope: 'personal', owner: null, fields: [seal(id, label, value)], createdAt: ts, updatedAt: ts, updatedBy: ME };
    save([...all, e]);
  }
  audit({ session: String(b?.session ?? '').slice(0, 64), host, entry: e.id, entryName: e.name, field: label, result: 'saved a dictated value' });
  return { ok: true, entry: e.name, field: label };
}

/** POST /vault/outcome: how the fill went (typed, or why not), for the audit log. */
export function outcome(b: any) {
  const e = findFor(b?.entry);
  audit({ ...whoRow(b), entry: e?.id ?? null, entryName: e?.name ?? String(b?.entry ?? '').slice(0, 60), field: String(b?.field ?? '').slice(0, 40), result: String(b?.result ?? '').slice(0, 120) });
  return { ok: true };
}

const otpRow = (b: any) => ({ ...whoRow(b), host: String(b?.host ?? '').slice(0, 253).toLowerCase(), kind: 'otp' });

/** POST /otp/allow {source: "email", host}: the user's email rule for this page's site, or 403 (audited). */
export function otpAllow(b: any) {
  const row = otpRow(b);
  const s = otpSettings();
  const label = 'One-time code (email)';
  if (b?.source !== 'email') throw new VaultStoreError('source is email');
  if (!s.email.on) {
    audit({ ...row, entryName: label, field: '', result: 'refused: email codes are off' });
    throw new VaultStoreError('reading one-time codes from email is off: the user turns it on in Kriya One settings → One-time codes', 403);
  }
  const rule = s.email.rules.find((r) => hostMatches(row.host, [r.site]));
  if (!rule) {
    audit({ ...row, entryName: label, field: '', result: 'refused: no rule for this site' });
    throw new VaultStoreError(`the user hasn't allowed email codes for ${row.host || 'this page'} (Kriya One settings → One-time codes)`, 403);
  }
  return { ok: true, site: rule.site, sender: rule.sender, kind: rule.kind };
}

/** POST /otp/sms: SMS codes come from the Kriya phone app through a launchpad; Kriya One doesn't pair phones yet. */
export function otpSms(b: any) {
  audit({ ...otpRow(b), entryName: 'One-time code (SMS)', field: '', result: 'refused: SMS codes are not in Kriya One' });
  throw new VaultStoreError('SMS codes are not in Kriya One yet (they need the Kriya phone app, which Kriya One does not pair): use email or an authenticator, or browser_handoff', 403);
}

export function otpOutcome(b: any) {
  const src = b?.source === 'sms' ? 'SMS' : b?.source === 'totp' ? 'authenticator' : 'email';
  audit({ ...otpRow(b), entryName: `One-time code (${src})`, field: String(b?.sender ?? '').slice(0, 120), result: String(b?.result ?? '').slice(0, 120) });
  return { ok: true };
}

/** Is this one of the agent-API paths this vault answers in Kriya One? */
export const handles = (p: string) => /^\/(vault|otp)(\/|$)/.test(p);

/** company.ts launchpad() in Kriya One: the same calls, answered in-process. */
export async function local(method: string, p: string, payload?: any): Promise<any> {
  const b = payload ?? {};
  if (p === '/vault' && method === 'GET') return agentList();
  if (method === 'POST') {
    if (p === '/vault/reveal') return reveal(b);
    if (p === '/vault/outcome') return outcome(b);
    if (p === '/vault/dictated') return saveDictated(b);
    if (p === '/otp/allow') return otpAllow(b);
    if (p === '/otp/sms') return otpSms(b);
    if (p === '/otp/outcome') return otpOutcome(b);
  }
  throw new VaultStoreError(`not in Kriya One: ${method} ${p}`, 404);
}

// ---------------------------------------------------------------- routes (one.ts, after its sign-in and panel checks)

type Json = (res: http.ServerResponse, status: number, body: unknown) => void;
type ReadJson = (req: http.IncomingMessage) => Promise<any>;

/** /api/one/vault, /api/one/vault/:id, /api/one/vault/audit[?limit=1…2000, usual 100], /api/one/otp. True when handled. */
export async function route(req: http.IncomingMessage, res: http.ServerResponse, p: string, method: string, json: Json, readJson: ReadJson): Promise<boolean> {
  try {
    if (p === '/api/one/vault') {
      if (method === 'GET') return json(res, 200, { entries: list() }), true;
      if (method === 'POST') return json(res, 201, create(await readJson(req))), true;
    }
    if (p === '/api/one/vault/audit' && method === 'GET') return json(res, 200, { entries: auditLog(Number(new URL(req.url ?? '', 'http://x').searchParams.get('limit')) || 100) }), true;
    const m = p.match(/^\/api\/one\/vault\/(v_[a-f0-9]{12})$/);
    if (m) {
      if (method === 'PUT') return json(res, 200, update(m[1]!, await readJson(req))), true;
      if (method === 'DELETE') return json(res, 200, remove(m[1]!)), true;
    }
    if (p === '/api/one/otp') {
      if (method === 'GET') return json(res, 200, { settings: otpSettings() }), true;
      if (method === 'PUT') return json(res, 200, { settings: saveOtp(await readJson(req)) }), true;
    }
  } catch (e) {
    if (e instanceof VaultStoreError) return json(res, e.status, { error: e.message }), true;
    throw e;
  }
  return false;
}

/** Tests: forget the cached key. */
export const _resetKey = () => {
  keyCache = null;
  _resetKeyStoreStatus();
};
/** Tests and the e2e: where the files are. */
export const _files = () => ({ vault: oneFile('vault.json'), key: keyFile(), audit: auditFile(), otp: oneFile('otp.json'), dir: path.dirname(oneFile('x')) });
