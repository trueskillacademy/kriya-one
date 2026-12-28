// Pure helpers for the Live Captions Electron desktop window (testable without Electron).

import fs from 'node:fs';
import path from 'node:path';

export const MIN_BOUNDS = Object.freeze({ minWidth: 320, minHeight: 260 });

export function defaultBounds(workArea) {
  const a = workArea ?? { x: 0, y: 0, width: 1280, height: 800 };
  const width = Math.max(MIN_BOUNDS.minWidth, Math.min(540, a.width - 32));
  const height = Math.max(MIN_BOUNDS.minHeight, Math.min(460, a.height - 48));
  return {
    width,
    height,
    x: a.x + Math.max(16, a.width - width - 20),
    y: a.y + Math.max(16, a.height - height - 20),
  };
}

export function clampBounds(saved, workArea) {
  const a = workArea ?? { x: 0, y: 0, width: 1280, height: 800 };
  if (!saved || typeof saved !== 'object') return defaultBounds(a);
  const ok = [saved.x, saved.y, saved.width, saved.height].every(
    (v) => Number.isInteger(v) && Math.abs(v) < 100_000,
  );
  if (!ok || saved.width < MIN_BOUNDS.minWidth || saved.height < MIN_BOUNDS.minHeight) {
    return defaultBounds(a);
  }
  const width = Math.min(saved.width, a.width);
  const height = Math.min(saved.height, a.height);
  return {
    width,
    height,
    x: Math.max(a.x, Math.min(saved.x, a.x + a.width - width)),
    y: Math.max(a.y, Math.min(saved.y, a.y + a.height - height)),
  };
}

export function readWindowState(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

export function writeWindowState(file, state) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify(state, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  } catch {
    // Best effort only.
  }
}

export function resolveSafeWebFile(webDir, reqPath) {
  const root = path.resolve(webDir);
  let rel = decodeURIComponent(String(reqPath || '/'));
  if (rel === '/' || rel === '') rel = '/index.html';
  rel = rel.replace(/^\/+/, '');
  const full = path.resolve(root, rel);
  if (full !== root && !full.startsWith(root + path.sep)) return null;
  return full;
}
