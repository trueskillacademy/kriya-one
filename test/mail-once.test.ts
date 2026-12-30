import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { tmpDir } from './harness.ts';
// @ts-ignore plain JS test helpers of the mail tool
import { startFakeGmail } from '../tools/mail/test/fake-gmail.mjs';
// @ts-ignore
import { CLIENT_ID, startFakeMicrosoft } from '../tools/mail/test/fake-microsoft.mjs';

// MAIL1: an approved mail goes out once (server/mailbox.ts, server/msgraph.ts, server/smtp.ts), whatever breaks: the
// ledger says "sending" before the message is handed over; only a clear refusal frees the approval again.

const HOME = tmpDir('upa-mailonce-');
const ONE = path.join(HOME, '.one');
const LEDGER = path.join(HOME, 'state', 'mail-sent.json');
const OWNER = 'owner@example.test';
const OUTLOOK = 'owner@outlook.example.test';
const TO = 'carol@partner.example.test';
const MAYBE = /may have been sent.*look in Sent.*new approval/is;
const master = { session: 'master', role: 'master' as const, workerId: null };
let g: any; // Gmail
let p: any; // another mail server
let ms: any;
let n = 0;
let verbs: typeof import('../server/verbs.ts');
let canvas: typeof import('../server/canvas.ts');
let mailbox: typeof import('../server/mailbox.ts');
let guard: typeof import('../server/guard.ts');

const call = (verb: string, args: unknown) => verbs.callVerb(verb, args, master, 'rest') as Promise<any>;
const ledger = () => JSON.parse(fs.readFileSync(LEDGER, 'utf8'));
/** The mail account set up before there were several is this server. */
const first = (f: any) => {
  Object.assign(process.env, { UPA_IMAP_PORT: String(f.imapPort), UPA_SMTP_PORT: String(f.smtpPort) });
  mailbox._resetMailbox();
};
type Ready = { draft_id: string; approval_id: string; account: string };
/** A draft and its approval, approved. */
async function ready(account: 'gmail' | 'outlook-1'): Promise<Ready> {
  const subject = `Agenda ${++n}`;
  const raw = Buffer.from(`To: ${TO}\r\nSubject: ${subject}\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nSee you at 10.\r\n`).toString('base64');
  const { id } = await call('mailbox_append_draft', { account, raw });
  const from = account === 'gmail' ? OWNER : OUTLOOK;
  const ask = { title: `Send email: ${subject}`, details: `From: ${from}\nDraft ${id}\nTo: ${TO}\nSubject: ${subject}\n\nSee you at 10.`, action: 'mail.send', target: id, recipients: [TO] };
  const { approval_id } = canvas.requestApproval({ title: ask.title, details: ask.details, ...guard.approvalExtras('master', ask) });
  canvas.decide(approval_id, 'approve', null);
  return { draft_id: id, approval_id, account };
}
const send = (r: Ready) => call('mailbox_send', r);
/** What a send ends with: its answer, or its error's words. The mails that went out are counted before the words. */
const ends = (r: Ready): Promise<any> => send(r).catch((e: Error) => e.message);
const refused = (r: Ready, re: RegExp) => assert.rejects(() => send(r), (e: Error) => (assert.match(e.message, re), true));

before(async () => {
  g = await startFakeGmail({ user: OWNER, password: 'pw' });
  p = await startFakeGmail({ user: OWNER, password: 'pw', plain: true });
  ms = await startFakeMicrosoft({ address: OUTLOOK });
  for (const k of Object.keys(process.env)) if (/^UPA_(IMAP|SMTP|MAIL)_|^KRIYA_(MICROSOFT|GRAPH|GMAIL)/.test(k)) delete process.env[k];
  Object.assign(process.env, {
    UPA_HOME: HOME, KRIYA_MODE: 'one', UPA_GUARD_RATE_PER_HOUR: '100', UPA_IMAP_HOST: '127.0.0.1', UPA_IMAP_TLS: '0', UPA_SMTP_HOST: '127.0.0.1', UPA_SMTP_TLS: '0', UPA_IMAP_USER: OWNER, UPA_IMAP_PASSWORD: 'pw',
    MICROSOFT_CLIENT_ID: CLIENT_ID, KRIYA_MICROSOFT_LOGIN_URL: ms.url, KRIYA_GRAPH_URL: ms.url,
  });
  verbs = await import('../server/verbs.ts');
  canvas = await import('../server/canvas.ts');
  mailbox = await import('../server/mailbox.ts');
  guard = await import('../server/guard.ts');
  (await import('../server/store.ts')).store.load();
  const acc = await import('../server/mailaccounts.ts');
  acc.init({
    read: <T>(f: string) => (fs.existsSync(path.join(ONE, f)) ? (JSON.parse(fs.readFileSync(path.join(ONE, f), 'utf8')) as T) : null),
    write: (f, d) => (fs.mkdirSync(ONE, { recursive: true }), fs.writeFileSync(path.join(ONE, f), JSON.stringify(d))),
  });
  first(g);
  const v = await acc.startMicrosoft({ provider: 'outlook', redirect: 'http://localhost:19891/api/mail-signin/callback' });
  assert.equal((await acc.finishRedirect(new URL(await ms.approve(v.pending!.url!)).searchParams)).ok, true);
});
afterEach(() => {
  for (const f of [g, p]) Object.assign(f.hooks, { onData: null, refuse: {} });
  ms.onSend = null;
  first(g);
});
after(() => {
  mailbox?._resetMailbox();
  for (const f of [g, p, ms]) f?.close();
});

