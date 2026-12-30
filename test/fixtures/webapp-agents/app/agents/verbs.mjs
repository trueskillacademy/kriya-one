// The sample app: lists that several people share. Made by hand with the template.
export const about = { instructions: 'Shared lists. Ask for the lists first, then work with one of them by its id.' };

export const verbs = ({ z }) => {
  const list = z.string().min(1).max(60).regex(/^[\w-]+$/).describe('The id of the list, from show_lists');
  const item = z.string().min(1).max(60).regex(/^[\w-]+$/).describe('The id of the entry, from show_items');
  const items = ({ db, store }, id) => store.collection(db, 'lists', id, 'items');
  return {
    show_lists: {
      does: 'read', title: 'Show my lists', description: 'The lists this person is a member of.',
      run: async ({ db, store, uid }) => {
        const r = await store.getDocs(store.query(store.collection(db, 'lists'), store.where('members', 'array-contains', uid), store.limit(50)));
        return { lists: r.docs.map((d) => ({ id: d.id, name: d.data().name })) };
      },
    },
    show_items: {
      does: 'read', title: 'Show a list', description: 'The entries of one list.', input: { list },
      run: async (me, a) => ({ items: (await me.store.getDocs(me.store.query(items(me, a.list), me.store.limit(100)))).docs.map((d) => ({ id: d.id, text: d.data().text, done: d.data().done === true })) }),
    },
    add_item: {
      does: 'add', title: 'Add an entry', description: 'Puts one entry on a list.', input: { list, text: z.string().trim().min(1).max(200) },
      run: async (me, a) => ({ id: (await me.store.addDoc(items(me, a.list), { text: a.text, done: false, by: me.uid })).id }),
    },
    tick_item: {
      does: 'change', title: 'Tick an entry', description: 'Marks one entry as done, or not done.', input: { list, item, done: z.boolean() },
      run: async (me, a) => void (await me.store.updateDoc(me.store.doc(items(me, a.list), a.item), { done: a.done })),
    },
    delete_item: {
      does: 'delete', title: 'Delete an entry', description: 'Takes one entry off a list for good.', input: { list, item },
      run: async (me, a) => void (await me.store.deleteDoc(me.store.doc(items(me, a.list), a.item))),
    },
  };
};
