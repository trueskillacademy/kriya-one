// The panel's keyboard shortcuts kept on the server (0.4.11 KB1): "Same shortcuts in every browser" in ⋯ → Keyboard
// shortcuts (web/shortcutsui.js). Each browser keeps its own map (localStorage); with this on, the map is also here,
// and every browser signed in to this agent starts from it (web/shortcuts.js pull). Only what differs from the
// defaults is kept ({ overrides }), checked by the same code as the panel (web/shortcuts-map.js cleanSaved): known
// actions and plain key combinations only. In $UPA_HOME/state/shortcuts.json; no file: off.
//   GET    /api/shortcuts   { overrides: {...} | null }   the panel or a canvas page's viewer may read it
//   PUT    /api/shortcuts   { overrides }                 the panel itself only (its token; never a canvas page)
//   DELETE /api/shortcuts                                 the same: back to per-browser
import fs from 'node:fs';
import path from 'node:path';
import { cleanSaved } from '../web/shortcuts-map.js';
import { paths } from './config.ts';
import { atomicWrite } from './store.ts';

const file = () => path.join(paths.state, 'shortcuts.json');
const LIMIT = 8 * 1024;

export function read(): { overrides: Record<string, unknown> | null } {
  try {
    const j = JSON.parse(fs.readFileSync(file(), 'utf8'));
    return { overrides: cleanSaved(j)?.overrides ?? null };
  } catch {
    return { overrides: null };
  }
}

/** Save a map (throws a message for people on a bad one). */
export function write(body: unknown): { overrides: Record<string, unknown> } {
  if (JSON.stringify(body ?? null).length > LIMIT) throw new Error('too large');
  const clean = cleanSaved(body);
  if (!clean) throw new Error('overrides is an object of action: key combination | null');
  atomicWrite(file(), `${JSON.stringify({ v: clean.v, overrides: clean.overrides, at: new Date().toISOString() }, null, 2)}\n`);
  return { overrides: clean.overrides };
}

export function remove(): { overrides: null } {
  fs.rmSync(file(), { force: true });
  return { overrides: null };
}
