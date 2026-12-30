import { deleteApp, initializeApp, setLogLevel } from 'firebase/app';
import { connectAuthEmulator, inMemoryPersistence, initializeAuth, signInWithCustomToken } from 'firebase/auth';
import * as store from 'firebase/firestore/lite';

// Acts AS the person, never as the server. The server's own key would pass by firestore.rules; so a verb never gets it.
// It gets a connection that is signed in as this person, and firestore.rules decides about each read and write exactly
// as it does for the app in the browser. In the rules, `request.auth.token.kriya_agent == true` says an agent does it.

// The library writes each refused entry into the log, with its text and who wrote it.
setLogLevel('silent');
store.setLogLevel('silent');

const KEEP = 5 * 60_000; // after that the account is looked at again: closed accounts stop within five minutes
const MOST = 200;

export { store };
export function createPeople({ auth, config, emulator, now = Date.now }) {
  const kept = new Map();
  let n = 0;
  const drop = (uid) => {
    const p = kept.get(uid);
    kept.delete(uid);
    // A call that still runs may finish first.
    if (p) setTimeout(() => void p.me.then((m) => deleteApp(m.app)).catch(() => {}), 60_000).unref();
  };
  async function signIn(uid) {
    const user = await auth.getUser(uid); // must be there: a custom token alone would make the account anew
    if (user.disabled) throw new Error('closed');
    const app = initializeApp(config, `person-${++n}`);
    try {
      const a = initializeAuth(app, { persistence: inMemoryPersistence });
      if (emulator.auth) connectAuthEmulator(a, `http://${emulator.auth}`, { disableWarnings: true });
      await signInWithCustomToken(a, await auth.createCustomToken(uid, { kriya_agent: true }));
      const db = store.getFirestore(app);
      if (emulator.firestore) store.connectFirestoreEmulator(db, ...emulator.firestore.split(':').map((x, i) => (i ? Number(x) : x)));
      return { app, db, uid, email: user.email ?? null, name: user.displayName ?? null };
    } catch (e) {
      await deleteApp(app).catch(() => {});
      throw e;
    }
  }
  return {
    async as(uid) {
      const had = kept.get(uid);
      if (had && had.until > now()) return had.me;
      drop(uid);
      if (kept.size >= MOST) drop(kept.keys().next().value);
      const me = signIn(uid);
      kept.set(uid, { me, until: now() + KEEP });
      me.catch(() => kept.get(uid)?.me === me && kept.delete(uid));
      return me;
    },
  };
}
