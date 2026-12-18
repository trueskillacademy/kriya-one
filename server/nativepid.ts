import fs from 'node:fs';
import path from 'node:path';

// NAT-ORPHAN1 · Kriya Native without a service manager (kriya-native.sh --no-systemd, no systemd --user, no launchd):
// "Restart Kriya" (onelogs.ts relauncher) and a self-restart (one.ts respawnDetachedSelf) start a NEW server detached
// from the PID kriya-native.sh recorded in kriya-native.pid, so `kriya-native.sh stop` and uninstall --purge left it
// running. The server's PID goes to <instance>/kriya-server.pid: written by each server at boot, and at once by the
// process that restarts it (the helper's or the new child's PID), so stop finds whichever is there. Under systemd,
// launchd or the Windows supervisor nothing is written: they track the process themselves.

export const SERVER_PID_FILE = 'kriya-server.pid';

/** The instance folder (~/Kriya/<name>, the agent root's parent), or null outside Kriya Native. */
export function instanceDir(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.KRIYA_RUNTIME !== 'native') return null;
  const agent = env.KRIYA_AGENT_ROOT || env.UPA_HOME;
  return agent ? path.dirname(path.resolve(agent)) : null;
}

/** Does a service manager bring this process back (systemd, launchd, the Windows supervisor)? */
export function supervised(env: NodeJS.ProcessEnv = process.env): boolean {
  return !!env.INVOCATION_ID || env.KRIYA_WIN_SUPERVISED === '1' || /^in\.getkriya\./.test(env.XPC_SERVICE_NAME ?? '');
}

/** Record `pid` as this instance's server (no-op when supervised or not native). Returns the file written, or null. */
export function recordServerPid(pid: number | undefined, env: NodeJS.ProcessEnv = process.env): string | null {
  const dir = instanceDir(env);
  if (!dir || !pid || supervised(env) || !fs.existsSync(dir)) return null;
  const f = path.join(dir, SERVER_PID_FILE);
  try {
    const tmp = `${f}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${pid}\n`, { mode: 0o600 });
    fs.renameSync(tmp, f);
    return f;
  } catch {
    return null;
  }
}
