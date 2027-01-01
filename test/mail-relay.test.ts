import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { after, before, describe, test } from 'node:test';
import { agentServer, type AgentServer } from './fixtures.ts';
import { freePort, panelToken, tmpDir } from './harness.ts';
// @ts-ignore plain JS test helpers of the mail tool
import { startFakeGmail } from '../tools/mail/test/fake-gmail.mjs';
// @ts-ignore
import { CLIENT_ID, startFakeMicrosoft } from '../tools/mail/test/fake-microsoft.mjs';
import { ownHome } from './ownhome.ts';

// The mail tool over the relay (LOWMEM1 with MAIL1): its server starts with the first call only. The real Kriya server,
// the real relay and the real mail tool; the mail servers are pretend ones. An approved mail goes out once, also when the
// tool's server dies in the middle; the tool's earlier name still reaches it; an account added or removed shows at once.

const HOME = fs.realpathSync(tmpDir('kriya-mailrelay-'));
const TOKEN = 'mail-relay-token';
const OWNER = 'owner@example.test';
const OUTLOOK = 'owner@outlook.example.test';
const TO = 'carol@partner.example.test';
let g: any;
let ms: any;
let server: AgentServer;
let panel = '';
let cookie = '';

/** The mail tool's own servers that run now (Linux and macOS: their command line names the test's folder or the tool). */
const mailServers = () =>
  fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d)).map(Number).filter((pid) => {
    try {
      return /tools\/mail\/mcp\.mjs/.test(fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8')) && fs.readFileSync(`/proc/${pid}/environ`, 'utf8').includes(`UPA_HOME=${HOME}\0`);
    } catch {
      return false;
    }
  });
const agent = async (verb: string, args: unknown) => {
  const r = await fetch(`${server.base}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  const b = (await r.json()) as any;
  assert.equal(r.status, 200, `${verb}: ${JSON.stringify(b)}`);
  return b;
};
const page = async (at: string, body: unknown) => {
  const r = await fetch(`${server.base}${at}`, { method: 'POST', headers: { 'x-upa-panel': panel, cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  cookie = r.headers.get('set-cookie')?.split(';')[0] ?? cookie;
  const b = (await r.json()) as any;
  assert.equal(r.status, 200, `${at}: ${JSON.stringify(b)}`);
  return b;
};

const open: ChildProcess[] = [];
/** A session's end of the relay, as the engine starts it. */
async function relay(slug: string) {
  const c = spawn(process.execPath, [path.resolve(import.meta.dirname, '..', 'bin', 'kriya-tool-relay.mjs'), `${server.base}/api/tool-mcp/${slug}`], { env: { PATH: process.env.PATH!, HOME, UPA_TOKEN: TOKEN }, stdio: ['pipe', 'pipe', 'inherit'] });
  open.push(c);
  const waits = new Map<number, (m: any) => void>();
  const answers: number[] = [];
  readline.createInterface({ input: c.stdout! }).on('line', (l) => {
    const m = JSON.parse(l);
    if (m.id !== undefined) answers.push(m.id);
    waits.get(m.id)?.(m);
  });
  let id = 0;
  const rpc = (method: string, params: object = {}) =>
    new Promise<any>((ok, no) => {
      const t = setTimeout(() => no(new Error(`no answer to ${method}`)), 30_000);
      waits.set(++id, (m) => (clearTimeout(t), ok(m)));
      c.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  c.stdin!.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  return {
    tools: async () => (await rpc('tools/list')).result.tools.map((t: any) => t.name) as string[],
    call: async (name: string, args: object) => {
      const m = await rpc('tools/call', { name, arguments: args });
      return (m.error?.message ?? m.result.content.map((x: any) => x.text).join('\n')) as string;
    },
    answers,
    close: () => c.kill(),
  };
}

let n = 0;
/** A draft, and the user's yes to it. */
async function ready() {
  const subject = `Agenda ${++n}`;
  const raw = Buffer.from(`To: ${TO}\r\nSubject: ${subject}\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nSee you at 10.\r\n`).toString('base64');
  const { id } = await agent('mailbox_append_draft', { raw });
  const { approval_id } = await agent('request_approval', { title: `Send email: ${subject}`, details: `From: ${OWNER}\nDraft ${id}\nTo: ${TO}\nSubject: ${subject}\n\nSee you at 10.`, action: 'mail.send', target: id, recipients: [TO] });
  await page(`/api/approvals/${approval_id}`, { decision: 'approve' });
  return { draft_id: id as string, approval_id: approval_id as string };
}

describe('the mail tool over the relay', { skip: process.platform !== 'linux' && 'finds the tool’s process in /proc' }, () => {
  before(async () => {
    g = await startFakeGmail({ user: OWNER, password: 'pw' });
    ms = await startFakeMicrosoft({ address: OUTLOOK });
    server = await agentServer({
      home: HOME, port: await freePort(2), token: TOKEN,
      env: {
        ...ownHome(HOME), KRIYA_MODE: 'one', UPA_TOOLS: 'mail', UPA_GUARD_LLM_SCAN: '0', UPA_IMAP_HOST: '127.0.0.1', UPA_IMAP_TLS: '0', UPA_IMAP_PORT: String(g.imapPort), UPA_SMTP_HOST: '127.0.0.1', UPA_SMTP_TLS: '0', UPA_SMTP_PORT: String(g.smtpPort),
        UPA_IMAP_USER: OWNER, UPA_IMAP_PASSWORD: 'pw', MICROSOFT_CLIENT_ID: CLIENT_ID, KRIYA_MICROSOFT_LOGIN_URL: ms.url, KRIYA_GRAPH_URL: ms.url,
      },
    });
    // Set up as a person would: the code Kriya prints, a password, finished.
    let out = '';
    server.child.stdout!.on('data', (d) => (out += d));
    panel = await panelToken(`${server.base}/setup?`);
    for (let i = 0; i < 100 && !/setup code: /.test(out); i++) await new Promise((r) => setTimeout(r, 50));
    await page('/api/one/setup/password', { code: out.match(/setup code: ([\w-]+)/)?.[1], password: 'relay test password' });
    panel = await panelToken(`${server.base}/setup?`, cookie);
    await page('/api/one/setup/finish', {});
    panel = await panelToken(server.base, cookie);
  });
  after(async () => {
    open.forEach((c) => c.kill('SIGKILL'));
    await server?.stop();
    for (const f of [g, ms]) f?.close();
  });

  test('by its name and by its earlier one: the same tools, and no server of it runs until a call', async () => {
    const a = await relay('mail');
    const names = await a.tools();
    assert.ok(names.includes('mail_send') && names.includes('mail_list'), String(names));
    const b = await relay('gmail');
    assert.deepEqual(await b.tools(), names);
    for (let i = 0; i < 50 && mailServers().length; i++) await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(mailServers(), [], 'nothing runs: only the list was asked for');
    assert.match(await b.call('mail_list', {}), /inbox/i);
    assert.equal(mailServers().length, 1);
    a.close();
    b.close();
  });

  test('its server dies while an approved mail goes out: one mail; the call is not repeated, and the approval sends no second one', async () => {
    const r = await ready();
    const s = await relay('mail');
    await s.call('mail_list', {});
    const before_ = g.sent.length;
    const [pid] = mailServers();
    assert.ok(pid);
    g.hooks.onData = () => (process.kill(pid!, 'SIGKILL'), { wait: 300 });
    const said = await s.call('mail_send', r);
    g.hooks.onData = null;
    assert.match(said, /exited/i, 'the session hears that the tool ended');
    await new Promise((ok) => setTimeout(ok, 2000)); // time for a second try, if there were one
    assert.equal(g.sent.length, before_ + 1, 'mails sent');
    assert.equal(new Set(s.answers).size, s.answers.length, 'one answer per call');
    // The engine asks again by itself: the tool starts afresh, the approval is used up.
    assert.match(await s.call('mail_send', r), /already used|may have been sent|not sent/i);
    assert.equal(g.sent.length, before_ + 1, 'mails sent after asking again');
    s.close();
  });

  test('an account added or removed shows at once, in the session that is open and in a new one', async () => {
    const s = await relay('mail');
    assert.doesNotMatch(await s.call('mail_list', {}), new RegExp(OUTLOOK));
    const v = await page('/api/one/mail/microsoft', { provider: 'outlook' });
    const back = new URL(await ms.approve(v.pending.url));
    assert.equal((await fetch(`${server.base}${back.pathname}${back.search}`)).status, 200);
    assert.match(await s.call('mail_list', {}), new RegExp(OUTLOOK), 'open session, added');
    const late = await relay('mail');
    assert.match(await late.call('mail_list', {}), new RegExp(OUTLOOK), 'new session, added');
    assert.ok((await late.tools()).includes('mail_send'));
    await page('/api/one/mail/remove', { id: 'outlook-1' });
    for (const x of [s, late]) assert.doesNotMatch(await x.call('mail_list', {}), new RegExp(OUTLOOK), 'removed');
    s.close();
    late.close();
  });
});
