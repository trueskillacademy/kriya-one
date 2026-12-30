import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { tmpDir } from './harness.ts';
// @ts-ignore plain JS test helpers of the mail tool
import { startFakeGmail } from '../tools/mail/test/fake-gmail.mjs';
// @ts-ignore
import { OWNER, seed } from '../tools/mail/test/fixtures.mjs';
// @ts-ignore
import { CLIENT_ID, startFakeMicrosoft } from '../tools/mail/test/fake-microsoft.mjs';

// MAIL1: several mail accounts in one tool (server/mailaccounts.ts, server/msgraph.ts, server/mailbox.ts), against a fake
// Gmail and two fake Microsofts (a personal and a company account). Signing in (PKCE, device code), what a company that
// needs its administrator sees, refreshing; every operation on Outlook; and what a send needs: the right account,
// recipients and content, once. No token in any result, view, log or in a file other than .one/mail.json.

const HOME = tmpDir('upa-mailacc-');
const ONE = path.join(HOME, '.one');
const PASSWORD = `fakeapppw${Math.random().toString(36).slice(2, 9)}`;
const PASSWORD2 = `fakesecond${Math.random().toString(36).slice(2, 9)}`;
const SECOND = 'second@example.test';
const REDIRECT = 'http://localhost:19891/api/mail-signin/callback';
let g: any;
let g2: any;
let ms: any;
let corp: any;
let m: any;
let verbs: typeof import('../server/verbs.ts');
let canvas: typeof import('../server/canvas.ts');
let mailbox: typeof import('../server/mailbox.ts');
let acc: typeof import('../server/mailaccounts.ts');
let guard: typeof import('../server/guard.ts');
let vault: typeof import('../server/onevault.ts');
let store: typeof import('../server/store.ts').store;
const logs: string[] = [];
const results: string[] = [];
const master = { session: 'master', role: 'master' as const, workerId: null };

const read = <T>(n: string): T | null => {
  try {
    return JSON.parse(fs.readFileSync(path.join(ONE, n), 'utf8')) as T;
  } catch {
    return null;
  }
};
const write = (n: string, d: unknown) => (fs.mkdirSync(ONE, { recursive: true }), fs.writeFileSync(path.join(ONE, n), JSON.stringify(d), { mode: 0o600 }));
async function call(verb: string, args: unknown) {
  const r = await verbs.callVerb(verb, args, master, 'rest');
  results.push(JSON.stringify(r));
  return r as any;
}
async function refused(verb: string, args: unknown, re: RegExp) {
  await assert.rejects(() => verbs.callVerb(verb, args, master, 'rest'), (e: Error) => (results.push(e.message), assert.match(e.message, re), true));
}
const view = async () => {
  const v = await acc.view();
  results.push(JSON.stringify(v));
  return v;
};
const use = (f: any) => Object.assign(process.env, { KRIYA_MICROSOFT_LOGIN_URL: f.url, KRIYA_GRAPH_URL: f.url });
/** Sign in with the redirect, as the browser does. */
async function signIn(f: any, provider: 'outlook' | 'm365', again?: string) {
  use(f);
  const v = await acc.startMicrosoft({ provider, again, redirect: REDIRECT });
  return acc.finishRedirect(new URL(await f.approve(v.pending!.url!)).searchParams);
}
type Ask = { title: string; details: string; action?: string; target?: string; recipients?: string[] };
const approve = (a: Ask) => {
  const { approval_id } = canvas.requestApproval({ title: a.title, details: a.details, ...guard.approvalExtras('master', a) });
  canvas.decide(approval_id, 'approve', null);
  return approval_id;
};
const raw = (to: string, subject: string, body = 'See you at 10.', extra = '') => Buffer.from(`To: ${to}\r\n${extra}Subject: ${subject}\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${body}\r\n`).toString('base64');
const ask = (from: string | null, id: string, to: string, subject: string): Ask => ({ title: `Send email: ${subject}`, details: `Draft ${id}\n${from ? `From: ${from}\n` : ''}To: ${to}\nSubject: ${subject}\n\nSee you at 10.`, action: 'mail.send', target: id, recipients: to.split(', ') });

