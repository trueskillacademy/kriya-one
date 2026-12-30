import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { agentPorts, freePort, panelToken, tmpDir } from './harness.ts';
// @ts-ignore plain JS test helpers of the mail tool
import { startFakeGmail } from '../tools/mail/test/fake-gmail.mjs';
// @ts-ignore
import { OWNER, seed } from '../tools/mail/test/fixtures.mjs';

// MAIL1, the upgrade: the Gmail tool is the mail tool now. A home as 0.5.13 left it (UPA_TOOLS=gmail, an open Gmail app
// on the canvas, tool-data/gmail, a draft waiting for its approval, workers and automations that name "gmail") goes on
// working with nothing done by the user. A tool of the user's own called "mail" or "gmail" keeps its name.

const REPO = path.resolve(import.meta.dirname, '..');
const HOME = tmpDir('upa-mailup-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = `mailup-${Math.random().toString(36).slice(2)}`;
const PASSWORD = `fakeapppw${Math.random().toString(36).slice(2, 9)}`;
const CREATED = '2026-12-01T10:00:00.000Z';

const manifest = (slug: string) => JSON.stringify({ slug, name: `My ${slug}`, description: 'mine', mcp: { command: 'node', args: ['mcp.mjs'] }, app: { static: 'app' }, workers: true });
const userTool = (home: string, slug: string) => {
  const d = path.join(home, 'tools', slug);
  fs.mkdirSync(path.join(d, 'app'), { recursive: true });
  fs.writeFileSync(path.join(d, 'manifest.json'), manifest(slug));
};

describe('the old name, in the server', () => {
  let tools: typeof import('../server/tools.ts');
  let paths: typeof import('../server/config.ts').paths;
  let config: typeof import('../server/config.ts').config;
  before(async () => {
    process.env.UPA_HOME = tmpDir('upa-mailup-unit-');
    process.env.UPA_TOOLS = 'gmail,music-player';
    ({ paths, config } = await import('../server/config.ts'));
    tools = await import('../server/tools.ts');
    tools.loadTools();
  });

  test('UPA_TOOLS=gmail loads the mail tool, and "gmail" finds it', () => {
    assert.deepEqual(config.tools, ['gmail', 'music-player']);
    assert.deepEqual(tools.listTools().map((t) => t.slug).sort(), ['mail', 'music-player']);
    assert.equal(tools.getTool('gmail')?.slug, 'mail');
    assert.equal(tools.getTool('mail')?.source, 'builtin');
    assert.equal(tools.getTool('nope'), undefined);
  });

  test('a worker or an automation that names gmail gets the mail tool, once', () => {
    assert.deepEqual(tools.installedOf(['gmail', 'mail', 'music-player']), ['mail', 'music-player']);
    assert.deepEqual(Object.keys(tools.mcpServersFor('tok', ['gmail'], { workerFolder: '/w' })), ['mail']);
    assert.deepEqual(Object.keys(tools.mcpServersFor('tok', ['web-browser'])), []);
  });

  test('a saved default list of worker tools that names gmail shows and gives mail', async () => {
    const reg = await import('../server/engineregistry.ts');
    assert.ok(reg.BY_NAME_ONLY.includes('mail'));
    assert.deepEqual(reg.withNewNames({ research: ['gmail', 'music-player'] }), { research: ['mail', 'music-player'] });
  });

  test('its page keeps its rights under both names, and only as the built-in tool', async () => {
    const co = await import('../server/canvasorigin.ts');
    for (const slug of ['gmail', 'mail']) {
      assert.ok(co.allows({ kind: 'tool', slug, item: 'c1' }, '/api/mail/rows', 'POST'), slug);
      assert.ok(co.allows({ kind: 'tool', slug, item: 'c1' }, `/tools/${slug}/app/app.js`, 'GET'), slug);
    }
    userTool(paths.home, 'mail');
    tools.loadTools();
    try {
      // The user's own tool called "mail" keeps the name; the built-in one goes by its old name, with everything it had.
      assert.equal(tools.getTool('mail')?.source, 'user');
      assert.equal(tools.getTool('gmail')?.source, 'builtin');
      const e = tools.mcpServersFor('tok', ['gmail']).gmail as any;
      assert.equal(e.env.UPA_TOOL_SLUG, 'gmail');
      assert.match(e.args[0], /tools[\\/]mail[\\/]mcp\.mjs$/);
      // …and that tool's page does not get at the mailbox.
      assert.equal(co.allows({ kind: 'tool', slug: 'mail', item: 'c1' }, '/api/mail/rows', 'POST'), false);
      assert.ok(co.allows({ kind: 'tool', slug: 'gmail', item: 'c1' }, '/api/mail/rows', 'POST'));
      const setup = await import('../server/promptsetup.ts');
      const none = { machines: [], computer: [], phones: [], vault: 0, otp: false, mail: false, peers: [], cards: 0 };
      assert.equal(setup.toolApplies('mail', none), true, 'their own tool needs no mailbox');
      assert.equal(setup.toolApplies('gmail', none), false);
    } finally {
      fs.rmSync(path.join(paths.home, 'tools', 'mail'), { recursive: true });
    }
    // One they called "gmail" replaces the built-in one, as it did.
    userTool(paths.home, 'gmail');
    tools.loadTools();
    try {
      assert.deepEqual(tools.listTools().map((t) => [t.slug, t.source]).sort(), [['gmail', 'user'], ['music-player', 'builtin']]);
    } finally {
      fs.rmSync(path.join(paths.home, 'tools', 'gmail'), { recursive: true });
      tools.loadTools();
    }
  });

  test('the notes are still found under the old name', async () => {
    const { referenceFiles } = await import('../server/master.ts');
    const r = referenceFiles();
    assert.match(r['tools/mail.md']!, /mail_send/);
    assert.match(r['tools/gmail.md']!, /tools\/mail\.md/);
    assert.ok(r['tools/gmail.md']!.length < 200);
  });

  test('the OS view keeps where its icon and window were', async () => {
    const osdesk = await import('../server/osdesk.ts');
    const kept: Record<string, unknown> = { 'osdesk.json': { chosen: 'os', layout: { icons: { 'tool:gmail': [10, 20], 'tool:hum': [1, 2] }, fill: { 'tool:gmail': true } } } };
    osdesk.init({ read: (n) => (kept[n] ?? null) as any, write: (n, d) => void (kept[n] = d) });
    const l = osdesk.state().layout;
    assert.deepEqual(l.icons, { 'tool:mail': [10, 20], 'tool:hum': [1, 2] });
    assert.deepEqual(l.fill, { 'tool:mail': true });
  });
});

describe('a home of 0.5.13, end to end', () => {
  let g: any;
  let m: any;
  let server: ChildProcess;
  let client: Client;
  let out = '';
  let draft = '';
  const agent = async (verb: string, args: unknown) => (await (await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) })).json()) as any;
  const call = async (name: string, args: Record<string, unknown> = {}) => ((await client.callTool({ name, arguments: args })) as any).content[0].text as string;

  before(async () => {
    g = await startFakeGmail({ user: OWNER, password: PASSWORD });
    m = seed(g);
    draft = g.add({ from: OWNER, to: 'carol@partner.example.test', subject: 'Agenda', text: 'Hi Carol', labels: ['\\Draft'], flags: ['\\Draft', '\\Seen'] }).msgid;
    const item = { id: 'cold1', title: 'Gmail', kind: 'tool', tool: 'gmail', versions: [{ n: 1, createdAt: CREATED }], current: 1, state: { folder: 'Work', query: '', page: 1, selected: null, compose: null }, approvalId: null, createdAt: CREATED, updatedAt: CREATED, closed: false };
    const approval = { id: 'aold1', title: 'Send email: Agenda', details: `Draft ${draft}\nTo: carol@partner.example.test\nSubject: Agenda\n\nHi Carol`, itemId: null, version: null, status: 'pending', comment: null, createdAt: CREATED, decidedAt: null, outward: { action: 'mail.send', target: draft, recipients: ['carol@partner.example.test'] } };
    fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
    fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } }, canvas: { items: [item], focus: 'cold1' }, approvals: [approval] }));
    fs.mkdirSync(path.join(HOME, 'tool-data', 'gmail'), { recursive: true });
    fs.writeFileSync(path.join(HOME, 'tool-data', 'gmail', 'app.json'), JSON.stringify({ item_id: 'cold1' }));
    fs.writeFileSync(path.join(HOME, 'tool-data', 'gmail', 'headers.json'), JSON.stringify({ [m.lunch.msgid]: { from: 'Bob Builder', subject: 'Lunch tomorrow?', date: CREATED } }));
    server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
      env: {
        ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-mailup-${PORT}`, UPA_TOOLS: 'gmail',
        UPA_IMAP_HOST: '127.0.0.1', UPA_IMAP_PORT: String(g.imapPort), UPA_IMAP_TLS: '0', UPA_SMTP_HOST: '127.0.0.1', UPA_SMTP_PORT: String(g.smtpPort), UPA_SMTP_TLS: '0',
        UPA_IMAP_USER: OWNER, UPA_IMAP_PASSWORD: PASSWORD,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    server.stdout!.on('data', (d) => (out += d));
    server.stderr!.on('data', (d) => (out += d));
    await new Promise<void>((resolve, reject) => {
      const t = setInterval(() => out.includes('upa: http') && (clearInterval(t), resolve()), 50);
      server.on('exit', (c) => (clearInterval(t), reject(new Error(`server exited ${c}: ${out}`))));
    });
    const dir = path.join(REPO, 'tools', 'mail');
    client = new Client({ name: 'mailup', version: '1.0.0' });
    await client.connect(new StdioClientTransport({ command: 'node', args: [path.join(dir, 'mcp.mjs')], cwd: dir, env: { PATH: process.env.PATH!, UPA_API: BASE, UPA_TOKEN: TOKEN, UPA_HOME: HOME }, stderr: 'pipe' }));
  });
  after(async () => {
    await client?.close().catch(() => {});
    server?.kill();
    spawnSync('tmux', ['-L', `upa-mailup-${PORT}`, 'kill-server']);
    g?.close();
  });

  test('the open Gmail app is the same item, served at both addresses', async () => {
    const st = (await (await fetch(`${BASE}/api/state`)).json()) as any;
    const it = st.canvas.items.find((i: any) => i.id === 'cold1');
    assert.equal(it.tool, 'mail');
    assert.equal(it.url, '/tools/mail/app/?item=cold1');
    for (const p of ['gmail', 'mail']) assert.equal((await fetch(`${BASE}/tools/${p}/app/mail.js`)).status, 200, p);
    assert.match(await call('mail_show'), /canvas item cold1\): Work/);
    assert.match(await call('mail_show', { folder: 'inbox' }), /canvas item cold1/);
    assert.equal((await agent('canvas_get_state', { tool: 'gmail' })).id, 'cold1');
    assert.equal((await agent('canvas_get_state', { tool: 'mail' })).id, 'cold1');
  });

  test('the headers it remembered are there, the old folder is left as it was', async () => {
    assert.match(await call('mail_act', { ids: [m.lunch.msgid], action: 'star' }), /starred: 1 \("Lunch tomorrow\?"\)/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(HOME, 'tool-data', 'gmail', 'app.json'), 'utf8')).item_id, 'cold1');
    assert.ok(fs.existsSync(path.join(HOME, 'tool-data', 'mail', 'headers.json')));
  });

  test('ids, results and the approval text of the one Gmail account are what they were: no account to name', async () => {
    const t = await call('mail_list');
    assert.match(t, /^Inbox: page 1 of 2/);
    assert.match(t, new RegExp(`^${m.lunch.msgid} \\| Bob Builder`, 'm'));
    const d = await call('mail_draft', { to: 'dana@corp.example.test', subject: 'One', body: 'x', show: false });
    assert.match(d, /request_approval\(\{"title":"Send email: One","details":"Draft \d+\\nTo: dana@corp\.example\.test\\nSubject: One\\n\\nx","action":"mail\.send","target":"\d+","recipients":\["dana@corp\.example\.test"\]\}\)/);
  });

  test('an approval that was open before the upgrade still sends its draft, once', async () => {
    assert.match(await call('mail_send', { draft_id: draft, approval_id: 'aold1' }), /"pending", not approved/);
    const r = await fetch(`${BASE}/api/approvals/aold1`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-upa-panel': await panelToken(BASE) }, body: JSON.stringify({ decision: 'approve' }) });
    assert.equal(r.status, 200);
    assert.match(await call('mail_send', { draft_id: draft, approval_id: 'aold1' }), /^Sent "Agenda" to carol@partner\.example\.test/);
    assert.equal(g.sent.length, 1);
    assert.match(await call('mail_send', { draft_id: draft, approval_id: 'aold1' }), /already used/);
    assert.equal(g.sent.length, 1);
  });
});
