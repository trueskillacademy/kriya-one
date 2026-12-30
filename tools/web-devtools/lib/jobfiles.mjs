// GUARD-RELAX1 (a) · Screenshots, traces and reports in the worker's own job folder.
// This tool runs outside the worker's sandbox, so what it writes is not held by it. The test browser's server
// therefore still writes only into its own folder (policy.mjs); the relay (mcp.mjs) then copies the files over with
// saveInto, which resolves links and never writes outside the job folder. Nothing is read from the job folder.
// The server names the folder (server/tools.ts devtoolsSaveTo); without it nothing is opened. An untrusted worker
// gets none. Tested in test/guardrelax1-devtools.test.ts.
import fs from 'node:fs';
import path from 'node:path';

/** The one argument that says where a call saves its files; the calls that are not here save nothing in a job folder. */
export const SAVES = {
  take_screenshot: 'filePath',
  performance_start_trace: 'filePath',
  performance_stop_trace: 'filePath',
  lighthouse_audit: 'outputDirPath', // a folder; the others name a file
};

export function jobFolder(env = process.env) {
  const f = env.KRIYA_DEVTOOLS_SAVE_TO;
  return f && path.isAbsolute(f) && env.UPA_UNTRUSTED !== '1' ? f : null;
}

const within = (p, root) => {
  const rel = path.relative(root, p);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};
const lstat = (p) => fs.lstatSync(p, { throwIfNoEntry: false, bigint: true });

/** The real place of a folder that may not be there yet, or null when it is not in the job folder. */
function realDir(dir, job) {
  let there = path.resolve(dir);
  const rest = [];
  // The part that exists (a link counts, also one that leads nowhere: realpath then fails).
  while (!lstat(there)) {
    if (path.dirname(there) === there) return null;
    rest.unshift(path.basename(there));
    there = path.dirname(there);
  }
  try {
    const real = path.join(fs.realpathSync(there), ...rest);
    return within(real, fs.realpathSync(job)) ? real : null;
  } catch {
    return null;
  }
}

/** Where this call would save in the job folder: { key, dir, name } (name null: a folder), or null when it doesn't. */
export function jobTarget(tool, args, job) {
  const key = Object.hasOwn(SAVES, tool) ? SAVES[tool] : null;
  const p = key && args?.[key];
  if (!job || typeof p !== 'string' || !path.isAbsolute(p)) return null;
  const full = path.resolve(p);
  const name = key === 'filePath' ? path.basename(full) : null;
  const dir = realDir(name === null ? full : path.dirname(full), job);
  if (!dir || (name !== null && lstat(path.join(dir, name))?.isSymbolicLink())) return null;
  return { key, dir, name };
}

const { O_RDONLY, O_WRONLY, O_CREAT, O_NOFOLLOW = 0, O_NONBLOCK = 0, O_DIRECTORY = 0 } = fs.constants;
const refused = (why) => new Error(`not saved in your job folder: ${why}`);

/**
 * Copy the files of `stage` into `dir`, which must be in `job`. The worker can change its folder while this runs, so
 * the check alone is not enough:
 * - Linux: each folder is opened from the one above it, never through a link, and the file from the last one.
 * - elsewhere: the file that was opened must be the very one at the checked place, before anything is written to it.
 * A file with a second name (a hard link) is refused: the other name may be outside.
 * hooks (tests): beforeOpen(); byPath: the way for the other systems.
 */
export function saveInto(stage, dir, job, hooks = {}) {
  const root = fs.realpathSync(job);
  const real = realDir(dir, job);
  if (!real) throw refused(`${dir} is not in your folder (or a link leads out of it)`);
  const byFd = process.platform === 'linux' && !hooks.byPath;
  const fds = [];
  const openDir = (p) => {
    try {
      fds.push(fs.openSync(p, O_RDONLY | O_DIRECTORY | O_NOFOLLOW));
    } catch (e) {
      if (e.code === 'ENOENT') throw e;
      throw refused(`${dir} is a link or not a folder`);
    }
    return `/proc/self/fd/${fds.at(-1)}`;
  };
  try {
    let at = byFd ? openDir(root) : root;
    for (const part of path.relative(root, real).split(path.sep).filter(Boolean)) {
      const next = path.join(at, part);
      if (!lstat(next)) fs.mkdirSync(next);
      if (!lstat(next)?.isDirectory()) throw refused(`${dir} is a link or not a folder`);
      at = byFd ? openDir(next) : next;
    }
    hooks.beforeOpen?.();
    return fs.readdirSync(stage).map((name) => {
      write(path.join(stage, name), path.join(at, name), byFd ? null : { dir: at, root });
      return path.join(real, name);
    });
  } finally {
    for (const fd of fds) fs.closeSync(fd);
  }
}

function write(from, to, check) {
  if (lstat(to)?.isSymbolicLink()) throw refused(`${path.basename(to)} is a link`);
  let fd;
  try {
    fd = fs.openSync(to, O_WRONLY | O_CREAT | O_NOFOLLOW | O_NONBLOCK, 0o644); // not emptied before the checks below
  } catch (e) {
    throw refused(e.code === 'ELOOP' ? `${path.basename(to)} is a link` : `${path.basename(to)} can't be written (${e.code})`);
  }
  try {
    const st = fs.fstatSync(fd, { bigint: true });
    if (!st.isFile() || st.nlink !== 1n) throw refused(`${path.basename(to)} is a link or not a plain file`);
    if (check) {
      const now = lstat(to);
      if (fs.realpathSync(check.dir) !== check.dir || !within(check.dir, check.root) || !now || now.isSymbolicLink() || now.ino !== st.ino || now.dev !== st.dev) throw refused('its folder became a link');
    }
    fs.ftruncateSync(fd, 0);
    const src = fs.openSync(from, O_RDONLY | O_NOFOLLOW);
    try {
      const buf = Buffer.allocUnsafe(1 << 20);
      for (let n; (n = fs.readSync(src, buf, 0, buf.length, null)) > 0; ) for (let o = 0; o < n; ) o += fs.writeSync(fd, buf, o, n - o);
    } finally {
      fs.closeSync(src);
    }
  } finally {
    fs.closeSync(fd);
  }
}