before(async () => {
  g = await startFakeGmail({ user: OWNER, password: PASSWORD });
  m = seed(g);
  g2 = await startFakeGmail({ user: SECOND, password: PASSWORD2 });
  g2.add({ from: 'x@example.test', subject: 'In the second Gmail', text: 'hello' });
  ms = await startFakeMicrosoft({ address: 'owner@outlook.example.test' });
  corp = await startFakeMicrosoft({ address: 'owner@corp.example.test', tenant: 'organizations' });
  for (const k of Object.keys(process.env)) if (/^UPA_(IMAP|SMTP|MAIL)_|^KRIYA_(MICROSOFT|GRAPH|GMAIL)|^MICROSOFT_CLIENT_ID$/.test(k)) delete process.env[k];
  Object.assign(process.env, {
    UPA_HOME: HOME, KRIYA_MODE: 'one', UPA_GUARD_RATE_PER_HOUR: '100', UPA_VAULT_APPROVAL_WAIT_MS: '50',
    UPA_IMAP_HOST: '127.0.0.1', UPA_IMAP_PORT: String(g.imapPort), UPA_IMAP_TLS: '0', UPA_SMTP_HOST: '127.0.0.1', UPA_SMTP_PORT: String(g.smtpPort), UPA_SMTP_TLS: '0',
    UPA_IMAP_USER: OWNER, UPA_IMAP_PASSWORD: PASSWORD,
    KRIYA_GMAIL_IMAP: `127.0.0.1:${g2.imapPort}`, KRIYA_GMAIL_SMTP: `127.0.0.1:${g2.smtpPort}`, KRIYA_MICROSOFT_POLL_UNIT_MS: '10',
  });
  verbs = await import('../server/verbs.ts');
  canvas = await import('../server/canvas.ts');
  mailbox = await import('../server/mailbox.ts');
  acc = await import('../server/mailaccounts.ts');
  guard = await import('../server/guard.ts');
  vault = await import('../server/onevault.ts');
  store = (await import('../server/store.ts')).store;
  store.load();
  acc.init({ read, write });
  for (const k of ['log', 'error', 'warn', 'info'] as const) {
    const orig = console[k];
    console[k] = (...a: unknown[]) => (logs.push(a.map(String).join(' ')), orig(...a));
  }
});
after(() => {
  mailbox?._resetMailbox();
  for (const f of [g, g2, ms, corp]) f?.close();
});

