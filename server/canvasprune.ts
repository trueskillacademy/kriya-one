import fs from 'node:fs';
import path from 'node:path';
import { stopApp } from './apps.ts';
import { publishCanvas } from './canvas.ts';
import { paths } from './config.ts';
import { store, type CanvasItem } from './store.ts';

// Canvas version pruning. Every canvas_show makes a new version folder (canvas/<id>/v<n>/); this keeps each item to
// the newest N of them, N being UPA_CANVAS_VERSIONS (default 5).
//
// Kept on top of the newest N, and not counted in N, because they are the record of a decision or a review:
// - a version with Point & say pins (version.reviews, server/review.ts);
// - a version an approval was asked for that is pending or approved (approval.itemId + approval.version);
// The version the panel shows (item.current) is kept too, so nobody's screen goes blank; it counts toward N when it is
// among the newest N.
// A pruned version's folder is deleted, its entry leaves the item, and its start.sh backend (if any) is stopped.
// Runs after every new version and once at boot (startCanvasPrune).

const envKeep = () => clamp(Number(process.env.UPA_CANVAS_VERSIONS) || 5);
const clamp = (n: number) => Math.min(100, Math.max(1, Math.round(n)));

export const canvasKeep = () => envKeep();

/** The setting comes from the environment; nothing to fetch. */
export function refreshCanvasKeep(_force = false): Promise<void> {
  return Promise.resolve();
}

/** The versions of an item that are kept regardless of N and don't count toward it (pins, approvals). */
export function protectedVersions(item: CanvasItem): Set<number> {
  const out = new Set<number>();
  for (const v of item.versions) if (v.reviews?.length) out.add(v.n);
  for (const a of store.state.approvals) {
    if (a.itemId === item.id && a.version !== null && (a.status === 'approved' || a.status === 'pending')) out.add(a.version);
  }
  return out;
}

/** Prune one item to the newest `keep` versions plus the protected ones; returns the version numbers removed. */
export function pruneItem(item: CanvasItem, keep = canvasKeep()): number[] {
  if (item.kind === 'tool') return []; // one live version, nothing on disk
  const prot = protectedVersions(item);
  const newest = item.versions.filter((v) => !prot.has(v.n)).sort((a, b) => b.n - a.n);
  // The version on screen stays too; it counts toward N when it is among the newest.
  const drop = newest.slice(keep).filter((v) => v.n !== item.current);
  if (!drop.length) return [];
  const gone = new Set(drop.map((v) => v.n));
  store.update(() => (item.versions = item.versions.filter((v) => !gone.has(v.n))));
  for (const v of drop) {
    stopApp(`canvas-${item.id}-v${v.n}`);
    // Only folders inside canvas/<id>/ are deleted, whatever the state says.
    const dir = path.join(paths.canvas, item.id, `v${v.n}`);
    if (v.dir && path.resolve(v.dir) === dir) fs.rmSync(dir, { recursive: true, force: true });
  }
  return [...gone].sort((a, b) => a - b);
}

/** Prune every item (at boot, and when the setting goes down). */
export function pruneAll(keep = canvasKeep()) {
  let n = 0;
  for (const item of store.state.canvas.items) n += pruneItem(item, keep).length;
  if (n) publishCanvas();
  if (n) console.log(`canvas versions: pruned ${n} old version${n === 1 ? '' : 's'} (keeping ${keep} per item)`);
  return n;
}

/** After a new version of `item`: prune it, and look for a new setting in the background. */
export function afterNewVersion(item: CanvasItem) {
  pruneItem(item);
  void refreshCanvasKeep();
}

/** Boot: fetch the setting, then prune every item once. */
export function startCanvasPrune() {
  void refreshCanvasKeep(true).finally(() => {
    try {
      pruneAll();
    } catch (e) {
      console.error(`canvas versions: ${(e as Error).message}`);
    }
  });
}