describe('Gmail and other mail servers', () => {
  for (const kind of ['Gmail', 'another server'] as const)
    test(`${kind}: the IMAP connection drops as SMTP accepts: one mail, "sent", the approval is used`, async () => {
      const f = kind === 'Gmail' ? g : p;
      first(f);
      const r = await ready('gmail');
      const before_ = f.sent.length;
      f.hooks.onData = () => (f.dropImap(), { wait: 60 });
      const got = await ends(r);
      assert.equal(f.sent.length, before_ + 1, `mails sent; the answer: ${JSON.stringify(got)}`);
      assert.equal(got.sent, true, got);
      assert.equal(ledger()[r.approval_id].state, 'sent');
      await refused(r, /already used/);
      assert.equal(f.sent.length, before_ + 1);
    });

  test('the ledger says "sending" (0600) before the message is handed over, and "sent" after it', async () => {
    const r = await ready('gmail');
    let seen: any;
    let mode = 0;
    g.hooks.onData = () => {
      if (fs.existsSync(LEDGER)) (seen = ledger()[r.approval_id]), (mode = fs.statSync(LEDGER).mode & 0o777);
      return {};
    };
    await send(r);
    assert.equal(seen?.state, 'sending');
    assert.equal(mode, 0o600);
    assert.equal(ledger()[r.approval_id].state, 'sent');
  });

  test('the connection is cut after DATA, with no answer: it may have been sent; not again with this approval', async () => {
    const r = await ready('gmail');
    const before_ = g.sent.length;
    g.hooks.onData = () => ({ cut: true });
    const one = await ends(r);
    g.hooks.onData = null;
    const two = await ends(r);
    assert.equal(g.sent.length, before_ + 1, 'mails sent');
    for (const x of [one, two]) assert.match(x, MAYBE);
  });

  test('a clear refusal (recipient, data, login): nothing was sent, and the approval still works', async () => {
    const r = await ready('gmail');
    const before_ = g.sent.length;
    g.hooks.refuse.RCPT = '550 5.1.1 No such user';
    await refused(r, /550/);
    g.hooks.refuse = {};
    g.hooks.onData = () => ({ reply: '552 5.7.0 Blocked' });
    await refused(r, /552/);
    g.hooks.onData = null;
    process.env.UPA_IMAP_PASSWORD = 'changed';
    await refused(r, /535/);
    process.env.UPA_IMAP_PASSWORD = 'pw';
    assert.equal(g.sent.length, before_);
    assert.equal(ledger()[r.approval_id], undefined);
    assert.equal((await send(r)).sent, true);
    assert.equal(g.sent.length, before_ + 1);
  });

  test('a draft id with capitals matches its approval, a longer number does not', async () => {
    first(p);
    const r = await ready('gmail');
    assert.match(r.draft_id, /^\[Gmail\]\/Drafts:\d+$/);
    assert.equal((await send(r)).sent, true);
    const ap = (id: string) => ({ title: 'Send email: Hi', details: `Draft ${id}\nTo: ${TO}\nSubject: Hi` });
    assert.equal(mailbox.approvalMismatch(ap('Drafts:12'), 'Drafts:12', [TO], 'Hi'), null);
    assert.match(mailbox.approvalMismatch(ap('Drafts:123'), 'Drafts:12', [TO], 'Hi')!, /does not name draft/);
  });

  test('on another server only a message in Drafts is sent', async () => {
    first(p);
    const r = await ready('gmail');
    const id = `INBOX:${p.add({ from: 'x@example.test', to: TO, subject: 'Hi', text: 'x' }).uid ?? 1}`;
    const { approval_id } = canvas.requestApproval({ title: 'Send email: Hi', details: `From: ${OWNER}\nDraft ${id}\nTo: ${TO}\nSubject: Hi` });
    canvas.decide(approval_id, 'approve', null);
    const before_ = p.sent.length;
    await refused({ ...r, draft_id: id, approval_id }, /no draft/);
    assert.equal(p.sent.length, before_);
  });
});

