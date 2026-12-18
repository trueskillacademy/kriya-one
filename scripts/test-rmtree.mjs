// NAT-TESTSAFE2: how scripts/test.mjs removes a test file's temp folder. On macOS (where the runner can't find and
// kill what a file left running: its sweep reads /proc) a leaked process may still be writing into the folder, and
// rmSync fails with ENOTEMPTY, which crashed the whole run. Retry a few times; a folder that still can't go is
// reported and left in place, never thrown.
import fs from 'node:fs';

const RETRY = new Set(['ENOTEMPTY', 'EBUSY', 'EPERM', 'EMFILE', 'ENFILE']);
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Remove `dir` (recursively, missing is fine). true when it is gone; false (with a warning) when it could not go. */
export function rmTree(dir, { rm = (p) => fs.rmSync(p, { recursive: true, force: true }), tries = 10, delayMs = 100, warn = (m) => console.error(m) } = {}) {
  for (let i = 1; ; i++) {
    try {
      rm(dir);
      return true;
    } catch (e) {
      const code = e?.code || e?.message || String(e);
      if (!RETRY.has(e?.code) || i >= tries) {
        warn(`test: could not remove ${dir} (${code}${i > 1 ? `, after ${i} tries` : ''}): left in place`);
        return false;
      }
      sleepSync(delayMs);
    }
  }
}
