// Is a file in Kriya One's own folder ($UPA_HOME/.one) the server's, or one another process in the container planted?
// One rule for every reader (one.ts, config.ts's engine at start, onehttps.ts, onereach-cli.ts), no imports of theirs.
//
// The Claude sessions run as `agent` and can write $UPA_HOME, so they could swap the folder for their own: a folder or
// file of another account of this container (agent, nobody…) is not trusted. Docker's file sharing on a Mac (Docker
// Desktop, colima) doesn't keep the owner the server wrote: after a restart its own files read as the Mac user's
// (501), which no process in here can be, so that is no plant. Before 0.4.8 only the server's own uid was trusted, and
// every restart on a Mac moved the folder aside and began the setup again. Where even that can't be told (the
// entrypoint's chown didn't stick: KRIYA_ONE_OWNERS=lost, or a file the server just wrote reads as someone else's:
// setOwnersKept), the owner isn't asked at all. Never a symlink (lstat).
import fs from 'node:fs';

const myUid = () => process.getuid?.() ?? 0;

/**
 * How the owner checks see the disk: lstat, which tests replace with a Mac's file sharing (colima on macOS's
 * Virtualization.Framework, virtiofs: a file keeps the uid that wrote it, a folder reads as root's, chown does nothing).
 */
export const disk = { lstat: (p: string): fs.Stats => fs.lstatSync(p) };

let kept: boolean | null = null;
/** one.ts, after its probe at start. */
export const setOwnersKept = (v: boolean) => void (kept = v);
export const ownersKept = () => kept ?? process.env.KRIYA_ONE_OWNERS !== 'lost';

let accountUids: Set<number> | null = null;
/** The uids of this container's own accounts (/etc/passwd): every process in here runs as one of them. */
export function accounts(passwd?: string): Set<number> {
  if (passwd === undefined && accountUids) return accountUids;
  let text = passwd ?? '';
  if (passwd === undefined) {
    try {
      text = fs.readFileSync('/etc/passwd', 'utf8');
    } catch {}
  }
  const set = new Set(text.split('\n').map((l) => Number(l.split(':')[2])).filter((n) => Number.isInteger(n)));
  if (passwd === undefined) accountUids = set;
  return set;
}

/** Is this folder or file (its lstat) the server's own? */
export const trustedOwner = (s: fs.Stats, uid = myUid(), keptOwners = ownersKept(), users: Set<number> = accounts()) =>
  !s.isSymbolicLink() && (s.uid === uid || !keptOwners || !users.has(s.uid));
