import crypto from 'node:crypto';

// What a person allowed an agent, one document each. Its code and tokens are long random words, and only their hashes
// are kept: whoever reads the database can't use them, and there is no key to lose. A token says which document it
// belongs to ("kat.<document>.<secret>"), so every check is one read, and taking back works at once.

export const COLLECTION = 'kriya_agents';
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
export const LIFE = { code: MIN, access: 15 * MIN, refresh: 30 * DAY, grant: 365 * DAY };
const MOST = 20;

const hash = (s) => crypto.createHash('sha256').update(s).digest('base64url');
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const secret = () => crypto.randomBytes(32).toString('base64url');
const read = (token, kind) => {
  const m = typeof token === 'string' ? token.match(/^(kac|kat|krt)\.([0-9a-f]{32})\.([\w-]{43})$/) : null;
  return m && (!kind || m[1] === kind) ? { kind: m[1], id: m[2], hash: hash(m[3]) } : null;
};
const VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;
const no = (error, error_description) => ({ error, error_description });
const NOT_VALID = no('invalid_grant', 'This is not valid any more. Ask the person again.');

export function createGrants({ db, now = Date.now }) {
  const at = (id) => db.collection(COLLECTION).doc(id);
  const over = (g) => now() > g.ends || (g.refresh ? now() > g.refresh.ends : now() > g.code.ends);

  /** New tokens in place of the ones before. An access token that was given out stays good for its few minutes. */
  function give(g, id, scopes) {
    const [access, refresh] = [secret(), secret()];
    g.access = [...(g.access ?? []).filter((a) => a.ends > now()), { hash: hash(access), ends: now() + LIFE.access, scopes }].slice(-4);
    g.refresh = { hash: hash(refresh), ends: now() + LIFE.refresh };
    g.used = now();
    return { access_token: `kat.${id}.${access}`, token_type: 'Bearer', expires_in: LIFE.access / 1000, refresh_token: `krt.${id}.${refresh}`, scope: scopes.join(' ') };
  }
  /** One at a time for each document. `f` changes it and answers; null from it: the whole permission ends. */
  const change = (id, f) =>
    db.runTransaction(async (t) => {
      const d = await t.get(at(id));
      if (!d.exists) return NOT_VALID;
      const g = d.data();
      const r = f(g);
      if (r === null) return t.delete(at(id)), NOT_VALID;
      if (!r.error) t.set(at(id), g);
      return r;
    });

  return {
    /** The person said yes. The code goes to the client by way of the browser. */
    async allow({ uid, client, redirect, challenge, scopes, resource }) {
      const mine = (await db.collection(COLLECTION).where('uid', '==', uid).get()).docs.map((d) => ({ ref: d.ref, g: d.data() }));
      const live = mine.filter((m) => !over(m.g)).sort((a, b) => b.g.used - a.g.used);
      await Promise.all([...mine.filter((m) => !live.includes(m)), ...live.slice(MOST - 1)].map((m) => m.ref.delete()));
      const id = crypto.randomBytes(16).toString('hex');
      const code = secret();
      await at(id).set({ uid, client: client.id, name: client.name, scopes, resource, at: now(), used: now(), ends: now() + LIFE.grant, code: { hash: hash(code), ends: now() + LIFE.code, redirect, challenge, spent: false } });
      return `kac.${id}.${code}`;
    },

    async redeem({ code, clientId, redirect, verifier, resource }) {
      const c = read(code, 'kac');
      if (!c) return NOT_VALID;
      return change(c.id, (g) => {
        if (!same(c.hash, g.code.hash)) return NOT_VALID;
        // Used before: somebody has a copy of it. What it gave ends too. A wrong try spends it as well.
        if (g.code.spent || now() > g.code.ends || g.client !== clientId || (redirect !== undefined && g.code.redirect !== redirect)) return null; // OAuth 2.1 no longer sends it here
        if (typeof verifier !== 'string' || !VERIFIER.test(verifier) || !same(hash(verifier), g.code.challenge)) return null;
        if (resource !== undefined && resource !== g.resource) return no('invalid_target', 'This permission is for another address.');
        g.code.spent = true;
        return give(g, c.id, g.scopes);
      });
    },

    async refresh({ token, clientId, scope, resource }) {
      const r = read(token, 'krt');
      if (!r) return NOT_VALID;
      return change(r.id, (g) => {
        // Not the newest one: it was used before, by the client or by a thief. Nobody can tell, so everything ends.
        if (!g.refresh || !same(r.hash, g.refresh.hash) || g.client !== clientId || over(g)) return null;
        if (resource !== undefined && resource !== g.resource) return no('invalid_target', 'This permission is for another address.');
        const scopes = scope === undefined ? g.scopes : [...new Set(scope.split(' ').filter(Boolean))];
        if (!scopes.length || !scopes.every((s) => g.scopes.includes(s))) return no('invalid_scope', 'The person did not allow that.');
        return give(g, r.id, scopes);
      });
    },

    /** For each call of an agent: who it is for, or null. */
    async check(token) {
      const a = read(token, 'kat');
      const d = a && (await at(a.id).get());
      if (!d?.exists) return null;
      const g = d.data();
      const t = (g.access ?? []).find((x) => same(x.hash, a.hash));
      return t && t.ends > now() && g.ends > now() ? { uid: g.uid, clientId: g.client, scopes: t.scopes, resource: g.resource, expiresAt: t.ends, grant: a.id } : null;
    },

    async revoke(token) {
      const r = read(token);
      if (!r || r.kind === 'kac') return;
      await change(r.id, (g) => (same(r.hash, g.refresh?.hash) || (g.access ?? []).some((a) => same(r.hash, a.hash)) ? null : NOT_VALID));
    },

    async list(uid) {
      const all = (await db.collection(COLLECTION).where('uid', '==', uid).get()).docs.map((d) => ({ id: d.id, g: d.data() }));
      return all.filter((x) => x.g.refresh && !over(x.g)).sort((a, b) => b.g.used - a.g.used).map(({ id, g }) => ({ id, name: g.name, client: new URL(g.client).hostname, scopes: g.scopes, at: g.at, used: g.used }));
    },
    async remove(uid, id) {
      if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id)) return false;
      const d = await at(id).get();
      if (!d.exists || d.data().uid !== uid) return false;
      await at(id).delete();
      return true;
    },
  };
}
