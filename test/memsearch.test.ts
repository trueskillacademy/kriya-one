import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { fakeEmbed } from '../tools/file-search/test/fake-embed.mjs';
import { tmpDir } from './harness.ts';

// Searchable long-term memory (0.4.12, MEM1; server/memsearch.ts): the chat archived as files before a compaction
// replaces it (state/chat-archive/YYYY-MM-DD-<n>.md, 0600), memory_search over memory/ + that archive + the chat as it
// is now, hybrid (keyword + the user's embedding service) and keyword-only without one, dated facts (valid_from /
// valid_until / superseded_by) with the current ones first, since / kind filters and the 250-character query cap.

const ROOT = tmpDir('kriya-memsearch-');
const HOME = path.join(ROOT, 'agent');
const SERVICES = path.join(ROOT, 'services.json');
process.env.UPA_HOME = HOME;
process.env.UPA_SERVICES_FILE = SERVICES;
delete process.env.UPA_FILE_ROOTS;

const fake = await fakeEmbed();
const writeServices = (services: Record<string, unknown>) => {
  fs.writeFileSync(`${SERVICES}.tmp`, JSON.stringify({ services }));
  fs.renameSync(`${SERVICES}.tmp`, SERVICES);
};
writeServices({});

const { paths } = await import('../server/config.ts');
const { store } = await import('../server/store.ts');
const { resetServices } = await import('../server/services.ts');
const mem = await import('../server/memsearch.ts');
store.load();
after(async () => (mem._reset(), await fake.close()));

fs.mkdirSync(paths.memory, { recursive: true });
const fact = (name: string, body: string, fm: Record<string, string> = {}) =>
  fs.writeFileSync(path.join(paths.memory, `${name}.md`), `---\nname: ${name}\ndescription: ${body.slice(0, 40)}\ntype: user\n${Object.entries(fm).map(([k, v]) => `${k}: ${v}\n`).join('')}---\n\n${body}\n`);
fact('user-car', 'The user drives a red Skoda Octavia, registration KA-01-4417.');
fact('user-city-old', 'The user lives in Pune.', { valid_from: '2024-03-01', valid_until: '2026-10-31', superseded_by: 'user-city.md' });
fact('user-city', 'The user lives in Bengaluru (moved from Pune in November 2026).', { valid_from: '2026-11-01' });
fact('coffee', 'The user prefers filter coffee, no sugar.');
fs.writeFileSync(path.join(paths.memory, 'MEMORY.md'), '# Memory index\n\n- [car](user-car.md)\n- [city](user-city.md)\n');

const msg = (role: 'user' | 'assistant' | 'event' | 'activity', text: string, ts: string, meta?: Record<string, unknown>) => ({ id: `m-${crypto.randomUUID().slice(0, 8)}`, ts, role, text, ...(meta ? { meta } : {}) });

