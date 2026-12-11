import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isContainer, isNative } from './runtime.ts';

// The disk soft cap the installer asked for (install.sh / install.ps1: KRIYA_ONE_DISK_GB, kept in
// ~/Kriya/<name>/kriya-one.env). Docker can't cap a bind mount, so Kriya One watches it itself: once a day (and on
// Settings → Devices → Network → Check now) it adds up what is in its data and home folders (a walk capped at a
// minute, no `du`), reads the free space of the filesystem under them (fs.statfs), and above 90 % of the cap (or
// under 2 GB free) says so in Settings and once a day in the inbox. Nothing is deleted or refused.

type Own = { read: <T>(name: string) => T | null; write: (name: string, data: unknown) => void };
export type DiskReport = { capGb: number | null; usedGb: number | null; partial: boolean; at: string | null; freeGb: number | null; totalGb: number | null; warn: string | null };

const GB = 1024 ** 3;
const WALK_MS = 60_000;
const DAY = 24 * 3600_000;
let own: Own | null = null;
let last: DiskReport | null = null;
let running: Promise<DiskReport> | null = null;
let timer: NodeJS.Timeout | null = null;

export const capGb = (): number | null => {
  const n = Number(process.env.KRIYA_ONE_DISK_GB ?? '');
  return Number.isFinite(n) && n > 0 ? n : null;
};
/** Disk-cap roots: in native mode, scope strictly to Kriya's own instance folders (never walk the user's entire $HOME, L15). */
export function diskCapRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  if (isNative(env)) {
    const agentRoot = env.UPA_HOME || env.KRIYA_AGENT_ROOT;
    const sharedRoot = env.UPA_SHARED_DIR || env.KRIYA_SHARED_ROOT;
    return [...new Set([agentRoot, sharedRoot].filter((p): p is string => !!p).map((p) => path.resolve(p)))].filter((p) => fs.existsSync(p));
  }
  return [...new Set([env.UPA_HOME ?? env.KRIYA_AGENT_ROOT ?? '/agent', env.HOME ?? os.homedir()].map((p) => path.resolve(p)))].filter((p) => fs.existsSync(p));
}
const roots = () => diskCapRoots();
const round = (b: number) => Math.round((b / GB) * 10) / 10;

/** What the files under these folders take on disk (blocks, hard links once), stopping at the deadline. */
export async function usage(dirs: string[], deadline = Date.now() + WALK_MS): Promise<{ bytes: number; partial: boolean }> {
  let bytes = 0;
  let partial = false;
  const seen = new Set<string>();
  const stack = [...dirs];
  while (stack.length) {
    if (Date.now() > deadline) {
      partial = true;
      break;
    }
    const d = stack.pop()!;
    let dir: fs.Dir;
    try {
      dir = await fs.promises.opendir(d);
    } catch {
      continue;
    }
    for await (const e of dir) {
      const p = path.join(d, e.name);
      try {
        const s = await fs.promises.lstat(p);
        const id = `${s.dev}:${s.ino}`;
        if (seen.has(id)) continue;
        seen.add(id);
        bytes += s.blocks ? s.blocks * 512 : s.size;
        if (s.isDirectory()) stack.push(p);
      } catch {}
    }
  }
  return { bytes, partial };
}

/** The warning for people, or null. */
export function warning(r: Pick<DiskReport, 'capGb' | 'usedGb' | 'freeGb'>): string | null {
  if (r.capGb && r.usedGb !== null && r.usedGb >= r.capGb * 0.9) return `Kriya One uses ${r.usedGb} GB of the ${r.capGb} GB you set for it (${Math.round((r.usedGb / r.capGb) * 100)} %): clear old files, or re-run the installer with a bigger --disk.`;
  if (r.freeGb !== null && r.freeGb < 2) return `The disk under Kriya One's folders has ${r.freeGb} GB free.`;
  return null;
}

export async function check(force = false): Promise<DiskReport> {
  if (running) return running;
  if (!force && last && Date.now() - Date.parse(last.at ?? '') < DAY / 2) return last;
  running = (async () => {
    const dirs = roots();
    const { bytes, partial } = await usage(dirs);
    let freeGb: number | null = null;
    let totalGb: number | null = null;
    try {
      const s = fs.statfsSync(dirs[0] ?? '/');
      freeGb = round(s.bavail * s.bsize);
      totalGb = round(s.blocks * s.bsize);
    } catch {}
    const r: DiskReport = { capGb: capGb(), usedGb: round(bytes), partial, at: new Date().toISOString(), freeGb, totalGb, warn: null };
    r.warn = warning(r);
    last = r;
    if (r.warn) await tell(r.warn);
    return r;
  })().finally(() => (running = null));
  return running;
}

/** Once a day at most into the inbox (and the log). */
async function tell(text: string) {
  const seen = own?.read<{ warnedAt?: string }>('disk.json') ?? {};
  if (seen.warnedAt && Date.now() - Date.parse(seen.warnedAt) < DAY) return;
  own?.write('disk.json', { warnedAt: new Date().toISOString() });
  console.error(`kriya-one: disk: ${text}`);
  try {
    const { enqueue } = await import('./inbox.ts');
    enqueue('kriya-one · disk', text);
  } catch (e) {
    console.error(`kriya-one: disk: couldn't add it to the inbox: ${(e as Error).message}`);
  }
}

export function view(): DiskReport {
  return last ?? { capGb: capGb(), usedGb: null, partial: false, at: null, freeGb: null, totalGb: null, warn: null };
}

export function init(o: Own) {
  own = o;
  if (timer || (!isContainer() && !isNative())) return;
  // The first walk a few minutes after the start (not while it is busiest), then every day.
  timer = setTimeout(function tick() {
    void check(true).catch((e) => console.error(`kriya-one: disk: ${(e as Error).message}`));
    timer = setTimeout(tick, DAY);
    timer.unref();
  }, 5 * 60_000);
  timer.unref();
}
