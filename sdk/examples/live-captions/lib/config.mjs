// Private config storage for Live Captions (0700 directory, 0600 file).
// The app key stays ONLY in this backend/main-process file and is never returned to the page.

import fs from 'node:fs';
import path from 'node:path';

export function validateConfigInput({ url, key }) {
  const rawUrl = String(url ?? '').trim();
  const rawKey = String(key ?? '').trim();
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Enter a valid Kriya address, such as http://127.0.0.1:8810.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Kriya address must start with http:// or https://.');
  }
  parsed.search = '';
  parsed.hash = '';
  const cleanUrl = parsed.toString().replace(/\/+$/, '');
  if (!rawKey) {
    throw new Error('Paste your Kriya app key.');
  }
  if (/\s/.test(rawKey)) {
    throw new Error('The app key should not contain spaces.');
  }
  return { url: cleanUrl, key: rawKey };
}

export function readConfig(file) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const data = JSON.parse(raw);
    if (!data || typeof data.url !== 'string' || typeof data.key !== 'string') return null;
    if (!data.url.trim() || !data.key.trim()) return null;
    return { url: data.url.trim(), key: data.key.trim() };
  } catch {
    return null;
  }
}

export function writeConfig(file, input) {
  const valid = validateConfigInput(input);
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    // Ignore on filesystems that do not support POSIX chmod.
  }
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ url: valid.url, key: valid.key }, null, 2) + '\n', {
    encoding: 'utf8',
    mode: 0o600,
  });
  try {
    fs.chmodSync(tmp, 0o600);
  } catch {}
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, 0o600);
  } catch {}
  return valid;
}

export function clearConfig(file) {
  try {
    fs.unlinkSync(file);
  } catch {}
}

/** Public view safe to send to the renderer/page: NEVER contains the key. */
export function publicConfig(cfg) {
  return {
    configured: Boolean(cfg?.url && cfg?.key),
    url: cfg?.url || '',
  };
}