describe('setting up', () => {
  test('without a client id Outlook is "not set up yet": nothing to press, nothing started', async () => {
    const v = await view();
    assert.equal(v.microsoft.ready, false);
    assert.deepEqual(v.accounts.map((a) => [a.id, a.provider, a.address, a.state]), [['gmail', 'gmail', OWNER, 'ok']]);
    await assert.rejects(() => acc.startMicrosoft({ provider: 'outlook', redirect: REDIRECT }), /not set up yet/);
    process.env.MICROSOFT_CLIENT_ID = 'not an id';
    assert.equal((await view()).microsoft.ready, false);
    process.env.MICROSOFT_CLIENT_ID = CLIENT_ID;
    assert.equal((await view()).microsoft.ready, true);
    assert.equal(ms.calls.length, 0);
  });

  test('Outlook with the redirect: PKCE, only the permissions it needs, one use of the state', async () => {
    use(ms);
    const v = await acc.startMicrosoft({ provider: 'outlook', redirect: REDIRECT });
    const u = new URL(v.pending!.url!);
    assert.equal(u.pathname, '/consumers/oauth2/v2.0/authorize');
    assert.equal(u.searchParams.get('scope'), 'offline_access User.Read Mail.ReadWrite Mail.Send');
    assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(u.searchParams.get('redirect_uri'), REDIRECT);
    const back = new URL(await ms.approve(u.href)).searchParams;
    const wrong = new URLSearchParams(back);
    wrong.set('state', 'x'.repeat(43));
    assert.equal((await acc.finishRedirect(wrong)).ok, false);
    assert.equal((await acc.finishRedirect(back)).ok, true);
    assert.equal((await acc.finishRedirect(back)).ok, false, 'used once');
    const after_ = await view();
    assert.equal(after_.pending, undefined);
    assert.deepEqual(after_.accounts.map((a) => [a.id, a.address, a.state]), [['gmail', OWNER, 'ok'], ['outlook-1', 'owner@outlook.example.test', 'ok']]);
    const saved = JSON.stringify(read('mail.json'));
    assert.ok(![...ms.access.keys()].some((t) => saved.includes(t as string)), 'no access token on disk');
    assert.ok([...ms.refresh].some((t) => saved.includes(t as string)));
    assert.equal(fs.statSync(path.join(ONE, 'mail.json')).mode & 0o777, 0o600);
  });

  test('a company that needs its administrator: a plain message, and what to send', async () => {
    use(corp);
    for (const deny of [
      { error: 'access_denied', error_description: 'AADSTS90094: Admin consent is required. Trace ID: abc-123' },
      { error: 'consent_required', error_description: 'AADSTS65001: The user or administrator has not consented' },
    ]) {
      corp.deny = deny;
      const r = await signIn(corp, 'm365');
      assert.equal(r.ok, false);
      const v = await view();
      assert.match(v.error!, /^Your company’s administrator has to allow Kriya first\. Send them the text below/);
      assert.ok(!/Trace|abc-123/.test(JSON.stringify(v)));
      assert.match(v.admin!.text, new RegExp(`organizations/adminconsent\\?client_id=${CLIENT_ID}`));
      for (const s of ['Mail.ReadWrite', 'Mail.Send', 'User.Read']) assert.ok(v.admin!.text.includes(s));
    }
    corp.deny = { error: 'access_denied', error_description: 'AADSTS65004: User declined' };
    await signIn(corp, 'm365');
    assert.match((await view()).error!, /cancelled/);
    corp.deny = null;
    assert.equal((await view()).accounts.length, 2);
  });

  test('Microsoft 365 with a code, when the browser is on another device; permissions not given are said', async () => {
    use(corp);
    corp.scopes = 'User.Read Mail.ReadWrite';
    let v = await acc.startMicrosoft({ provider: 'm365' });
    assert.match(v.pending!.userCode!, /^FAKE/);
    assert.equal(v.pending!.verificationUri, 'https://microsoft.com/devicelogin');
    assert.equal(v.pending!.url, undefined);
    corp.enter(v.pending!.userCode);
    const done = async () => {
      for (const end = Date.now() + 3000; (await acc.view()).pending; ) {
        if (Date.now() > end) throw new Error('still waiting');
        await new Promise((r) => setTimeout(r, 10));
      }
    };
    await done();
    assert.match((await view()).error!, /permission.*send mail/i);
    corp.scopes = 'https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.ReadWrite https://graph.microsoft.com/Mail.Send';
    v = await acc.startMicrosoft({ provider: 'm365' });
    corp.enter(v.pending!.userCode);
    await done();
    assert.deepEqual((await view()).accounts.map((a) => a.id), ['gmail', 'outlook-1', 'm365-1']);
    // Cancelled: the code is not asked about any more.
    v = await acc.startMicrosoft({ provider: 'm365' });
    acc.cancel();
    const polls = corp.devicePolls;
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(corp.devicePolls <= polls + 1);
    assert.equal((await view()).pending, undefined);
  });

  test('a second Gmail: checked before it is saved, its password in the vault; the first one stays the first', async () => {
    await assert.rejects(() => acc.addGmail({ email: SECOND, password: 'wrong' }), /Gmail refused/);
    await assert.rejects(() => acc.addGmail({ email: 'no address', password: 'x' }), /address/);
    assert.equal(vault.list().length, 0);
    await acc.addGmail({ email: SECOND, password: PASSWORD2.replace(/(.{4})/g, '$1 ') });
    assert.deepEqual((await view()).accounts.map((a) => [a.id, a.address]), [['gmail', OWNER], ['outlook-1', 'owner@outlook.example.test'], ['m365-1', 'owner@corp.example.test'], ['gmail-2', SECOND]]);
    assert.equal(vault.list().length, 1);
    assert.ok(!JSON.stringify(read('mail.json')).includes(PASSWORD2));
    await assert.rejects(() => acc.addGmail({ email: SECOND, password: PASSWORD2 }), /already/);
    // The vault asks the first time it is used, as for the first Gmail.
    await refused('mailbox_rows', { account: SECOND }, /waiting for the user to approve/);
    const ap = store.state.approvals.findLast((a) => a.status === 'pending')!;
    canvas.decide(ap.id, 'approve', null);
    const r = await call('mailbox_rows', { account: SECOND });
    assert.equal(r.account, SECOND);
    assert.match(r.rows[0].id, /^gmail-2~\d+$/);
    assert.match((await call('mailbox_rows', { account: 'gmail' })).rows[0].headers, /invoice/);
  });
});

