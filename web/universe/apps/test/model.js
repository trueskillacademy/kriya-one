// The test app's lines, without a page (test/universelib.test.ts runs it in node).
export function model({ numbers = false, changed = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let items = []; // { id, text, value, marked }
  let rev = 1;
  let n = 0;
  let running = null;
  const touched = new Map(); // a line → the rev at which the person changed it last
  const steps = new Map(); // a step → [{ id, before, after, at }]
  const total = () => Math.round(items.reduce((a, x) => a + (Number(x.value) || 0), 0) * 100) / 100;
  const find = (list, id) => list.find((x) => x.id === id);
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

  /** One command on a copy of the lines; throws when it is wrong. */
  function apply(list, c, picked) {
    const id = c.id === 'selection' ? picked : c.id;
    if (c.op === 'add') {
      if (typeof c.text !== 'string') throw new Error('add needs a text');
      const x = { id: `L${++n}`, text: c.text.slice(0, 500), value: Number(c.value) || 0, marked: false };
      list.push(x);
      return x.id;
    }
    if (c.op === 'mark' && c.id === 'all') return void list.forEach((x) => (x.marked = c.on !== false));
    if (!['set', 'mark', 'remove'].includes(c.op)) throw new Error(`There is no “${c.op}”. There are add, set, mark, remove, send.`);
    const x = find(list, id);
    if (!x) throw new Error(`${c.op}: there is no line ${id ?? 'selected'}`);
    if (c.op === 'remove') list.splice(list.indexOf(x), 1);
    else if (c.op === 'mark') x.marked = c.on !== false;
    else Object.assign(x, typeof c.text === 'string' ? { text: c.text.slice(0, 500) } : {}, c.value !== undefined ? { value: Number(c.value) || 0 } : {});
    return id;
  }
  function put(list) {
    const before = items;
    items = list;
    rev++;
    const ids = new Set([...before, ...items].map((x) => x.id));
    const diff = [...ids].map((id) => ({ id, before: find(before, id), after: find(items, id), at: before.findIndex((x) => x.id === id) })).filter((d) => !same(d.before, d.after));
    changed(diff.map((d) => d.id));
    return diff;
  }
  /** Each line goes to `to` if it is still as `from` says; else it stays, as the person changed it. */
  function turn(id, from, to) {
    const diff = steps.get(id);
    if (!diff) return { rev, done: false, left: 0 };
    const list = structuredClone(items);
    let left = 0;
    for (const d of diff) {
      if (!same(find(list, d.id), d[from])) {
        left++;
        continue;
      }
      const i = list.findIndex((x) => x.id === d.id);
      if (!d[to]) list.splice(i, 1);
      else if (i >= 0) list[i] = structuredClone(d[to]);
      else list.splice(d.at < 0 ? list.length : d.at, 0, structuredClone(d[to]));
    }
    put(list);
    return { rev, done: left < diff.length, left };
  }
  const text = (only) => items.filter((x) => !only || x.id === only).map((x) => `${x.id} ${numbers ? `${x.value} ` : ''}${x.marked ? '[marked] ' : ''}${x.text}`).join('\n') || '(empty)';
  return {
    guide: `Lines, each with an id (L1, L2…), a text${numbers ? ' and a number (value)' : ''}.
do commands:
{"op":"add","text":"North"${numbers ? ',"value":120' : ''}} · {"op":"set","id":"L1","text":"South"${numbers ? ',"value":90' : ''}} · {"op":"mark","id":"L1","on":true} (id "all" or "selection" too) · {"op":"remove","id":"L1"} · {"op":"send","to":"a@example.com"} (alone; the person is asked first; this test app then only adds the line "Sent to …")
look: what = "" for all lines, "selection" for the selected one. A do answers with the new ids and a check; no look is needed after it.`,
    items: () => items, rev: () => rev, total, text,
    summary: () => (items.length ? `${items.length} lines${numbers ? `, total ${total()}` : ''}. ${items.slice(0, 8).map((x) => `${x.id} ${x.text}${numbers ? ` ${x.value}` : ''}`).join('; ')}` : 'Empty.'),
    /** The person's own change. */
    person(c) {
      const list = structuredClone(items);
      const id = apply(list, c, null);
      put(list);
      touched.set(id, rev);
      return id;
    },
    async do({ rev: planned, commands, approved }, picked = null) {
      const send = commands.find((c) => c.op === 'send');
      if (send) {
        const ask = { action: 'mail.send', target: String(send.to ?? ''), title: `Send these lines to ${send.to}?`, recipients: [String(send.to ?? '')] };
        if (commands.length > 1) throw new Error('send goes alone');
        if (!send.to) throw new Error('send needs to');
        if (approved?.action !== ask.action || approved?.target !== ask.target) return { ask };
        commands = [{ op: 'add', text: `Sent to ${send.to}` }];
      }
      const mine = (running = { cut: false });
      const list = structuredClone(items);
      const at = rev;
      const ids = [];
      for (const c of commands) {
        if (c.op === 'wait') {
          for (let left = Math.min(15_000, Number(c.ms) || 0); left > 0 && !mine.cut; left -= 50) await sleep(50); // only for trying out Stop
        }
        else {
          const hit = planned != null && touched.get(c.id) > planned ? find(items, c.id) : null;
          if (hit) return { conflict: [`${c.id}: the person made it “${hit.text}”${numbers ? ` ${hit.value}` : ''}`], rev };
          const id = apply(list, c, picked);
          if (c.op === 'add') ids.push(id);
        }
        if (mine.cut) return { stopped: true };
      }
      running = null;
      if (rev !== at) return { conflict: ['the person changed a line meanwhile'], rev };
      const diff = put(list);
      const stepId = diff.length ? `s${rev}` : null;
      if (stepId) steps.set(stepId, structuredClone(diff));
      return { rev, stepId, ...(ids.length ? { ids } : {}), check: `${items.length} lines${numbers ? `, total ${total()}` : ''}` };
    },
    stop() {
      const was = !!running;
      if (running) running.cut = true;
      running = null;
      return { rolledBack: was };
    },
    undo(id) {
      const r = turn(id, 'after', 'before');
      return { rev: r.rev, undone: r.done, left: r.left };
    },
    redo: (id) => turn(id, 'before', 'after'),
  };
}
