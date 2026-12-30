// Kriya One desktop shell: Kriya's data folder (~/Kriya), and the mark that says Kriya made it (MACF3: `uninstall --purge`
// takes the empty folder away only when it did).
import fs from 'node:fs';
import path from 'node:path';

/** MACF3: mark dataDir as created by Kriya when Kriya creates it for the first time (never if it already existed). */
export function ensureKriyaDir(dataDir) {
  if (!dataDir) return;
  try {
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(path.join(dataDir, '.kriya-created'), '');
    }
  } catch {}
}

/** Write a file of Kriya's data folder whole (a copy first, then in its place); the folder is made, and marked, when it isn't there. */
export function writeInKriyaDir(file, text) {
  ensureKriyaDir(path.dirname(file));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, text, 'utf8');
  fs.renameSync(`${file}.tmp`, file);
}