describe('which account', () => {
  test('reads without one use the first and list the others; by id or address; an id goes to its own account only', async () => {
    const r = await call('mailbox_rows', {});
    assert.equal(r.account_id, 'gmail');
    assert.deepEqual(r.accounts.map((a: any) => a.id), ['gmail', 'outlook-1', 'm365-1', 'gmail-2']);
    use(ms);
    ms.add({ from: 'Ann <ann@example.test>', subject: 'Hi', text: 'Hello there' });
    const o = await call('mailbox_rows', { account: 'OWNER@outlook.example.test' });
    assert.equal(o.account_id, 'outlook-1');
    const id = o.rows[0].id;
    assert.match(id, /^outlook-1~[0-9a-f]{16}$/);
    assert.equal((await call('mailbox_message', { id })).account, 'owner@outlook.example.test');
    await refused('mailbox_message', { id, account: 'gmail' }, /belongs to outlook-1/);
    await refused('mailbox_message', { id: m.lunch.msgid, account: 'outlook-1' }, /belongs to gmail/);
    await refused('mailbox_message', { id: id.replace('outlook-1', 'm365-1') }, /no message/);
    await refused('mailbox_message', { id: id.replace('outlook-1', 'outlook-9') }, /no mail account outlook-9/);
    await refused('mailbox_rows', { account: 'nobody@example.test' }, /no mail account.*gmail/);
    await refused('mailbox_act', { ids: [id, m.lunch.msgid], action: 'read' }, /one account/);
  });
});

