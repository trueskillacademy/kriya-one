import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { turnRecorder } from '../../server/enginesteps.ts';
import { farmhouseLines } from './farmhouse-session.ts';
import { HW_TOKEN, hostWorker, SECRET_VALUE, type Extra, type Server } from './host-timeline-server.ts';

// WT3: engine workers for the host-timeline server (test/wt3-engines-server.test.ts, wt3-engines-browser.test.ts):
// the agent's own on Antigravity (its last turn, from before 0.4.15), Codex (two turns kept) and Pi (nothing to read);
// host workers on box on Codex (kept here), Antigravity (its last turn on the machine), Qwen Code (nothing), and
// another agent's Antigravity worker. Real sessions: test/fixtures/engines/README.md.

const FX = path.join(import.meta.dirname, 'engines');
export const fx = (f: string) => fs.readFileSync(path.join(FX, f), 'utf8');
export const lines = (f: string) => fx(f).split('\n').filter((l) => l.trim());
// The real agy-timeline-sample worker (professional, 7 Dec): created 09:18:53Z, finished 09:19:24Z (31 s).
export const AGY_START = '2026-12-07T09:18:53.000Z';
export const AGY_END = '2026-12-07T09:19:24.000Z';
export const LOCAL_SID = '41111111-2222-4333-8444-555555555555';
export const CDX_START = Date.parse('2026-12-07T09:31:44.000Z');
const own = (o: Record<string, unknown>) => ({
  task: 'Make the stats files.', approach: '', verification: '', model: '', effort: 'medium', tools: [], extraDirs: [], status: 'done', progress: [],
  result: { status: 'done', summary: 'Done', verification: '', outputs: [] }, pending: [], briefSent: true, nudges: 0, costUsd: null, finishedAt: '2026-12-07T09:40:00.000Z', ...o,
});
/** A turn as Kriya keeps it: the prompt, then each line one second after the last. */
function record(file: string, at: number, prompt: string, ls: string[]) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const r = turnRecorder(file, at, prompt);
  ls.forEach((l, i) => r.line(l, at + (i + 1) * 1000));
  r.end(0, at + (ls.length + 1) * 1000);
}


export const wt3Extra = (): Extra => ({
  sessions: {
    'w-wagy0001': { sessionId: 'x1', token: 'agy-worker-session-token-0001', configHash: null, turn: null, threadId: 'aced6f5b-7bbb-40d5-9c79-04f8178f3289' },
    'w-wlocal01': { sessionId: LOCAL_SID, token: 'local-worker-session-token-01', configHash: null, turn: null },
  },
  workers: [
    own({ id: 'wagy0001', name: 'agy-timeline-sample', harness: 'agy', folder: '/agent/master/workspaces/agy-timeline-sample', createdAt: AGY_START, finishedAt: AGY_END }),
    own({ id: 'wcdx0001', name: 'codex-stats', harness: 'codex', folder: '/work/stats-demo', createdAt: new Date(CDX_START - 30_000).toISOString(), finishedAt: null }),
    // ↑ created 30 s before its brief went out: its span runs from its first turn, not from that.
    own({ id: 'wlocal01', name: 'local-farmhouse', harness: 'local', model: 'qwen3-coder', folder: '/work/farmhouse', createdAt: AGY_START }),
    own({ id: 'wpi00001', name: 'pi-nothing', harness: 'pi', engine: 'inkling-mini', folder: '/work/pi', createdAt: AGY_START }),
  ],
  hostWorkers: [
    hostWorker({ id: 'hwcdx001', name: 'codex-on-box', harness: 'codex', sessionId: crypto.randomUUID(), createdAt: new Date(CDX_START).toISOString(), result: { status: 'done', summary: 'stats done', verification: '', outputs: [] } }),
    hostWorker({ id: 'hwagy001', name: 'agy-on-box', harness: 'agy', sessionId: crypto.randomUUID(), createdAt: AGY_START, finishedAt: AGY_END, result: { status: 'done', summary: 'agy done', verification: '', outputs: [] } }),
    hostWorker({ id: 'hwqwen01', name: 'qwen-on-box', harness: 'qwen', sessionId: crypto.randomUUID(), result: { status: 'done', summary: 'qwen done', verification: '', outputs: [] } }),
    hostWorker({ id: 'hwagyx01', name: 'agy-not-mine', harness: 'agy', agent: 'someoneelse', sessionId: crypto.randomUUID() }),
  ],
  before: (home, lp) => {
    const sess = (id: string) => path.join(home, 'state', 'sessions', `w-${id}`);
    // Claude Code on a local model: its session in its own Claude Code home (claude-local), as for Claude Code.
    const local = path.join(sess('wlocal01'), 'claude-local', 'projects', '-work-farmhouse', `${LOCAL_SID}.jsonl`);
    fs.mkdirSync(path.dirname(local), { recursive: true });
    fs.writeFileSync(local, farmhouseLines('/work/farmhouse', Date.parse(AGY_START)).join('\n') + '\n');
    // A worker from before 0.4.15: its last turn only (turn.jsonl, as Antigravity wrote it).
    fs.mkdirSync(sess('wagy0001'), { recursive: true });
    fs.writeFileSync(path.join(sess('wagy0001'), 'turn.jsonl'), fx('agy-timeline-sample.jsonl'));
    // Kept by Kriya: two turns, the brief carrying a secret value.
    record(path.join(sess('wcdx0001'), 'steps.jsonl'), CDX_START, `# Brief from the master assistant\n\nMake the stats files (key ${SECRET_VALUE}).`, lines('codex-run.jsonl'));
    record(path.join(sess('wcdx0001'), 'steps.jsonl'), CDX_START + 600_000, '[master] Again, in the sandbox.', lines('codex-sandbox.jsonl'));
    // A host worker's turns, kept on this side; its prompt carries its own MCP token.
    record(path.join(lp, 'host-workers', 'hwcdx001', 'steps.jsonl'), CDX_START, `# Brief from the master assistant\n\nYour token ${HW_TOKEN}; the key ${SECRET_VALUE}.`, lines('codex-run.jsonl'));
  },
});

/** What the fake machine has: hwagy001's (and the other agent's) last turn. */
export function wt3Box(s: Server) {
  s.box.turns.set('hwagy001', fx('agy-timeline-sample.jsonl'));
  s.box.turns.set('hwagyx01', fx('agy-timeline-sample.jsonl'));
}
