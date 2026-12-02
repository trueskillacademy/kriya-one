import fs from 'node:fs';
import path from 'node:path';
import { paths } from './config.ts';
import { env } from './apiutil.ts';

// One spoken take is accepted once, by one agent (item 54: a message said to one agent also reached another). A panel
// sends its take's id with the transcript (POST /api/chat {take}; web/voice.js): a fresh one per take, or the press's
// id when a clicker-bridge press started it, so every panel that heard the same press sends the same id. This agent
// keeps the ids it took (a repeat is refused). No id (an older panel, the phone app): accepted as before.
// Item 65: a take the panel or the phone resends (its first upload failed, or seemed to) carries its first id again.
// A client's own id (`take:<random>`, one per recording) is kept 7 days, the time a failed recording is kept on the
// device, and written to state/takes.json, so a resend of a take that did get through is refused after a restart too.
// Press ids (`press:…`) stay 15 minutes: a bridge's press ids may come round again.

export const TAKE_RE = /^[\w:.-]{8,100}$/;
const KEEP_MS = 15 * 60_000;
export const TAKE_KEEP_MS = 7 * 24 * 60 * 60_000;
const MAX_KEPT = 5000;
const taken = new Map<string, number>();
const lasting = (id: string) => id.startsWith('take:');
const keepFor = (id: string) => (lasting(id) ? TAKE_KEEP_MS : KEEP_MS);
const file = () => path.join(paths.state, 'takes.json');
let loaded = false;

function prune(at: number) {
  for (const [id, t] of taken) if (at - t > keepFor(id)) taken.delete(id);
}

/** The client take ids kept on disk (at the first claim, and by the tests to play a restart). */
export function reloadTakes() {
  loaded = true;
  try {
    const j = JSON.parse(fs.readFileSync(file(), 'utf8')) as Record<string, unknown>;
    for (const [id, t] of Object.entries(j)) if (TAKE_RE.test(id) && lasting(id) && typeof t === 'number' && !taken.has(id)) taken.set(id, t);
  } catch {
    /* none yet, or unreadable: start empty */
  }
}

function save() {
  const out: Record<string, number> = {};
  const ids = [...taken].filter(([id]) => lasting(id)).slice(-MAX_KEPT);
  for (const [id, t] of ids) out[id] = t;
  try {
    fs.mkdirSync(paths.state, { recursive: true });
    const tmp = `${file()}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(out));
    fs.renameSync(tmp, file());
  } catch {
    /* a full or read-only disk: the ids still hold until a restart */
  }
}

export type TakeClaim = { ok: true } | { ok: false; agent: string | null };

/** Claim a take id for this agent; {ok:false, agent} when it was already accepted (here, or by that agent). */
export async function claimTake(take: unknown, opts: { timeoutMs?: number; now?: () => number } = {}): Promise<TakeClaim> {
  if (typeof take !== 'string' || !TAKE_RE.test(take)) return { ok: true };
  if (!loaded) reloadTakes();
  const at = (opts.now ?? Date.now)();
  prune(at);
  if (taken.has(take)) return { ok: false, agent: env.agentName() || null };
  taken.set(take, at);
  if (lasting(take)) save();
  return { ok: true };
}

/** For the tests. */
export const resetTakes = () => {
  taken.clear();
  loaded = true;
};
