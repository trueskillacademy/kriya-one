import fs from 'node:fs';
import { config, paths } from './config.ts';
import { audit } from './guard.ts';
import { enqueue } from './inbox.ts';
import { canaryText, jailStatus, reapOrphans, watchCanary } from './jail.ts';
import { watchDenials } from './jaildeny.ts';
import { nativeGuardStatus } from './nativeguard.ts';
import { moveKeyApart } from './onevault.ts';
import { store } from './store.ts';

// SEC1 at start (main.ts): say whether commands are jailed, and wire the canary to the master's inbox, the chat and
// the audit log. Apart from jail.ts so the sessions' modules don't import the inbox.

/** One alert per canary event: an event line in the chat, an inbox item for the master, an audit row. */
export function canaryAlert(ev: { kind: string; at: string; path: string }) {
  const text = canaryText(ev);
  store.postChat('event', `Security: the canary credentials file ${ev.kind === 'read' ? 'was read' : `was ${ev.kind}`} (${ev.path})`, { kind: 'jail-canary' });
  enqueue('security · canary', text);
  audit({ kind: 'jail', result: 'flagged', action: `canary ${ev.kind}`, path: ev.path, session: 'unknown', reason: 'canary credentials file touched', untrusted: [] });
}

export function startJail() {
  // SEC1 step 3: a vault key from before moves to KRIYA_ONE_VAULT_KEY_FILE when one is set (onevault.ts).
  if (process.env.KRIYA_MODE === 'one') moveKeyApart();
  // D13: in native runtime, probe the OS native guard (Linux Bubblewrap / macOS Seatbelt / Windows Job Object + Restricted Token) honestly.
  if (config.runtime === 'native') {
    const ng = nativeGuardStatus(true);
    if (ng.available) {
      if (ng.backend === 'seatbelt') {
        console.log('kriya-one: native guard on (macOS Seatbelt / sandbox-exec)');
      } else if (ng.platform === 'win32') {
        console.log(`kriya-one: native guard on (${ng.backend}, job-object=${ng.jobObject ? 'on' : 'off'}, restricted-token=${ng.restrictedToken ? 'on' : 'off'})`);
      } else {
        console.log(`kriya-one: native guard on (${ng.backend}, systemd-scope=${ng.systemdScope ? 'on' : 'off'}, seccomp=${ng.seccomp ? 'on' : 'off'})`);
      }
    } else if (ng.mode === 'unguarded') {
      console.warn(`kriya-one: native guard UNGUARDED (explicit KRIYA_NATIVE_GUARD=unguarded; ${ng.reason})`);
    } else {
      console.error(`kriya-one: WARNING: native guard unavailable (${ng.reason})${ng.hint ? `\n  Fix: ${ng.hint}` : ''}`);
      const key = `native-guard-off:${ng.seatbelt ?? ng.bwrap}:${ng.reason}`;
      if ((store.state as { jailNotice?: string }).jailNotice !== key) {
        store.update((s) => ((s as { jailNotice?: string }).jailNotice = key));
        enqueue('security · native guard', `The native worker guard is unavailable on this machine (${ng.reason}).${ng.hint ? ` Fix: ${ng.hint}` : ''}`);
      }
    }
    return jailStatus(true);
  }
  const st = jailStatus(true);
  if (!st.wanted) {
    console.log(`kriya-one: command jail: off (${st.reason})`);
    return st;
  }
  if (!st.on) {
    console.error(`kriya-one: WARNING: command jail unavailable (${st.reason}): agents' commands can read the engines' sign-ins`);
    // Once per kind of reason, not every start.
    const key = `jail-off:${st.reason}`;
    if ((store.state as { jailNotice?: string }).jailNotice !== key) {
      store.update((s) => ((s as { jailNotice?: string }).jailNotice = key));
      enqueue('security · command jail', `The command jail is OFF on this machine (${st.reason}). Commands you and your workers run can read the engines' sign-ins and Kriya's state. Tell the user once: Settings → About shows it; Linux 5.13+ with Landlock enabled fixes it (6.7+ also limits the network).`);
    }
    return st;
  }
  console.log(`kriya-one: command jail on (Landlock ABI ${st.abi}, network ${st.network ? 'any website, through the proxy' : 'not limited'}${st.reason ? `: ${st.reason}` : ''})`);
  watchCanary(canaryAlert);
  // SB1: the jail's log (state/logs/jail.jsonl) must have its folder: a refusal is logged there by the command's user.
  try {
    fs.mkdirSync(paths.logs, { recursive: true, mode: 0o2775 });
  } catch {
    /* logged where it can */
  }
  // SB1: a protected path a command was refused is a chat line the user sees (the assistant read it in the output).
  watchDenials((text, d) => {
    store.postChat('event', text, { kind: 'jail-denied', path: d.path });
    audit({ kind: 'jail', result: 'refused', action: 'protected path', path: d.path, session: d.session ?? 'unknown', reason: d.why ?? 'protected', untrusted: [] });
  });
  return st;
}

let sweep: NodeJS.Timeout | null = null;

/**
 * JAIL3: every half hour (and once a minute after the start), end the jailed processes of sessions the server no
 * longer runs (`live`: the master and the workers not ended), older than KRIYA_JAIL_ORPHAN_HOURS (default 6): what a
 * worker left behind before a restart or a crash. A worker's own leftovers go when it finishes or is stopped.
 */
export function startOrphanReaper(live: () => string[], everyMs = 30 * 60_000) {
  if (sweep || !jailStatus().on) return;
  const run = () => void reapOrphans(live()).catch(() => {});
  sweep = setInterval(run, everyMs);
  sweep.unref();
  setTimeout(run, 60_000).unref();
}
