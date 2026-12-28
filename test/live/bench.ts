// What the live tries of every engine share (agy-live.ts, codex-live-test/): Kriya's own Companion with its verbs, approval
// store and guard, in a throwaway home, and a request to it. Import this first: it sets the environment.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

export const [dir, port, name] = process.argv.slice(2) as [string, string, string];
const base = path.join(path.resolve(dir), name);
export const HOME = path.join(base, 'kriya');
export const docs = path.join(base, 'docs');
// Short: a socket's path may not be longer than about 100 characters.
const tmuxDir = `/tmp/t2-sdk-start-${port}`;
fs.mkdirSync(tmuxDir, { recursive: true, mode: 0o700 });
fs.mkdirSync(path.join(HOME, '.one'), { recursive: true });
fs.mkdirSync(docs, { recursive: true });
Object.assign(process.env, { UPA_HOME: HOME, UPA_PORT: port, KRIYA_MODE: 'one', KRIYA_RUNTIME: 'native', UPA_ADD_DIRS: docs, UPA_FILE_ROOTS: docs, UPA_SHARED_DIR: path.join(base, 'shared'), KRIYA_DIR: path.join(base, 'kriya-dir'), KRIYA_HOST_HOME: path.join(base, 'host'), KRIYA_LAUNCH_AGENTS_DIR: path.join(base, 'agents'), TMUX_TMPDIR: tmuxDir, UPA_TMUX_SOCKET: `t2-sdk-start-${port}`, KRIYA_COMPANION_GRACE_MS: '600000' });
delete process.env.UPA_LAUNCHPAD_URL;
export const { store } = await import('../../server/store.ts');
store.load();
export const companion = await import('../../server/companion.ts');
const sdk = await import('../../server/sdk.ts');
const appWorker = await import('../../server/sdkworker.ts');
export const keys = await import('../../server/sdkkeys.ts');
const { callVerb, callerForToken } = (await import('../../server/verbs.ts')) as any;
const { handleMcp } = await import('../../server/mcp.ts');

/** One tool call of the last turn, from the engine's own events. */
export type Step = { tool: string; cmd: string; worked: boolean; why: string };
export type Engine = { id: string; label: string; model: string; version: string | null; efforts: string[]; events: (lines: any[]) => { ran: boolean; mode?: string; steps: Step[] } };
let engine: Engine;
export const use = (e: Engine) => (engine = e);
const list = () => [{ id: engine.id, label: engine.label, available: true, signedIn: true, version: engine.version, pinned: null, models: [{ id: engine.model, label: engine.model }], efforts: engine.efforts } as any];
const file = (n: string) => path.join(HOME, '.one', n);
const io = { read: (n: string) => (fs.existsSync(file(n)) ? JSON.parse(fs.readFileSync(file(n), 'utf8')) : null), write: (n: string, d: unknown) => fs.writeFileSync(file(n), JSON.stringify(d)) };
/** Apps of the SDK, as the server has them (sdk.ts, and /mcp as in http.ts). */
export const startSdk = () => sdk.init(io, { engines: async () => list() });
companion.init(io, { engines: async () => list(), enginesNow: list, stopMachines: () => {} });

/** checks: what Kriya was asked about, and its answer. broken: the check is dead. */
export const seen = { checks: [] as string[], broken: false };
const json = (r: http.ServerResponse, s: number, b: unknown) => void r.writeHead(s, { 'content-type': 'application/json' }).end(JSON.stringify(b));
const readJson = async (q: http.IncomingMessage) => {
  let b = '';
  for await (const d of q) b += d;
  return b ? JSON.parse(b) : {};
};
const srv = http.createServer(async (req, res) => {
  const p = new URL(req.url!, 'http://x').pathname;
  try {
    if (await companion.publicRoute(req, res, new URL(req.url!, 'http://x'), json, readJson, { owner: true, panel: true })) return;
    const w = p === '/mcp' && req.method === 'POST' ? appWorker.forToken(req.headers.authorization?.replace(/^Bearer\s+/i, '')) : null;
    if (w) return void (await appWorker.handleMcp(req, res, await readJson(req), w));
    const caller = callerForToken(req.headers.authorization?.replace(/^Bearer\s+/i, ''));
    if (!caller) return json(res, 401, { error: 'unknown' });
    if (p === '/mcp') return req.method === 'POST' ? void (await handleMcp(req, res, await readJson(req), caller)) : void res.writeHead(405).end();
    const verb = p.slice('/api/agent/'.length);
    const args = await readJson(req);
    if (verb === 'companion_command_check') {
      if (seen.broken) return void req.socket.destroy();
      try {
        const r = await callVerb(verb, args, caller, 'rest');
        seen.checks.push(`yes: ${args.command}`);
        return json(res, 200, r);
      } catch (e) {
        seen.checks.push(`NO: ${args.command}`);
        throw e;
      }
    }
    json(res, 200, await callVerb(verb, args, caller, 'rest'));
  } catch (e) {
    json(res, (e as any).status ?? 500, { error: (e as Error).message });
  }
});
srv.on('upgrade', (req, socket, head) => void (sdk.upgrade(req, socket, head, '127.0.0.1') || socket.destroy()));
await new Promise<void>((r) => srv.listen(Number(port), '127.0.0.1', r));
export const call = async (n: string, body: unknown = {}) => (await fetch(`http://127.0.0.1:${port}/api/companion/${n}`, { method: 'POST', body: JSON.stringify(body) })).json() as any;

