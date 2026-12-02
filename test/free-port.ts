// Kept for older call sites: freePort(from, span, offsets) now ignores the range and reserves a block that covers the
// offsets, through test/harness.ts. New tests import freePort from './harness.ts' and ask for the block they need.
import { freePort as reserve } from './harness.ts';

export async function freePort(_from?: number, _span?: number, offsets: number[] = []): Promise<number> {
  return reserve(Math.max(0, ...offsets) + 1);
}
