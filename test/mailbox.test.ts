import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { tmpDir } from './harness.ts';
// @ts-ignore plain JS test helpers of the Gmail tool
import { mime, startFakeGmail } from '../tools/gmail/test/fake-gmail.mjs';
// @ts-ignore
import { OWNER, seed } from '../tools/gmail/test/fixtures.mjs';

// The mailbox behind the Gmail tool (server/mailbox.ts) against a fake Gmail (IMAP with Gmail's extensions + SMTP):
// folders by role, paged rows, X-GM-RAW search, a raw message, a thread, every action (trash = the Bin, never an
// expunge), a draft APPEND, and sending: refused without an approval, with a pending or a mismatched one, or twice;
// sent with the right one (through SMTP, into Sent, the draft to the Bin). The app password comes from the agent's
// secrets or from the vault (a fake launchpad, the user's consent once), and is in no result, log or file.

const HOME = tmpDir('upa-mailbox-');
const PASSWORD = `abcd efgh ijkl ${Math.random().toString(36).slice(2, 6)}`; // an app password, as Google shows it
const PASSWORD_SQUASHED = PASSWORD.replace(/\s+/g, '');
let g: any;
let verbs: typeof import('../server/verbs.ts');
let canvas: typeof import('../server/canvas.ts');
let mailbox: typeof import('../server/mailbox.ts');
let store: typeof import('../server/store.ts').store;
let m: any;
const logs: string[] = [];
const results: string[] = [];
const master = { session: 'master', role: 'master' as const, workerId: null };

async function call(verb: string, args: unknown) {
  const r = await verbs.callVerb(verb, args, master, 'rest');
  results.push(JSON.stringify(r));
  return r as any;
}
async function refused(verb: string, args: unknown, re: RegExp) {
  await assert.rejects(() => verbs.callVerb(verb, args, master, 'rest'), (e: Error) => (results.push(e.message), assert.match(e.message, re), true));
}
const approve = (title: string, details: string) => {
  const { approval_id } = canvas.requestApproval({ title, details });
  canvas.decide(approval_id, 'approve', null);
  return approval_id;
};

before(async () => {
  g = await startFakeGmail({ user: OWNER, password: PASSWORD_SQUASHED });
  m = seed(g);
  Object.assign(process.env, {
    UPA_HOME: HOME,
    UPA_IMAP_HOST: '127.0.0.1', UPA_IMAP_PORT: String(g.imapPort), UPA_IMAP_TLS: '0',
    UPA_SMTP_HOST: '127.0.0.1', UPA_SMTP_PORT: String(g.smtpPort), UPA_SMTP_TLS: '0',
    UPA_IMAP_USER: OWNER, UPA_IMAP_PASSWORD: PASSWORD_SQUASHED, // (spaces are dropped only for gmail.com and vault entries)
    UPA_VAULT_APPROVAL_WAIT_MS: '3000',
  });
  verbs = await import('../server/verbs.ts');
  canvas = await import('../server/canvas.ts');
  mailbox = await import('../server/mailbox.ts');
  store = (await import('../server/store.ts')).store;
  store.load();
  for (const k of ['log', 'error', 'warn', 'info'] as const) {
    const orig = console[k];
    console[k] = (...a: unknown[]) => (logs.push(a.map(String).join(' ')), orig(...a));
  }
});

after(() => {
  mailbox?._resetMailbox();
  g?.close();
});

