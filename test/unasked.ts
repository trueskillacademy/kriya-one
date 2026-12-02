import fs from 'node:fs';
import path from 'node:path';

// "Something the agent gets that nobody asked for", for tests of background updates: a notification-only automation
// run, through the master's verbs. Its inbox item is "[automation News · done] <text>", and the stub master answers it
// (UPA_STUB_MASTER=1). The master's token must be in the server's state.json (seedMaster, before it starts).

export function seedMaster(home: string, token: string) {
  fs.mkdirSync(path.join(home, 'state'), { recursive: true });
  fs.writeFileSync(path.join(home, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token, configHash: null, turn: null } } }));
}

/** A function that makes one unasked turn with `text` on the server at `base` (the master's `token`). */
export function unaskedTurns(base: string, token: string) {
  const ids: Record<string, string> = {};
  const call = async (verb: string, body: unknown) => {
    const r = await fetch(`${base}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`${verb}: HTTP ${r.status} ${await r.text()}`);
    return (await r.json()) as any;
  };
  return async (text: string, notify?: 'phone') => {
    const name = notify ? 'Phone news' : 'News';
    ids[name] ??= (await call('automation_create', { name, trigger: { type: 'webhook' }, task: null, ...(notify ? { notify } : {}) })).id;
    await call('automation_run_now', { id: ids[name], payload: { summary: text } });
  };
}
