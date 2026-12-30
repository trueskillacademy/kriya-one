// What an AI agent can do in this app, for the person who signed in and agreed. Write one verb for each thing people do
// in the app. Everything else (sign-in, consent, tokens, the protocol) is in server/ and is not yours to change.
//
//   does         'read', 'add', 'change' or 'delete'. All but 'read' need the person's yes to changes.
//                A verb marked 'read' can't write: me.store then has only what reads.
//   input        a zod shape. Give every text and list a limit. Nothing else gets in.
//   run(me, in)  me.db      Firestore, signed in AS the person: firestore.rules decides, as in the browser
//                me.store   the functions of firebase/firestore/lite: collection, query, where, getDocs, addDoc …
//                me.uid, me.email, me.name     who it is for
//                me.say('…')   stops, with this sentence for the agent
//   No import, process, fetch or eval in this file: Kriya refuses it.

export const about = { instructions: 'A small list that several people share.' };

export const verbs = ({ z }) => ({
  list_items: {
    does: 'read',
    title: 'Show the list',
    description: 'All entries of the shared list, newest first.',
    run: async ({ db, store }) => {
      const all = await store.getDocs(store.query(store.collection(db, 'items'), store.orderBy('at', 'desc'), store.limit(100)));
      return { items: all.docs.map((d) => ({ id: d.id, text: d.data().text, done: d.data().done })) };
    },
  },
  add_item: {
    does: 'add',
    title: 'Add an entry',
    description: 'Puts one entry on the shared list.',
    input: { text: z.string().trim().min(1).max(200) },
    run: async ({ db, store, uid }, { text }) => {
      const d = await store.addDoc(store.collection(db, 'items'), { text, done: false, by: uid, at: Date.now() });
      return { id: d.id };
    },
  },
});
