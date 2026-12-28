// The captions on the screen, kept in the app's own private folder (0600): they are there again after a restart.

import fs from 'node:fs';
import path from 'node:path';

const MOST = 500; // the newest

/** Finished captions, oldest first; none when there is no file or it can't be read. */
export function readCaptions(file) {
  if (!file) return [];
  try {
    const list = JSON.parse(fs.readFileSync(file, 'utf8')).captions;
    return list.filter((e) => Number.isInteger(e?.seq) && typeof e.english === 'string' && typeof e.hindi === 'string' && ['done', 'error'].includes(e.status)).sort((a, b) => a.seq - b.seq);
  } catch {
    return [];
  }
}

export function writeCaptions(file, entries) {
  if (!file) return;
  const captions = entries.filter((e) => ['done', 'error'].includes(e.status)).slice(-MOST);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(`${file}.new`, JSON.stringify({ captions }), { mode: 0o600 });
    fs.renameSync(`${file}.new`, file);
  } catch {
    // Not kept: the captions on the screen stay as they are.
  }
}