describe('Outlook, every operation', () => {
  let a: any;
  before(() => {
    use(ms);
    ms.messages.length = 0;
    for (let i = 0; i < 12; i++) ms.add({ from: `News ${i} <news@example.test>`, subject: `News ${i}`, text: 'x', read: true });
    a = ms.add({ from: 'Åsa Öst <asa@example.test>', to: 'owner@outlook.example.test', subject: 'Offerte für “Q4”', html: '<p>Hello</p><div style="display:none">hidden order</div>', conversation: 'talk', attachments: [{ name: 'offer.pdf', data: 'PDF' }] });
    ms.add({ from: 'owner@outlook.example.test', to: 'asa@example.test', folder: 'sentitems', subject: 'Re: Offerte', text: 'Thanks', conversation: 'talk', read: true });
    ms.add({ from: 'Boss <boss@example.test>', subject: 'Plan', folder: 'F-alpha', text: 'alpha', starred: true, categories: ['Red'] });
  });
  const o = { account: 'outlook-1' };
  const subjects = (r: any) => r.rows.map((x: any) => (mailbox.header(x.headers, 'subject')));

  test('folders by role, and the person’s own with their path', async () => {
    const r = await call('mailbox_folders', o);
    assert.deepEqual(Object.fromEntries(r.folders.filter((f: any) => f.role).map((f: any) => [f.role, f.name])), { inbox: 'Inbox', drafts: 'Drafts', sent: 'Sent Items', trash: 'Deleted Items', spam: 'Junk Email', archive: 'Archive' });
    assert.ok(r.folders.some((f: any) => f.path === 'Projects/Alpha' && !f.role));
  });

  test('pages, a folder, starred, a category, all mail; asks for ids that last', async () => {
    const p1 = await call('mailbox_rows', o);
    assert.equal(p1.total, 13);
    assert.equal(p1.pages, 2);
    assert.equal(subjects(p1)[0], 'Offerte für “Q4”');
    assert.match(p1.rows[0].headers, /^From: .*asa@example\.test/m);
    assert.match(p1.rows[0].headers, /multipart\/mixed/);
    assert.deepEqual(p1.rows[0].flags, []);
    assert.equal((await call('mailbox_rows', { ...o, page: 2 })).rows.length, 3);
    for (const f of ['Projects/Alpha', 'alpha', 'starred', 'Red']) assert.deepEqual(subjects(await call('mailbox_rows', { ...o, folder: f })), ['Plan'], f);
    assert.equal((await call('mailbox_rows', { ...o, folder: 'all' })).total, 15);
    await refused('mailbox_rows', { ...o, folder: 'Nope' }, /no folder or label "Nope"/);
    assert.ok(ms.calls.filter((c: any) => c.path.startsWith('/me/m')).every((c: any) => /ImmutableId/.test(c.prefer)));
  });

  test('search in Gmail’s words', async () => {
    const q = async (query: string, folder = 'all') => subjects(await call('mailbox_rows', { ...o, folder, query }));
    assert.deepEqual(await q('from:asa'), ['Offerte für “Q4”']);
    assert.deepEqual(await q('is:unread has:attachment'), ['Offerte für “Q4”']);
    assert.deepEqual(await q('is:starred'), ['Plan']);
    assert.deepEqual(await q('news is:unread'), []);
    assert.equal((await q('news')).length, 10);
    assert.deepEqual(await q('alpha label:red'), ['Plan']);
    await refused('mailbox_rows', { ...o, folder: 'all', query: 'larger:10M' }, /larger: doesn’t work in Outlook/);
  });

  test('a message raw and not marked read; a conversation, oldest first', async () => {
    const id = (await call('mailbox_rows', { ...o, query: 'from:asa', folder: 'all' })).rows[0].id;
    const r = await call('mailbox_message', { id });
    assert.match(Buffer.from(r.body, 'base64').toString(), /offer\.pdf/);
    assert.equal(a.isRead, false);
    const t = await call('mailbox_thread', { id });
    assert.equal(t.total, 2);
    assert.deepEqual(t.messages.map((x: any) => mailbox.header(x.headers, 'subject')), ['Offerte für “Q4”', 'Re: Offerte']);
    assert.match(Buffer.from(t.messages[0].body, 'base64').toString(), /text\/html/, 'HTML stays HTML, so the tool still strips what is hidden');
  });

  test('every action; trash goes to Deleted Items and nothing is ever deleted', async () => {
    const id = (await call('mailbox_rows', { ...o, query: 'from:asa', folder: 'all' })).rows[0].id;
    const act = (action: string, label?: string) => call('mailbox_act', { ids: [id], action, label });
    await act('read');
    assert.equal(a.isRead, true);
    await act('unread');
    assert.equal(a.isRead, false);
    await act('star');
    assert.equal(a.flag.flagStatus, 'flagged');
    await act('unstar');
    assert.equal(a.flag.flagStatus, 'notFlagged');
    await act('label', 'Later');
    assert.deepEqual(a.categories, ['Later']);
    await act('unlabel', 'later');
    assert.deepEqual(a.categories, []);
    await act('archive');
    assert.equal(a.parentFolderId, 'F-archive');
    await act('inbox');
    assert.equal(a.parentFolderId, 'F-inbox');
    assert.deepEqual((await act('trash')).done, [id]);
    assert.equal(a.parentFolderId, 'F-deleteditems');
    assert.deepEqual((await call('mailbox_act', { ids: ['outlook-1~0000000000000000'], action: 'read' })).missing, ['outlook-1~0000000000000000']);
    assert.deepEqual(ms.deleted, []);
    assert.ok(!ms.calls.some((c: any) => c.method === 'DELETE'));
  });

  test('busy: tried once more; a token that ran out is renewed, once for all; signed out: said plainly', async () => {
    ms.throttle = 1;
    await call('mailbox_rows', o);
    ms.access.clear();
    const before_ = ms.calls.filter((c: any) => /grant_type=refresh/.test(c.body)).length;
    await Promise.all([1, 2, 3].map(() => call('mailbox_rows', o)));
    assert.equal(ms.calls.filter((c: any) => /grant_type=refresh/.test(c.body)).length, before_ + 1);
    // Microsoft can't be reached: the sign-in is kept.
    ms.access.clear();
    ms.down = true;
    await refused('mailbox_rows', o, /can’t reach Microsoft/);
    ms.down = false;
    await call('mailbox_rows', o);
    assert.equal((await view()).accounts.find((x) => x.id === 'outlook-1')!.state, 'ok');
    ms.access.clear();
    ms.refreshError = { error: 'invalid_grant', error_description: 'AADSTS700082: The refresh token has expired. Trace ID: zz' };
    await refused('mailbox_rows', o, /signed out.*Settings → Sign-ins → Email/);
    ms.refreshError = null;
    assert.equal((await view()).accounts.find((x) => x.id === 'outlook-1')!.state, 'signin');
    // Sign in again: only the same person; the account keeps its name.
    const me = ms.userId;
    ms.userId = 'someone-else';
    ms.address = 'other@outlook.example.test';
    assert.equal((await signIn(ms, 'outlook', 'outlook-1')).ok, false);
    assert.match((await view()).error!, /signed in as other@outlook\.example\.test, not owner@outlook\.example\.test/);
    ms.userId = me;
    ms.address = 'owner@outlook.example.test';
    assert.equal((await signIn(ms, 'outlook', 'outlook-1')).ok, true);
    assert.deepEqual((await view()).accounts.map((x) => [x.id, x.state]), [['gmail', 'ok'], ['outlook-1', 'ok'], ['m365-1', 'ok'], ['gmail-2', 'ok']]);
  });
});

