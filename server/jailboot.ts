import { config } from './config.ts';
import { enqueue } from './inbox.ts';
import { nativeGuardStatus } from './nativeguard.ts';
import { moveKeyApart } from './onevault.ts';
import { store } from './store.ts';

// At start (main.ts): say honestly whether the OS guard fences the assistant's engines and commands (Linux
// Bubblewrap + seccomp, macOS Seatbelt, Windows Job Object + Restricted Token), and tell the master once when it
// can't. Apart from nativeguard.ts so the sessions' modules don't import the inbox.

export function startJail() {
  // SEC1 step 3: a vault key from before moves to KRIYA_ONE_VAULT_KEY_FILE when one is set (onevault.ts).
  if (config.mode === 'one') moveKeyApart();
  // A source checkout run (npm start, tests) is not an installed Kriya: nothing to probe or tell.
  if (config.runtime !== 'native') return null;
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
  return ng;
}