test('archiveChat: the whole chat as Markdown, 0600 in a 0700 folder, numbered per day, nothing twice', () => {
  const chat = [
    msg('user', 'Book the dentist for Thursday, the clinic code is DENT-5521.', '2026-11-20T09:00:00.000Z'),
    msg('activity', '', '2026-11-20T09:00:05.000Z', { steps: [{ tool: 'Bash', text: 'ls' }] }),
    msg('assistant', 'Booked: Thursday 10:00 at Smile Dental.', '2026-11-20T09:01:00.000Z'),
    msg('event', 'Worker w1 finished: the invoice is filed.', '2026-11-21T10:00:00.000Z'),
    msg('user', 'Remind me to renew the passport in January.', '2026-11-21T10:05:00.000Z'),
  ];
  const f = mem.archiveChat(chat, 'compaction', new Date('2026-11-21T11:00:00Z'));
  assert.ok(f);
  assert.equal(path.basename(f!), '2026-11-21-1.md');
  assert.equal(path.dirname(f!), path.join(paths.state, 'chat-archive'));
  assert.equal(fs.statSync(f!).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(f!)).mode & 0o777, 0o700);
  const text = fs.readFileSync(f!, 'utf8');
  for (const m of chat.filter((m) => m.role !== 'activity')) assert.ok(text.includes(m.text), `has: ${m.text}`);
  assert.match(text, /^---\narchived: 2026-11-21T11:00:00.000Z\nreason: compaction\nfrom: 2026-11-20T09:00:00.000Z\nto: 2026-11-21T10:05:00.000Z\nmessages: 4\n---/);
  assert.match(text, /### you · 2026-11-20T09:00:00.000Z\n\nBook the dentist/);
  // The next compaction the same day: only what came after (the kept messages are not archived twice).
  const next = [chat[4], msg('assistant', 'Noted the passport.', '2026-11-21T12:00:00.000Z')];
  const f2 = mem.archiveChat(next, 'compaction', new Date('2026-11-21T13:00:00Z'));
  assert.equal(path.basename(f2!), '2026-11-21-2.md');
  const t2 = fs.readFileSync(f2!, 'utf8');
  assert.ok(t2.includes('Noted the passport.'));
  assert.ok(!t2.includes('renew the passport'), 'already archived');
  assert.equal(mem.archiveChat([chat[4]], 'compaction'), null, 'nothing new: no file');
});

