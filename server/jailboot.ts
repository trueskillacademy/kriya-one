import { audit } from './guard.ts';
import { enqueue } from './inbox.ts';
import { canaryText, jailStatus, watchCanary } from './jail.ts';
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
  console.log(`kriya-one: command jail on (Landlock ABI ${st.abi}, network ${st.network ? 'allow-list' : 'not limited'}${st.reason ? `: ${st.reason}` : ''})`);
  watchCanary(canaryAlert);
  return st;
}