describe('Outlook', () => {
  const posts = () => ms.calls.filter((c: any) => c.path === '/me/sendMail').length;

  test('the connection is cut after Microsoft took it: one mail, the approval is used', async () => {
    const r = await ready('outlook-1');
    const before_ = ms.sent.length;
    ms.onSend = () => ({ cut: true });
    const one = await ends(r);
    ms.onSend = null;
    const two = await ends(r);
    assert.equal(ms.sent.length, before_ + 1, 'mails sent');
    for (const x of [one, two]) assert.match(x, MAYBE);
  });

  test('a 503 is not repeated: it does not say that nothing was taken', async () => {
    const r = await ready('outlook-1');
    const [sent, asked] = [ms.sent.length, posts()];
    ms.onSend = () => ({ take: true, status: 503 });
    const one = await ends(r);
    assert.equal(posts(), asked + 1, 'requests');
    ms.onSend = null;
    const two = await ends(r);
    assert.equal(ms.sent.length, sent + 1, 'mails sent');
    for (const x of [one, two]) assert.match(x, MAYBE);
  });

  test('refused (4xx): nothing was sent, and the approval still works; 429 and an old token are tried again', async () => {
    const r = await ready('outlook-1');
    const before_ = ms.sent.length;
    ms.onSend = () => ({ status: 400 });
    await refused(r, /refused/);
    ms.onSend = () => ({ status: 429 });
    await refused(r, /busy/);
    assert.equal(ms.sent.length, before_);
    let once = 0;
    ms.onSend = () => (once++ ? {} : { status: 401 });
    assert.equal((await send(r)).sent, true);
    assert.equal(ms.sent.length, before_ + 1);
    const again = await ready('outlook-1');
    once = 0;
    ms.onSend = () => (once++ ? {} : { status: 429 });
    assert.equal((await send(again)).sent, true);
    assert.equal(ms.sent.length, before_ + 2);
  });
});

describe('the ledger', () => {
  test('left at "sending" by a server that stopped: may have been sent; an old entry without a state: sent', async () => {
    const [r, old] = [await ready('gmail'), await ready('outlook-1')];
    const before_ = [g.sent.length, ms.sent.length];
    const l = ledger();
    l[r.approval_id] = { state: 'sending', draft_id: r.draft_id, account: OWNER, to: [TO], subject: 'x', at: '2026-12-30T10:00:00.000Z' };
    l[old.approval_id] = { draft_id: old.draft_id, to: [TO], subject: 'x', at: '2026-12-01T10:00:00.000Z' };
    fs.writeFileSync(LEDGER, JSON.stringify(l));
    await refused(r, MAYBE);
    await refused(old, /already used/);
    assert.deepEqual([g.sent.length, ms.sent.length], before_);
  });

  test('it cannot be written, or not be read: nothing is sent', async () => {
    const rs = [await ready('gmail'), await ready('outlook-1')];
    const before_ = [g.sent.length, ms.sent.length];
    const tmp = `${LEDGER}.${process.pid}.tmp`;
    fs.mkdirSync(tmp);
    fs.chmodSync(LEDGER, 0o400);
    const first_ = [await ends(rs[0]!), await ends(rs[1]!)];
    assert.deepEqual([g.sent.length, ms.sent.length], before_, 'mails sent');
    for (const x of first_) assert.match(x, /nothing was sent/i);
    fs.rmdirSync(tmp);
    fs.chmodSync(LEDGER, 0o600);
    const good = fs.readFileSync(LEDGER);
    fs.writeFileSync(LEDGER, '{"half');
    for (const r of rs) await refused(r, /nothing was sent/i);
    assert.deepEqual([g.sent.length, ms.sent.length], before_);
    fs.writeFileSync(LEDGER, good);
    for (const r of rs) assert.equal((await send(r)).sent, true);
  });
});
