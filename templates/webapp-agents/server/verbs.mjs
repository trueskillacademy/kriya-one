// What verbs.mjs may say, and what each kind of verb means for an agent. No package is needed for this file.

const DOES = {
  read: { scope: 'read', annotations: { readOnlyHint: true, openWorldHint: false } },
  add: { scope: 'write', annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  change: { scope: 'write', annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false } },
  delete: { scope: 'write', annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false } },
};

/** A sentence for the agent, as it stands. */
export class Say extends Error {}

/** What a verb marked 'read' has of firebase/firestore/lite. A list of what it may: what the library gets later is not on it. */
export const READS = ['aggregateFieldEqual', 'aggregateQuerySnapshotEqual', 'and', 'average', 'collection', 'collectionGroup', 'count', 'doc', 'documentId', 'endAt', 'endBefore', 'getAggregate', 'getCount', 'getDoc', 'getDocs', 'limit', 'limitToLast', 'or', 'orderBy', 'query', 'queryEqual', 'refEqual', 'snapshotEqual', 'startAfter', 'startAt', 'sum', 'vector', 'where', 'Bytes', 'DocumentReference', 'FieldPath', 'GeoPoint', 'Timestamp', 'VectorValue'];
/** The library for a verb marked 'read': the rest of it says why it is not to be had. */
export function readStore(store) {
  const no = (name) => function () { throw new Say(`This verb is marked 'read', so it may only read. It tried ${name}. The app has to be corrected.`); };
  return Object.freeze(Object.fromEntries(Object.keys(store).filter((k) => typeof store[k] === 'function').map((k) => [k, READS.includes(k) ? store[k] : no(k)])));
}

/** What verbs.mjs says, looked at once at the start: a server with a wrong verb does not start. */
export function readVerbs(make, z) {
  const all = Object.entries(typeof make === 'function' ? make({ z }) : {});
  if (!all.length || all.length > 40) throw new Error('verbs.mjs: `verbs` must give 1 to 40 verbs');
  return all.map(([name, v]) => {
    const wrong = !/^[a-z][a-z0-9_]{1,48}$/.test(name) ? 'its name must be small letters, digits and _' : !Object.hasOwn(DOES, v?.does) ? '`does` must be read, add, change or delete'
      : ![v.title, v.description].every((t) => typeof t === 'string' && t.trim() && t.length <= 600) ? 'it needs a title and a description' : typeof v.run !== 'function' ? 'it needs run()' : null;
    if (wrong) throw new Error(`verbs.mjs: ${name}: ${wrong}`);
    return { name, title: v.title, description: v.description, ...DOES[v.does], input: z.strictObject(v.input ?? {}), run: v.run };
  });
}
