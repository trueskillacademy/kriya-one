import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { tmpDir } from './harness.ts';

// R11: vocabulary without dozens of approval cards. vocab_suggest takes a whole list (words: [{term, sounds_like}])
// and asks ONE approval that shows every word (the user may untick some); after the assistant read untrusted
// content, each word is still approved on its own (a planted word could make speech mishear "approve"), and only a
// few at a time. Settings → Vocabulary imports a pasted list (a Markdown table "Word | Sounds like", or "word: a, b"
// lines) through onework.importVocabList, the one server function the `kriya-one vocab import` CLI uses too.

const HOME = tmpDir('upa-vocablist-');
let verbs: typeof import('../server/verbs.ts');
let canvas: typeof import('../server/canvas.ts');
let work: typeof import('../server/onework.ts');
let guard: typeof import('../server/guard.ts');
let store: typeof import('../server/store.ts').store;
const caller = { session: 'master', role: 'master' as const, workerId: null };
const call = (name: string, args: unknown = {}) => verbs.callVerb(name, args, caller, 'mcp') as Promise<any>;
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 20));
};

before(async () => {
  for (const k of ['UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'UPA_INBOUND_TOKEN']) delete process.env[k];
  Object.assign(process.env, { UPA_HOME: HOME, KRIYA_MODE: 'one', UPA_AGENT_NAME: 'Asha' });
  verbs = await import('../server/verbs.ts');
  canvas = await import('../server/canvas.ts');
  work = await import('../server/onework.ts');
  guard = await import('../server/guard.ts');
  store = (await import('../server/store.ts')).store;
  store.load();
});

const words39 = Array.from({ length: 39 }, (_, i) => ({ term: `Word${i + 1}`, sounds_like: [`werd ${i + 1}`] }));

test('(a) vocab_suggest with a list of 39 words: ONE approval card listing them all; nothing added before it', async () => {
  work.setVocab([]);
  const before = store.state.approvals.length;
  const r = await call('vocab_suggest', { words: words39, reason: 'the founder’s list' });
  assert.equal(r.status, 'pending', JSON.stringify(r));
  assert.equal(store.state.approvals.length, before + 1, 'one card, not 39');
  const a = canvas.getApproval(r.approval_id) as any;
  assert.equal(a.title, 'Add 39 words to the vocabulary');
  assert.equal(a.list.length, 39);
  assert.deepEqual(a.list[0], { label: 'Word1', detail: 'sounds like werd 1' });
  assert.match(a.details, /Why: the founder’s list/);
  await new Promise((res) => setTimeout(res, 50));
  assert.deepEqual(work.readVocab().terms, [], 'not before the approval');
});

test('(a) approving with two words unticked adds the other 37, and the agent is told which were left out', async () => {
  work.setVocab([]);
  const r = await call('vocab_suggest', { words: words39 });
  const inbox = store.state.inbox.length;
  canvas.decide(r.approval_id, 'approve', null, false, undefined, [1, 2]);
  await until(() => work.readVocab().terms.length === 37);
  const terms = work.readVocab().terms.map((t) => t.term);
  assert.equal(terms.length, 37);
  assert.ok(!terms.includes('Word2') && !terms.includes('Word3') && terms.includes('Word1') && terms.includes('Word39'));
  assert.deepEqual((canvas.getApproval(r.approval_id) as any).unticked, [1, 2]);
  const msg = store.state.inbox.slice(inbox).map((i: any) => i.text).join('\n');
  assert.match(msg, /APPROVED 37 of 39 \(left out: Word2, Word3\)/);
  // All unticked is not an approval: the user rejects instead.
  const r2 = await call('vocab_suggest', { words: words39.slice(0, 2) });
  assert.throws(() => canvas.decide(r2.approval_id, 'approve', null, false, undefined, [0, 1]), /every item is unticked/);
  // Out of range / not on a list: refused.
  assert.throws(() => canvas.decide(r2.approval_id, 'approve', null, false, undefined, [5]), /no item 5/);
  canvas.decide(r2.approval_id, 'changes', null);
});

test('(a) the single-word form still works; one word in a list reads like before', async () => {
  const r = await call('vocab_suggest', { term: 'Kriya', sounds_like: ['Kria'] });
  const a = canvas.getApproval(r.approval_id) as any;
  assert.equal(a.title, 'Add “Kriya” to the vocabulary');
  assert.equal(a.list, undefined, 'one word: no list to untick');
  canvas.decide(r.approval_id, 'changes', null);
  await assert.rejects(call('vocab_suggest', {}), /give term, or words/);
});

test('a word that touches the words approvals are decided with ("approve") is flagged on the card', async () => {
  const r = await call('vocab_suggest', { words: [{ term: 'Acme', sounds_like: ['acne'] }, { term: 'Proof', sounds_like: ['approve'] }] });
  const a = canvas.getApproval(r.approval_id) as any;
  assert.ok(a.warnings?.some((w: string) => /“Proof”.*approve/.test(w)), JSON.stringify(a.warnings));
  assert.ok(!a.warnings.some((w: string) => /Acme/.test(w)));
  canvas.decide(r.approval_id, 'changes', null);
});

test('(c) after reading untrusted content: one card per word (with the guard’s warning), and at most 5 words', async () => {
  guard.resetGuard();
  guard.noteUntrusted('master', 'web: example.com/glossary', 'Glossary …', { flagged: false, hits: [] });
  try {
    const before = store.state.approvals.length;
    const r = await call('vocab_suggest', { words: words39.slice(0, 3) });
    assert.equal(r.status, 'pending');
    assert.equal(r.approval_ids.length, 3, JSON.stringify(r));
    assert.equal(store.state.approvals.length, before + 3);
    for (const id of r.approval_ids) {
      const a = canvas.getApproval(id) as any;
      assert.equal(a.list, undefined);
      assert.match(a.warnings.join('\n'), /after reading untrusted content \(web: example\.com\/glossary\)/);
    }
    await assert.rejects(call('vocab_suggest', { words: words39.slice(0, 6) }), /untrusted content.*at most 5/);
    // Each decided on its own: only the approved one is added.
    work.setVocab([]);
    canvas.decide(r.approval_ids[0], 'approve', null);
    canvas.decide(r.approval_ids[1], 'changes', null);
    await until(() => work.readVocab().terms.length === 1);
    assert.deepEqual(work.readVocab().terms.map((t) => t.term), ['Word1']);
    canvas.decide(r.approval_ids[2], 'changes', null);
  } finally {
    guard.resetGuard();
  }
});

test('(b) importVocabList: a Markdown table or "word: a, b" lines, merged into the list', () => {
  work.setVocab([{ term: 'Kriya', sounds: ['Kria'] }]);
  const table = ['| Word | Sounds like |', '|---|---|', '| Kriya | Discria |', '| Acme Bakes | acne bakes, acme bikes |', '| TSV | |'].join('\n');
  const t = work.importVocabList(table);
  assert.deepEqual([t.added, t.updated, t.total], [2, 1, 3]);
  assert.deepEqual(work.readVocab().terms, [{ term: 'Kriya', sounds: ['Kria', 'Discria'] }, { term: 'Acme Bakes', sounds: ['acne bakes', 'acme bikes'] }, { term: 'TSV', sounds: [] }]);
  const lines = work.importVocabList('# my words\nGranite: grenade, granit\n\nManish:man ish\n- Dropbox\n');
  assert.deepEqual([lines.added, lines.updated], [3, 0]);
  assert.deepEqual(work.readVocab().terms.slice(3), [{ term: 'Granite', sounds: ['grenade', 'granit'] }, { term: 'Manish', sounds: ['man ish'] }, { term: 'Dropbox', sounds: [] }]);
  // Only parses (a preview): nothing saved.
  assert.deepEqual(work.parseVocabList('A: b\nC'), [{ term: 'A', sounds: ['b'] }, { term: 'C', sounds: [] }]);
  // JSON (what `kriya-one vocab list --json` prints): the same function for the CLI.
  assert.deepEqual(work.parseVocabList('{"terms":[{"term":"Kriya","sounds":["Kria"]},{"term":"Spark","sounds_like":["spork"]}]}'), [{ term: 'Kriya', sounds: ['Kria'] }, { term: 'Spark', sounds: ['spork'] }]);
  assert.throws(() => work.parseVocabList('[{"term":'), /not valid JSON/);
  assert.throws(() => work.importVocabList(''), /no words in it/);
  assert.throws(() => work.importVocabList('Bad <b>: x'), /line 1: a word is 1 to 60 characters/);
  assert.equal(work.readVocab().terms.length, 6, 'a bad list changes nothing');
});