describe('reading', () => {
  test('folders by role, with the user labels', async () => {
    const r = await call('mailbox_folders', {});
    assert.equal(r.account, OWNER);
    assert.equal(r.gmail, true);
    const roles = Object.fromEntries(r.folders.filter((f: any) => f.role).map((f: any) => [f.role, f.path]));
    assert.deepEqual(roles, { inbox: 'INBOX', all: '[Gmail]/All Mail', drafts: '[Gmail]/Drafts', sent: '[Gmail]/Sent Mail', starred: '[Gmail]/Starred', important: '[Gmail]/Important', trash: '[Gmail]/Bin', spam: '[Gmail]/Spam' });
    assert.ok(r.folders.some((f: any) => f.path === 'Work' && !f.role));
  });

  test('the inbox in pages of 10, newest first, headers only', async () => {
    const p1 = await call('mailbox_rows', { folder: 'inbox' });
    assert.equal(p1.total, 19);
    assert.equal(p1.pages, 2);
    assert.equal(p1.rows.length, 10);
    assert.match(p1.rows[0].headers, /Subject: Your invoice is ready/);
    assert.equal(p1.rows[0].id, m.injection.msgid);
    assert.ok(!('body' in p1.rows[0]));
    const p2 = await call('mailbox_rows', { folder: 'INBOX', page: 2 });
    assert.equal(p2.rows.length, 9);
    assert.match(p2.rows.at(-1).headers, /Weekly deals #1\r?\n/);
    const starred = await call('mailbox_rows', { folder: 'starred' });
    assert.deepEqual(starred.rows.map((r: any) => r.id), [m.lunch.msgid]);
    const work = await call('mailbox_rows', { folder: 'Work' });
    assert.deepEqual(work.rows.map((r: any) => r.id), [m.work.msgid]);
    assert.ok(work.rows[0].labels.includes('Work'));
    await refused('mailbox_rows', { folder: 'Nope' }, /no folder or label "Nope"/);
  });

  test('Gmail search (X-GM-RAW)', async () => {
    const r = await call('mailbox_rows', { folder: 'all', query: 'from:carol subject:kickoff' });
    assert.deepEqual(r.rows.map((x: any) => x.id).sort(), [m.kickoff.msgid, m.kickoff3.msgid].sort());
    const unread = await call('mailbox_rows', { folder: 'all', query: 'is:unread has:attachment' });
    assert.deepEqual(unread.rows.map((x: any) => x.id), [m.report.msgid]);
    assert.ok(g.commands.some((c: string) => /UID SEARCH X-GM-RAW "from:carol subject:kickoff"/.test(c)));
    const utf = await call('mailbox_rows', { folder: 'all', query: 'Ångström' });
    assert.equal(utf.total, 0);
    assert.ok(g.commands.some((c: string) => /CHARSET UTF-8 X-GM-RAW \{literal\}/.test(c)));
  });

  test('a message, raw, without marking it read', async () => {
    const r = await call('mailbox_message', { id: m.report.msgid });
    assert.equal(r.id, m.report.msgid);
    assert.match(Buffer.from(r.body, 'base64').toString(), /q3-report\.pdf/);
    assert.ok(!r.flags.includes('\\Seen'));
    assert.ok(!g.byMsgid(m.report.msgid).flags.has('\\Seen'));
    await refused('mailbox_message', { id: '123' }, /no message 123/);
    await refused('mailbox_message', { id: 'x; DROP' }, /not a message id/);
  });

  test('a thread, in order, the start of each message', async () => {
    const r = await call('mailbox_thread', { id: m.kickoff3.msgid });
    assert.equal(r.total, 3);
    assert.deepEqual(r.messages.map((x: any) => x.id), [m.kickoff.msgid, m.kickoffReply.msgid, m.kickoff3.msgid]);
    assert.match(Buffer.from(r.messages[2].body, 'base64').toString(), /10am in room 4/);
  });
});

describe('acting', () => {
  test('read, unread, star, unstar, label, unlabel, archive, inbox, trash (to the Bin, never expunged)', async () => {
    const id = m.work.msgid;
    const rec = g.byMsgid(id);
    await call('mailbox_act', { ids: [id], action: 'read' });
    assert.ok(rec.flags.has('\\Seen'));
    await call('mailbox_act', { ids: [id], action: 'unread' });
    assert.ok(!rec.flags.has('\\Seen'));
    await call('mailbox_act', { ids: [id], action: 'star' });
    assert.ok(rec.flags.has('\\Flagged'));
    await call('mailbox_act', { ids: [id], action: 'unstar' });
    assert.ok(!rec.flags.has('\\Flagged'));
    await call('mailbox_act', { ids: [id], action: 'label', label: 'Follow up' });
    assert.ok(rec.labels.has('Follow up'));
    assert.ok((await call('mailbox_folders', {})).folders.some((f: any) => f.path === 'Follow up'));
    await call('mailbox_act', { ids: [id], action: 'unlabel', label: 'Follow up' });
    assert.ok(!rec.labels.has('Follow up'));
    await refused('mailbox_act', { ids: [id], action: 'label' }, /needs a label name/);
    await call('mailbox_act', { ids: [id], action: 'archive' });
    assert.ok(!rec.labels.has('\\Inbox'));
    assert.ok(!(await call('mailbox_rows', { folder: 'inbox', size: 50 })).rows.some((r: any) => r.id === id));
    await call('mailbox_act', { ids: [id], action: 'inbox' });
    assert.ok(rec.labels.has('\\Inbox'));
    const r = await call('mailbox_act', { ids: [id, '999'], action: 'trash' });
    assert.deepEqual(r, { action: 'trash', done: [id], missing: ['999'] });
    assert.equal(rec.trash, true);
    assert.deepEqual((await call('mailbox_rows', { folder: 'bin' })).rows.map((x: any) => x.id), [id]);
    // Still found (in the Bin) by id.
    assert.equal((await call('mailbox_message', { id })).folder, '[Gmail]/Bin');
    assert.deepEqual(g.expunges, []);
    assert.ok(!g.commands.some((c: string) => /EXPUNGE|\\Deleted/i.test(c)));
  });
});

describe('drafts and sending', () => {
  let draft: string;
  const raw = (to: string, subject: string, extra = '') => Buffer.from(`To: ${to}\r\n${extra}Subject: ${subject}\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nSee you at 10.\r\n`).toString('base64');

  test('a draft is APPENDed to Drafts, From the account; a replacement moves the old one to the Bin', async () => {
    const first = await call('mailbox_append_draft', { raw: raw('carol@partner.example.test', 'Re: Project kickoff') });
    assert.match(first.id, /^\d+$/);
    const rec = g.byMsgid(first.id);
    assert.ok(rec.labels.has('\\Draft'));
    assert.match(rec.raw.toString(), new RegExp(`^From: ${OWNER}`));
    const second = await call('mailbox_append_draft', { raw: raw('Carol Chen <carol@partner.example.test>', 'Re: Project kickoff', `Cc: dana@corp.example.test\r\nBcc: boss@corp.example.test\r\n`), replace_id: first.id });
    assert.notEqual(second.id, first.id);
    assert.equal(g.byMsgid(first.id).trash, true);
    draft = second.id;
    assert.deepEqual((await call('mailbox_rows', { folder: 'drafts' })).rows.map((r: any) => r.id), [draft]);
    await refused('mailbox_append_draft', { raw: Buffer.from('From: someone@else.example.test\r\nTo: a@b.example.test\r\n\r\nx').toString('base64') }, /drafts are sent from/);
  });

  test('send is refused without an approval, with a pending, a declined or a mismatched one', async () => {
    const before = g.sent.length;
    await refused('mailbox_send', { draft_id: draft, approval_id: 'a_nope' }, /no approval a_nope/);
    const pending = canvas.requestApproval({ title: 'Send email', details: `Draft ${draft}` }).approval_id;
    await refused('mailbox_send', { draft_id: draft, approval_id: pending }, /"pending", not approved/);
    canvas.decide(pending, 'changes', 'not yet');
    await refused('mailbox_send', { draft_id: draft, approval_id: pending }, /"changes", not approved/);
    const everyone = 'To: carol@partner.example.test\nCc: dana@corp.example.test\nBcc: boss@corp.example.test';
    await refused('mailbox_send', { draft_id: draft, approval_id: approve('Send email: Re: Project kickoff', `Draft 123\n${everyone}`) }, /does not name draft/);
    await refused('mailbox_send', { draft_id: draft, approval_id: approve('Send email: Re: Project kickoff', `Draft ${draft}\nTo: carol@partner.example.test\nCc: dana@corp.example.test`) }, /recipient boss@corp\.example\.test/);
    await refused('mailbox_send', { draft_id: draft, approval_id: approve('Send email: Lunch', `Draft ${draft}\n${everyone}`) }, /subject "Re: Project kickoff"/);
    assert.equal(g.sent.length, before);
  });

  test('sent with the right approval: SMTP, Sent, the draft to the Bin, the approval used once', async () => {
    const id = approve('Send email: Re: Project kickoff', `Draft ${draft}\nTo: Carol Chen <carol@partner.example.test>\nCc: dana@corp.example.test\nBcc: boss@corp.example.test\nSubject: Re: Project kickoff`);
    const r = await call('mailbox_send', { draft_id: draft, approval_id: id });
    assert.deepEqual(r, { sent: true, to: ['carol@partner.example.test', 'dana@corp.example.test', 'boss@corp.example.test'], subject: 'Re: Project kickoff', approval_id: id });
    const s = g.sent.at(-1);
    assert.equal(s.from, OWNER);
    assert.deepEqual(s.to, r.to);
    assert.doesNotMatch(s.raw.toString(), /^Bcc:/im);
    assert.ok((await call('mailbox_rows', { folder: 'sent' })).rows.some((x: any) => /Subject: Re: Project kickoff/.test(x.headers) && /dana@corp/.test(x.headers)));
    assert.equal(g.byMsgid(draft).trash, true);
    await refused('mailbox_send', { draft_id: draft, approval_id: id }, /already used/);
  });
});

describe('the credential', () => {
  test('a wrong app password is reported without the password', async () => {
    mailbox._resetMailbox();
    process.env.UPA_IMAP_PASSWORD = 'wrong pass word';
    try {
      await refused('mailbox_folders', {}, /Gmail refused the login for owner@example\.test: check the app password/);
    } finally {
      process.env.UPA_IMAP_PASSWORD = PASSWORD_SQUASHED;
      mailbox._resetMailbox();
    }
  });

  test('is in no result, log, command record or file of the agent', async () => {
    const files: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else files.push(fs.readFileSync(p, 'latin1'));
      }
    };
    walk(HOME);
    const hay = [...results, ...logs, ...g.commands, ...files].join('\n');
    assert.ok(results.length > 20 && files.length > 0);
    for (const v of [PASSWORD, PASSWORD_SQUASHED, Buffer.from(`\u0000${OWNER}\u0000${PASSWORD_SQUASHED}`).toString('base64')]) assert.ok(!hay.includes(v), 'the app password leaked');
    assert.ok(!process.argv.join(' ').includes(PASSWORD_SQUASHED));
  });
});

test('mime() fixture sanity', () => {
  assert.match(mime({ from: 'a@example.test', subject: 's', text: 'x' }).toString(), /Subject: s/);
});