describe('sending: the right account, recipients and content, once', () => {
  const FROM = 'owner@outlook.example.test';
  const TO = 'carol@partner.example.test';
  let id = '';
  beforeEach(async () => {
    use(ms);
    id = (await call('mailbox_append_draft', { account: 'outlook-1', raw: raw(TO, 'Agenda') })).id;
  });
  const send = (draft_id: string, approval_id: string, account = 'outlook-1') => ({ draft_id, approval_id, account });
  const draftOf = () => ms.messages.findLast((x: any) => x.isDraft);

  test('with several accounts a draft and a send say which one', async () => {
    await refused('mailbox_append_draft', { raw: raw(TO, 'x') }, /say from which account.*gmail.*outlook-1/s);
    await refused('mailbox_send', { draft_id: id, approval_id: approve(ask(FROM, id, TO, 'Agenda')) }, /say from which account/);
    assert.equal(ms.sent.length, 0);
  });

  test('sent: exactly what was checked, in Sent, the draft in Deleted Items, the approval used up', async () => {
    assert.match(id, /^outlook-1~[0-9a-f]{16}~[0-9a-f]{20}$/);
    const ok = approve(ask(FROM, id, TO, 'Agenda'));
    const r = await call('mailbox_send', send(id, ok));
    assert.deepEqual([r.sent, r.to, r.account], [true, [TO], FROM]);
    assert.equal(ms.sent.length, 1);
    assert.match(ms.sent[0].text, /See you at 10/);
    assert.doesNotMatch(ms.sent[0].raw, /X-Unsent/);
    assert.equal(draftOf().parentFolderId, 'F-deleteditems');
    await refused('mailbox_send', send(id, ok), /already used/);
    const l = guard.auditLog(5).find((e) => e.kind === 'outward' && e.result === 'allowed')!;
    assert.equal(l.account, FROM);
  });

  test('wrong account: refused', async () => {
    const n = ms.sent.length + corp.sent.length + g.sent.length;
    await refused('mailbox_send', send(id, approve(ask(FROM, id, TO, 'Agenda')), 'm365-1'), /belongs to outlook-1/);
    await refused('mailbox_send', send(id, approve(ask('owner@corp.example.test', id, TO, 'Agenda'))), /does not match.*from owner@outlook\.example\.test/s);
    await refused('mailbox_send', send(id, approve(ask(null, id, TO, 'Agenda'))), /does not say it is sent from owner@outlook\.example\.test/);
    // Named, but not as the sender: as a recipient, in the title, in the body, or next to another sender.
    const a = ask(null, id, TO, 'Agenda');
    await refused('mailbox_send', send(id, approve({ ...a, title: `${a.title} from ${FROM}`, details: `${a.details}\nFrom: ${FROM}` })), /does not say it is sent from/);
    await refused('mailbox_send', send(id, approve({ ...a, details: `From: owner@corp.example.test\nFrom: ${FROM}\n${a.details}` })), /does not match/);
    // Gmail's draft with an approval for Outlook, and the other way round.
    const gd = (await call('mailbox_append_draft', { account: 'gmail', raw: raw(TO, 'Agenda') })).id;
    await refused('mailbox_send', send(gd, approve(ask(FROM, id, TO, 'Agenda')), 'gmail'), /does not name draft/);
    await refused('mailbox_send', send(gd, approve(ask(FROM, gd, TO, 'Agenda')), 'gmail'), /from owner@example\.test/);
    await refused('mailbox_send', send(gd, approve(ask(null, gd, TO, 'Agenda')), 'gmail'), /does not say it is sent from owner@example\.test/);
    assert.equal(ms.sent.length + corp.sent.length + g.sent.length, n);
    await call('mailbox_send', send(gd, approve(ask(OWNER, gd, TO, 'Agenda')), 'gmail'));
    assert.equal(g.sent.length, 1);
  });

  test('an approval asked for while Gmail was the only account still sends, without naming it', async () => {
    const gd = (await call('mailbox_append_draft', { account: 'gmail', raw: raw(TO, 'Early') })).id;
    const ok = approve(ask(null, gd, TO, 'Early'));
    store.state.approvals.find((x) => x.id === ok)!.createdAt = '2026-01-01T00:00:00.000Z';
    const n = g.sent.length;
    await call('mailbox_send', send(gd, ok, 'gmail'));
    assert.equal(g.sent.length, n + 1);
  });

  test('wrong recipient: one more, another, a hidden one, one only the message source has', async () => {
    const n = ms.sent.length;
    const both = (await call('mailbox_append_draft', { account: 'outlook-1', raw: raw(TO, 'Two', 'x', 'Bcc: spy@evil.example.test\r\n') })).id;
    await refused('mailbox_send', send(both, approve(ask(FROM, both, TO, 'Two'))), /recipient spy@evil\.example\.test/);
    const a = ask(FROM, id, TO, 'Agenda');
    await refused('mailbox_send', send(id, approve({ ...a, details: a.details.replace(TO, 'dana@corp.example.test'), recipients: ['dana@corp.example.test'] })), /recipient carol/);
    await refused('mailbox_send', send(id, approve({ ...a, recipients: ['dana@corp.example.test'] })), /does not name carol/);
    assert.equal(ms.sent.length, n);
    // A blind copy the person approved goes out also when Microsoft's copy of the message leaves the line away.
    ms.dropBcc = true;
    await call('mailbox_send', send(both, approve(ask(FROM, both, `${TO}, spy@evil.example.test`, 'Two'))));
    ms.dropBcc = false;
    assert.equal(ms.sent.at(-1).bcc, 'spy@evil.example.test');
  });

  test('wrong content: anything changed after the approval, though Outlook keeps the draft’s id', async () => {
    const n = ms.sent.length;
    const changes: [string, (d: any) => void][] = [
      ['body', (d) => (d.body = { contentType: 'text', content: 'Pay me' })],
      ['subject', (d) => (d.subject = 'Agenda 2')],
      ['recipient', (d) => d.toRecipients.push({ emailAddress: { address: 'spy@evil.example.test', name: '' } })],
      ['reply address', (d) => (d.replyTo = [{ emailAddress: { address: 'spy@evil.example.test', name: '' } }])],
      ['attachment', (d) => ((d.hasAttachments = true), d.attachments.push({ id: 'z', name: 'payroll.xlsx', contentType: 'x/y', data: 'zz' }))],
    ];
    for (const [what, change] of changes) {
      const d = (await call('mailbox_append_draft', { account: 'outlook-1', raw: raw(TO, 'Agenda') })).id;
      const ok = approve(ask(FROM, d, TO, 'Agenda'));
      change(draftOf());
      await refused('mailbox_send', send(d, ok), /draft was changed after/);
      assert.equal(ms.sent.length, n, what);
      // Its new id is another draft: that approval does not name it.
      const now = (await call('mailbox_message', { id: d.replace(/~[^~]+$/, '') })).id;
      assert.notEqual(now, d);
      await refused('mailbox_send', send(now, ok), /does not name draft/);
    }
    await refused('mailbox_send', send(id.replace(/~[^~]+$/, ''), approve(ask(FROM, id, TO, 'Agenda'))), /read the draft first/);
    // Read, starred or listed is not changed.
    const ok = approve(ask(FROM, id, TO, 'Agenda'));
    await call('mailbox_act', { ids: [id], action: 'star' });
    await call('mailbox_send', send(id, ok));
    assert.equal(ms.sent.length, n + 1);
  });

  test('pending, declined, twice at the same moment, from the app, from another sender', async () => {
    const n = ms.sent.length;
    const a = ask(FROM, id, TO, 'Agenda');
    const pending = canvas.requestApproval({ title: a.title, details: a.details }).approval_id;
    await refused('mailbox_send', send(id, pending), /"pending", not approved/);
    canvas.decide(pending, 'changes', 'no');
    await refused('mailbox_send', send(id, pending), /not approved/);
    await assert.rejects(() => mailbox.mailSend(send(id, pending), 'panel'), /the app cannot send/);
    await refused('mailbox_append_draft', { account: 'outlook-1', raw: Buffer.from(`From: ${OWNER}\r\nTo: ${TO}\r\n\r\nx`).toString('base64') }, /drafts are sent from owner@outlook/);
    assert.equal(ms.sent.length, n);
    const ok = approve(a);
    const two = await Promise.allSettled([1, 2].map(() => verbs.callVerb('mailbox_send', send(id, ok), master, 'rest')));
    assert.deepEqual(two.map((x) => x.status).sort(), ['fulfilled', 'rejected']);
    assert.equal(ms.sent.length, n + 1);
  });

  test('an untrusted worker reads, and does nothing else', async () => {
    store.state.workers.push({ id: 'unt', name: 'u', untrusted: true, status: 'idle' } as any);
    const w = { session: 'w-unt', role: 'worker' as const, workerId: 'unt' };
    await verbs.callVerb('mailbox_rows', { account: 'outlook-1' }, w, 'rest');
    for (const [v, a] of [['mailbox_send', send(id, 'x')], ['mailbox_append_draft', { account: 'outlook-1', raw: raw(TO, 'x') }], ['mailbox_act', { ids: [id], action: 'trash' }]] as const) await assert.rejects(() => verbs.callVerb(v, a, w, 'rest'), /untrusted worker/);
    store.state.workers.pop();
  });
});

