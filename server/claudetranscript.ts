// Where Claude Code files a session's transcript: <claude home>/projects/<its cwd with every non-alphanumeric as '-'>/
// <session id>.jsonl, where cwd is the PHYSICAL path (getcwd follows symlinks). Kriya decides --resume versus
// --session-id by whether that file exists, so it must name the same folder (NAT-SESSRP1). Used by server/session.ts
// (the master and local workers) and server/hosts/hostworkers.ts (host workers, here and over ssh).
import fs from 'node:fs';
import path from 'node:path';

const projectKey = (dir: string) => dir.replace(/[^a-zA-Z0-9]/g, '-');
const file = (claudeHome: string, dir: string, sessionId: string) => path.join(claudeHome, 'projects', projectKey(dir), `${sessionId}.jsonl`);
const exists = (p: string) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

/** The transcript on this computer: the realpath of cwd (path.resolve when the folder is gone); a transcript an older
 * build filed under the symlinked spelling is still found. */
export function claudeTranscriptPath(claudeHome: string, cwd: string, sessionId: string): string {
  const resolved = path.resolve(cwd);
  let real = resolved;
  try {
    real = fs.realpathSync(resolved);
  } catch {}
  if (real !== resolved && !exists(file(claudeHome, real, sessionId)) && exists(file(claudeHome, resolved, sessionId))) return file(claudeHome, resolved, sessionId);
  return file(claudeHome, real, sessionId);
}

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** The same check on another machine, as one sh condition (true when the transcript is there): the folder's physical
 * path comes from `cd <folder> && pwd -P` on that machine; the path.resolve spelling is the fallback. */
export function remoteTranscriptTest(claudeHome: string, cwd: string, sessionId: string): string {
  const resolved = path.posix.resolve(cwd);
  const projects = path.posix.join(claudeHome, 'projects');
  return (
    `{ _kr=$(cd ${q(resolved)} 2>/dev/null && pwd -P) && test -f ${q(projects + '/')}"$(printf %s "$_kr" | LC_ALL=C sed 's/[^a-zA-Z0-9]/-/g')"${q(`/${sessionId}.jsonl`)}; } ` +
    `|| test -f ${q(path.posix.join(projects, projectKey(resolved), `${sessionId}.jsonl`))}`
  );
}
