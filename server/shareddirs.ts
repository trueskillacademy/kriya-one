// The folders in the shared folder (/shared) that the server writes into: render_audio's Outputs, Telegram's
// Inbox/telegram. The server runs as `upa` (group agent); the shared folder and what the sessions, the host user or a
// host worker's copy-back made in it are the session user's (`agent`), often 755 (umask 022). So the server makes a
// folder it needs 2775 (group-writable, setgid: what goes in it stays in group agent), and, finding one it can't
// write, has its owner open it to the group (the server may run commands as the session user, safeenv.asSessionUser),
// the same as docker/entrypoint does for /shared/.mail. Asynchronous, with a time limit: never a stall on the server.
// (Found on 0.4.14-dev.1: render_audio's "Permission denied" on /shared/Outputs/<name>.mp3.part.)
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { defaultSystemPath } from './runtime.ts';
import { asSessionUser } from './safeenv.ts';

export class SharedDirError extends Error {}

const MODE = 0o2775;
const writable = (d: string) =>
  fs.promises.access(d, fs.constants.W_OK | fs.constants.X_OK).then(
    () => true,
    () => false,
  );
const statOf = (d: string) => fs.promises.stat(d).catch(() => null);

/** sh -c script as the session user ($1… = args), at most 15 s (POSIX split-user only). */
function asOwner(script: string, ...args: string[]): Promise<void> {
  if (process.platform === 'win32') return Promise.resolve();
  const c = asSessionUser('sh', ['-c', script, 'sh', ...args], { PATH: defaultSystemPath() });
  return new Promise((resolve, reject) =>
    execFile(c.file, c.args, { env: c.env, timeout: 15_000, windowsHide: true }, (err, _o, stderr) => (err ? reject(new Error(String(stderr || err.message).trim().slice(0, 300))) : resolve())),
  );
}

/** Opens a folder the server can't write to the group (as its owner, the session user), if that is who owns it. */
async function open(d: string) {
  if (process.platform === 'win32' || (await writable(d))) return;
  const gid = process.getgid?.();
  // chgrp only when the group isn't the server's own (the session user is in it); then u+rwx,g+rwxs.
  await asOwner('[ -z "$2" ] || [ "$(stat -c %g "$1")" = "$2" ] || chgrp "$2" "$1"; chmod u+rwx,g+rwxs "$1"', d, gid === undefined ? '' : String(gid)).catch(() => {});
}

const describe = (st: fs.Stats) => `${(st.mode & 0o7777).toString(8)}, owner ${st.uid}:${st.gid}`;

/** Makes a missing folder (and its missing parents) 2775; a parent closed to the server is left as it is: the session user makes the folder in it. */
async function make(dir: string) {
  const parent = path.dirname(dir);
  const pst = await statOf(parent);
  if (pst && !pst.isDirectory()) throw new SharedDirError(`${parent} is not a folder`);
  if (!pst && parent !== dir) await make(parent);
  try {
    await fs.promises.mkdir(dir, { mode: MODE });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') await asOwner('umask 002; mkdir -p "$1" && chmod g+rwxs "$1"', dir).catch(() => {});
  }
  const made = await statOf(dir);
  if (!made?.isDirectory()) throw new SharedDirError(`can't make ${dir}: ${parent} isn't writable for Kriya One's server`);
  // mkdir's mode goes through the umask and drops setgid; the server owns what it just made.
  if (process.platform !== 'win32' && made.uid === process.getuid?.() && (made.mode & 0o7777) !== MODE) await fs.promises.chmod(dir, MODE).catch(() => {});
}

/**
 * Makes sure the server can write into `dir` (a folder in the shared folder): a missing one is made 2775 (by the
 * server, or by the session user when the parent is closed to the server); one the server can't write is opened to
 * the group by its owner. A clear error if it still can't (a folder of another user's, a read-only mount).
 */
export async function ensureSharedDir(dir: string): Promise<string> {
  dir = path.resolve(dir);
  const st = await statOf(dir);
  if (st && !st.isDirectory()) throw new SharedDirError(`${dir} is not a folder`);
  if (!st) await make(dir);
  await open(dir);
  if (!(await writable(dir))) {
    const now = await statOf(dir);
    throw new SharedDirError(`Kriya One's server can't write ${dir} (${now ? describe(now) : 'gone'}): make it group-writable on the computer (chmod g+rwx), or remove it and Kriya One makes it`);
  }
  return dir;
}