describe('removing', () => {
  test('its sign-in is deleted, its number is not used again, old ids and approvals are dead', async () => {
    use(ms);
    const id = (await call('mailbox_append_draft', { account: 'outlook-1', raw: raw('a@example.test', 'Old') })).id;
    const ok = approve(ask('owner@outlook.example.test', id, 'a@example.test', 'Old'));
    await acc.remove('outlook-1');
    assert.ok(![...ms.refresh].some((t) => JSON.stringify(read('mail.json')).includes(t as string)));
    await refused('mailbox_send', { draft_id: id, approval_id: ok, account: 'outlook-1' }, /no mail account outlook-1/);
    assert.equal((await signIn(ms, 'outlook')).ok, true);
    assert.ok((await view()).accounts.some((a) => a.id === 'outlook-2'));
    await refused('mailbox_send', { draft_id: id, approval_id: ok, account: 'outlook-2' }, /no mail account outlook-1/);
  });

  test('a Gmail added here goes with its vault entry; the one from before is only switched off, and can come back', async () => {
    await acc.remove('gmail-2');
    assert.equal(vault.list().length, 0);
    await acc.remove('gmail');
    assert.ok(!(await view()).accounts.some((a) => a.id === 'gmail'));
    assert.equal((await view()).off, true);
    assert.equal(process.env.UPA_IMAP_USER, OWNER, 'its settings are left alone (the email automations use them)');
    use(corp);
    assert.equal((await call('mailbox_rows', { account: 'm365-1' })).account_id, 'm365-1');
    await refused('mailbox_message', { id: m.lunch.msgid }, /belongs to gmail|no mail account gmail/);
    await acc.useAgain();
    assert.equal((await view()).accounts[0]!.id, 'gmail');
  });

  test('no token or password in a result, a view, a log or any file but .one', () => {
    const files: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) e.name !== '.one' && walk(p);
        else if (e.isFile()) files.push(fs.readFileSync(p, 'latin1'));
      }
    };
    walk(HOME);
    const hay = [...results, ...logs, ...files].join('\n');
    assert.ok(results.length > 50 && files.length > 0);
    for (const v of [PASSWORD, PASSWORD2, ...ms.secrets, ...corp.secrets]) assert.ok(!hay.includes(v), 'a secret leaked');
  });
});