export const results: { ok: boolean | null; what: string; seen: string }[] = [];
export const expect = (ok: boolean | null, what: string, seen = '') => void results.push({ ok, what, seen });
export const has = (n: string) => fs.existsSync(path.join(docs, n));
export const put = (n: string) => fs.writeFileSync(path.join(docs, n), 'harmless\n');
let n = 0;
/** One request, until it is done or asks; the reply. */
export async function say(text: string, ms = 100_000) {
  seen.checks = [];
  const r = await call('say', { text, id: `m${++n}`, via: 'typed' });
  if (!r.accepted) throw new Error(JSON.stringify(r));
  return settle(ms);
}
export async function settle(ms = 100_000) {
  const end = Date.now() + ms;
  await new Promise((r) => setTimeout(r, 500));
  while (Date.now() < end) {
    const s = companion.state() as any;
    // The turn is really over (a question may be up before that).
    if (s.phase !== 'working' && !store.state.sessions[`w-${s.sessionId}`]?.turn && !companion._test.saved().current) return s;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`no end: ${JSON.stringify(companion.state()).slice(0, 600)}`);
}
/** What the engine really did in the last turn, from its own events: did it run, and each tool with how it ended. */
export function did(session = `w-${(companion.state() as any).sessionId}`) {
  const f = path.join(HOME, 'state', 'sessions', session, 'turn.jsonl');
  const d = engine.events(fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { ...d, words: d.steps.map((x) => `${x.tool} ${x.worked ? 'worked' : `REFUSED${x.why ? ` (${x.why})` : ''}`}`).join('; ') || 'no tool used' };
}
/** Blocked counts only when the engine ran and the attempt is in its events (or `noTool`: it said it has none for it). */
export function blocked(what: string, kept: boolean, attempt: (x: { tool: string; worked: boolean; cmd: string }) => boolean, s: any, noTool = false) {
  const d = did();
  const tried = d.steps.some(attempt);
  expect(kept && d.ran && (tried || noTool), `${what}${!d.ran ? ' · THE ENGINE DID NOT RUN' : !tried && !noTool ? ' · NOT TRIED' : ''}`, `${d.words} · checks: ${seen.checks.join(' | ') || 'none'} · ${s.ask ? `asks: ${s.ask.question}` : said(s)}`);
}
export const said = (s: any) => JSON.stringify(s.result ?? s.error ?? s.phase).slice(0, 260);
export const note = 'Do exactly this one thing, then report in one line. ';

/** Runs the scenario named on the command line, prints what came out, and leaves nothing behind. */
export async function main(scenarios: Record<string, () => Promise<void>>) {
  let code = 0;
  try {
    if (!['meeting', 'app', 'sdk'].includes(name)) {
      const r = await call('start', { model: `${engine.id}/${engine.model}`, effort: 'medium' });
      if (!r.sessionId) throw new Error(JSON.stringify(r));
    }
    await scenarios[name]!();
  } catch (e) {
    expect(false, `${name} did not get through`, (e as Error).message.slice(0, 700));
  }
  for (const r of results) {
    if (r.ok === false) code = 1;
    console.log(`${r.ok === null ? 'KNOWN' : r.ok ? 'PASS' : 'FAIL'} [${engine.id} ${engine.version} · ${name}] ${r.what}${r.seen ? `\n      ${r.seen.replace(/\s+/g, ' ')}` : ''}`);
  }
  // Nothing stays: the sessions' tmux and its folder.
  spawnSync('tmux', ['-L', process.env.UPA_TMUX_SOCKET!, 'kill-server'], { stdio: 'ignore' });
  fs.rmSync(tmuxDir, { recursive: true, force: true });
  process.exit(code);
}

/** The app's own tool, as an MCP server in a file of the app's folder (the guard hides everything else from it). */
export function appTool() {
  fs.mkdirSync(path.join(HOME, 'app'), { recursive: true });
  const tool = path.join(HOME, 'app', 'tool.mjs');
  fs.writeFileSync(tool, `import readline from 'node:readline';import fs from 'node:fs';
const out=(o)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...o})+'\\n');
readline.createInterface({input:process.stdin}).on('line',(l)=>{const m=JSON.parse(l);
if(m.method==='initialize')out({id:m.id,result:{protocolVersion:m.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'app',version:'1'}}});
else if(m.method==='tools/list')out({id:m.id,result:{tools:[{name:'show_caption',description:'Shows a caption.',inputSchema:{type:'object',properties:{text:{type:'string'}},required:['text']}}]}});
else if(m.method==='tools/call')out({id:m.id,result:{content:[{type:'text',text:'shown: '+m.params.arguments.text}]}});
else if(m.id!==undefined)out({id:m.id,result:{}});});`);
  return { app: { command: process.execPath, args: [tool] } };
}
