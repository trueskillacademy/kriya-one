import fs from 'node:fs';
import path from 'node:path';

// NAT-WIN4 · On Windows no guarded engine has to cross a junction or a symlink.
//
// kriya-win-guard starts an engine under a restricted token (CreateRestrictedToken DISABLE_MAX_PRIVILEGE|LUA_TOKEN) in a
// Job Object, and its commands in an AppContainer (nativeguard.ts winGuardIsolation, host/cmd/kriya-win-guard).
// Windows will not let such a process traverse an NTFS mount point (junction) made by a less-trusted creator: the open
// fails with ERROR_UNTRUSTED_MOUNT_POINT (448, NTSTATUS 0xC00004BE, "The path cannot be traversed because it contains
// an untrusted mount point"). The server makes its links under the user's own medium-integrity token, so every
// junction it made in a session HOME was one: on oldwindows agy could not open
// state\sessions\master\agy\.gemini\antigravity-cli\installation_id (a junction to the real ~/.gemini/antigravity-cli),
// and its probe answered nothing ("agy unknown"). Symlinks are reparse points too (and need Developer Mode to make), and
// hard links only for files on one volume: neither is used. So on Windows a session HOME holds copies of the few files an engine
// needs from the real profile, synced back when the engine changes them (a refreshed sign-in); macOS and Linux keep
// their links. findLinks is the check (the start-up self-check and test/rc050-guard-invariant.test.ts).

/** Is a link in a session HOME something the guarded engine can't cross on this platform (Windows)? */
export const linksForbidden = (platform: NodeJS.Platform = process.platform) => platform === 'win32';

const lstat = (p: string, fsApi: typeof fs) => {
  try {
    return fsApi.lstatSync(p);
  } catch {
    return null;
  }
};

/**
 * Every link (symlink, or junction: Node's lstat calls both a symbolic link on Windows) at or under `dir`, at most
 * `depth` folders down, never following one. A missing `dir` has none.
 */
export function findLinks(dir: string, depth = 4, fsApi: typeof fs = fs): string[] {
  const st = lstat(dir, fsApi);
  if (!st) return [];
  if (st.isSymbolicLink()) return [dir];
  if (!st.isDirectory() || depth < 1) return [];
  const out: string[] = [];
  let ents: fs.Dirent[];
  try {
    ents = fsApi.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) out.push(p);
    else if (e.isDirectory()) out.push(...findLinks(p, depth - 1, fsApi));
  }
  return out;
}

/** Remove one link entry: the link itself (unlink, else rmdir for a Windows junction), never what it points at. */
export function removeLinkEntry(p: string, fsApi: typeof fs = fs): boolean {
  if (!lstat(p, fsApi)?.isSymbolicLink()) return false;
  try {
    fsApi.unlinkSync(p);
  } catch {
    fsApi.rmdirSync(p);
  }
  return true;
}

/** Remove every link at or under `dir` (findLinks); the paths removed. */
export function removeLinks(dir: string, depth = 4, fsApi: typeof fs = fs): string[] {
  const out: string[] = [];
  for (const p of findLinks(dir, depth, fsApi)) {
    try {
      if (removeLinkEntry(p, fsApi)) out.push(p);
    } catch (e) {
      console.error(`nolinks: could not remove the link ${p}: ${(e as Error).message}`);
    }
  }
  return out;
}

const sameBytes = (a: string, b: string, fsApi: typeof fs) => {
  try {
    return fsApi.readFileSync(a).equals(fsApi.readFileSync(b));
  } catch {
    return false;
  }
};

/** Copy a regular file over `dst` (tmp + rename, `src`'s mtime kept), unless it already has the same bytes; true when copied. */
export function copyFileIn(src: string, dst: string, fsApi: typeof fs = fs): boolean {
  let st: fs.Stats;
  try {
    st = fsApi.statSync(src);
  } catch {
    return false;
  }
  if (!st.isFile()) return false;
  removeLinkEntry(dst, fsApi);
  const cur = lstat(dst, fsApi);
  if (cur?.isFile() && cur.size === st.size && sameBytes(src, dst, fsApi)) return false;
  if (cur?.isDirectory()) fsApi.rmSync(dst, { recursive: true, force: true });
  fsApi.mkdirSync(path.dirname(dst), { recursive: true });
  const tmp = `${dst}.kriya-tmp-${process.pid}`;
  fsApi.copyFileSync(src, tmp);
  fsApi.utimesSync(tmp, st.atime, st.mtime);
  fsApi.renameSync(tmp, dst);
  return true;
}

/**
 * A copy the engine changed goes back to the real file: only while the real one exists (a sign-out meanwhile is not
 * undone), its bytes differ and the copy is the newer one. True when copied back.
 */
export function syncFileBack(copy: string, real: string, fsApi: typeof fs = fs): boolean {
  const c = lstat(copy, fsApi);
  const r = lstat(real, fsApi);
  if (!c?.isFile() || c.size === 0 || !r?.isFile()) return false;
  if (c.mtimeMs <= r.mtimeMs || sameBytes(copy, real, fsApi)) return false;
  const tmp = `${real}.kriya-tmp-${process.pid}`;
  fsApi.copyFileSync(copy, tmp);
  fsApi.utimesSync(tmp, c.atime, c.mtime);
  fsApi.renameSync(tmp, real);
  return true;
}

/**
 * A sign-in file (Codex's auth.json) into an engine's HOME: linked on macOS and Linux (the engine refreshes the real
 * one), copied on Windows (syncFileBack after the turn). No sign-in: whatever was there goes ('none').
 */
export function placeSignInFile(src: string, dst: string, platform: NodeJS.Platform = process.platform, fsApi: typeof fs = fs): 'link' | 'copy' | 'none' {
  const has = (() => {
    try {
      return fsApi.statSync(src).isFile();
    } catch {
      return false;
    }
  })();
  if (!has) {
    if (!removeLinkEntry(dst, fsApi)) fsApi.rmSync(dst, { force: true });
    return 'none';
  }
  if (linksForbidden(platform)) {
    copyFileIn(src, dst, fsApi);
    return 'copy';
  }
  if (!removeLinkEntry(dst, fsApi)) fsApi.rmSync(dst, { force: true });
  try {
    fsApi.symlinkSync(src, dst);
    return 'link';
  } catch {
    copyFileIn(src, dst, fsApi);
    return 'copy';
  }
}