test('memory_search keyword-only (no embedding service): finds facts and archived chat, with file, date and snippet', async () => {
  // The chat as it is now (not archived yet) is searchable too.
  store.postChat('user', 'My locker number at the gym is 8812.');
  const r = await mem.search({ query: 'DENT-5521' });
  assert.equal(r.index.vectors, 'off');
  const top = r.results[0];
  assert.equal(top.file, 'chat-archive/2026-11-21-1.md');
  assert.equal(top.kind, 'chat');
  assert.equal(top.date, '2026-11-20');
  assert.match(top.snippet, /DENT-5521/);
  assert.equal(top.match, 'keyword');
  assert.match(r.note, /the user's own/i);
  const car = await mem.search({ query: 'Skoda registration' });
  assert.equal(car.results[0].file, 'memory/user-car.md');
  assert.equal(car.results[0].kind, 'fact');
  assert.match(String(car.results[0].date), /^\d{4}-\d{2}-\d{2}$/);
  const live = await mem.search({ query: 'gym locker' });
  assert.equal(live.results[0].file, 'chat (current conversation)');
  assert.ok(!(await mem.search({ query: 'Memory index' })).results.some((h: any) => h.file === 'memory/MEMORY.md'), 'the index file is not a fact');
});

test('hybrid with the embedding service: a paraphrase is found by meaning, an exact code by keyword', async () => {
  writeServices({ emb: { kind: 'embedding', url: fake.url, model: 'embeddinggemma-2', default: true } });
  resetServices();
  await mem.pass();
  const st = mem.status();
  assert.equal(st.vectors, 'on');
  assert.equal(st.index.pendingVectors, 0);
  const r = await mem.search({ query: 'coffee sugar preference' });
  assert.equal(r.results[0].file, 'memory/coffee.md');
  assert.ok(['meaning', 'both'].includes(r.results[0].match));
  const code = await mem.search({ query: 'DENT-5521' });
  assert.equal(code.results[0].file, 'chat-archive/2026-11-21-1.md');
  assert.equal(code.results[0].match, 'both');
});

test('dated facts: the current one first, the superseded one marked as such', async () => {
  const r = await mem.search({ query: 'where does the user live Pune' });
  const files = r.results.map((h: any) => h.file);
  assert.ok(files.indexOf('memory/user-city.md') < files.indexOf('memory/user-city-old.md'), files.join(', '));
  const old: any = r.results.find((h: any) => h.file === 'memory/user-city-old.md');
  assert.equal(old.status, 'superseded');
  assert.equal(old.superseded_by, 'user-city.md');
  assert.equal(old.valid_until, '2026-10-31');
  assert.equal(old.date, '2024-03-01');
  const cur: any = r.results.find((h: any) => h.file === 'memory/user-city.md');
  assert.equal(cur.status, 'current');
  assert.equal(cur.valid_from, '2026-11-01');
  // A fact past its valid_until with no successor named is superseded too.
  fact('job', 'The user works at Acme Corp.', { valid_until: '2025-01-01' });
  const job = await mem.search({ query: 'Acme Corp employer' });
  assert.equal((job.results.find((h: any) => h.file === 'memory/job.md') as any).status, 'superseded');
});

test('since and kind filter; a bad since is a clear error', async () => {
  const chats = await mem.search({ query: 'passport dentist', kind: 'chat' });
  assert.ok(chats.results.length && chats.results.every((h: any) => h.kind === 'chat'));
  const facts = await mem.search({ query: 'passport dentist Skoda', kind: 'fact' });
  assert.ok(facts.results.every((h: any) => h.kind === 'fact'));
  const late = await mem.search({ query: 'dentist passport', since: '2026-11-21', kind: 'chat' });
  assert.ok(late.results.length);
  assert.ok(late.results.every((h: any) => h.date >= '2026-11-21'), JSON.stringify(late.results.map((h: any) => h.date)));
  assert.ok(!late.results.some((h: any) => /DENT-5521/.test(h.snippet)), 'the 20 Nov message is before since');
  await assert.rejects(mem.search({ query: 'x', since: 'last tuesday' }), /since is a date/);
  await assert.rejects(mem.search({ query: 'x', kind: 'email' }), /kind is fact or chat/);
});

test('the query is cut to 250 characters and the result says so', async () => {
  const r = await mem.search({ query: `Skoda ${'please find everything about my car and the registration '.repeat(20)}` });
  assert.equal(r.query_truncated, true);
  assert.ok(r.query.length <= 250);
  assert.equal(r.results[0].file, 'memory/user-car.md');
  const short = await mem.search({ query: 'Skoda' });
  assert.equal(short.query_truncated, undefined);
});

test('the index is per instance, private, and outside the folders the sessions write', () => {
  const st = mem.status();
  assert.equal(st.db, path.join(HOME, '.one', 'memory-search', 'index.sqlite'));
  assert.equal(fs.statSync(st.db).mode & 0o777, 0o600);
  assert.deepEqual(st.sources, { memory: paths.memory, archive: path.join(paths.state, 'chat-archive'), chat: 'the current conversation' });
});

test('the archive takes the whole chat file, not just the messages the store keeps in memory (its last 3,000)', () => {
  const lines = Array.from({ length: 3500 }, (_, i) => JSON.stringify(msg(i % 2 ? 'assistant' : 'user', i === 0 ? 'The very first message: PLUTO-0001.' : `message ${i}`, new Date(Date.parse('2026-11-22T00:00:00Z') + i * 1000).toISOString())));
  // An update of the first message (a later line, same id), as the store appends one.
  const first = JSON.parse(lines[0]);
  lines.push(JSON.stringify({ ...first, meta: { edited: true } }));
  fs.writeFileSync(paths.chatFile, lines.join('\n') + '\n');
  store.load();
  assert.equal(store.chatMessages(Number.MAX_SAFE_INTEGER).length, 3000, 'the store has the tail');
  const all = mem.fullChat();
  assert.equal(all.length, 3500);
  assert.equal(all[0].text, 'The very first message: PLUTO-0001.');
  assert.deepEqual(all[0].meta, { edited: true });
  const f = mem.archiveChat(all, 'compaction', new Date('2026-11-23T00:00:00Z'));
  const text = fs.readFileSync(f!, 'utf8');
  assert.match(text, /messages: 3500/);
  assert.ok(text.includes('PLUTO-0001'));
});
