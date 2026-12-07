import { getHostWorker, hostWorkersEnabled, hostWorkerTranscript } from './hostworkers.ts';
import { store } from './store.ts';
import { readSecrets } from './tools.ts';
import * as workers from './workers.ts';
import { summarize, timelineText, type Step, type Timeline } from './workertimeline.ts';
import { pageOfLines, redactor } from './workertranscript.ts';

// 0.4.15 (JAIL3e): the Transcript and "How it was done" for host workers too. A worker id that is this agent's own
// worker goes to workers.ts as before; a host worker's session comes from its machine (server/hosts/hostworkers.ts
// transcript(): Kriya Host's worker.transcript, kept on this side once read) and goes through the same redaction
// (workertranscript.ts redactor) and the same summariser (workertimeline.ts summarize), unchanged. A task job (no AI
// session) gets a short timeline of what is recorded: started, its script, its exit, the end of its output, finished.
// A machine whose Kriya Host predates the call says so: "Update Kriya Host on <machine> to see this".

type TxOpts = { offset?: number; limit?: number; only?: 'all' | 'tools' | 'problems'; full?: boolean };
type HostRead = {
  id: string;
  kind: 'claude' | 'task' | 'engine';
  machine: string;
  lines: string[];
  source: 'live' | 'cache' | 'local' | null;
  note?: string;
  outdated?: boolean;
  task?: { script: string; createdAt: string; finishedAt: string | null; status: string; output: string | null; exit: string | null };
};
export type HostInfo = { machine: string; source: HostRead['source']; outdated?: true };

const redactNow = () => redactor([...Object.values(readSecrets()), ...Object.values(store.state.sessions).map((r) => r.token)]);

/** This agent's own worker (by id or name)? Else the id is a host worker's. */
function own(id: string) {
  try {
    workers.getWorker(id);
    return true;
  } catch {
    return false;
  }
}

async function hostRead(id: string): Promise<{ v: any; t: HostRead }> {
  if (!hostWorkersEnabled()) throw new workers.WorkerError(`no worker ${id}`);
  const [v, t] = await Promise.all([getHostWorker(id), hostWorkerTranscript(id) as Promise<HostRead>]);
  return { v, t };
}

const hostOf = (t: HostRead): HostInfo => ({ machine: t.machine, source: t.source, ...(t.outdated ? { outdated: true as const } : {}) });

/** worker_transcript / the panel's Transcript, for this agent's workers and its host workers. */
export async function anyWorkerTranscript(id: string, o: TxOpts = {}) {
  if (own(id)) return workers.workerTranscript(id, o);
  const { v, t } = await hostRead(id);
  const redact = redactNow();
  const harness = t.kind === 'task' ? 'task' : v.harness ?? 'claude';
  if (t.kind !== 'claude') {
    const note = t.kind === 'task' ? 'A task job runs a script, not an AI session: "How it was done" shows its script, exit and output.' : redact(t.note ?? '');
    return { worker: v.name, harness, file: null, total: 0, offset: 0, next: null, counts: { tools: 0, results: 0, denied: 0, errors: 0 }, entries: [], note, host: hostOf(t) };
  }
  const page = pageOfLines(t.lines, null, { ...o, redact });
  const note = t.note ?? (t.lines.length ? undefined : page.note);
  return { worker: v.name, harness, ...page, note, host: hostOf(t) };
}

/** A task job's timeline: what is recorded about it (no AI session to summarise). */
function taskSummary(t: HostRead, redact: (s: string) => string): Pick<Timeline, 'steps' | 'phases' | 'counts' | 'first' | 'last' | 'tokens'> {
  const k = t.task!;
  const ended = !!k.finishedAt;
  const ok = ended && /^exit code 0$|^done$/.test(k.exit ?? '');
  const out = k.output ? redact(k.output).split('\n').slice(-40).join('\n').trim() : '';
  const steps: Step[] = [
    {
      n: 0, kind: 'run', cat: 'commands', label: `Ran its script on ${t.machine}`, ts: k.createdAt, end: k.finishedAt, phase: null, gapS: 0,
      status: !ended ? 'running' : ok ? 'ok' : 'failed', ...(ended && !ok && k.exit ? { reason: k.exit } : {}),
      detail: { command: redact(k.script), ...(out ? { excerpt: out } : {}) },
    },
  ];
  if (ended) steps.push({ n: 1, kind: 'finish', cat: 'other', label: k.exit ? `Ended: ${k.exit}` : 'Ended', ts: k.finishedAt, end: k.finishedAt, status: ok ? 'ok' : 'failed', phase: null, gapS: 0 });
  return {
    steps,
    phases: [],
    counts: { toolCalls: 0, filesRead: 0, filesWritten: 0, commands: 1, pages: 0, screenshots: 0, denied: 0, failed: ended && !ok ? 1 : 0 },
    first: k.createdAt,
    last: k.finishedAt,
    tokens: null,
  };
}

/** worker_timeline / "How it was done", for this agent's workers and its host workers. */
export async function anyWorkerTimeline(id: string): Promise<Timeline & { id: string; folder: string; host?: HostInfo; text?: string }> {
  if (own(id)) return workers.workerTimeline(id);
  const { v, t } = await hostRead(id);
  const redact = redactNow();
  const s = t.kind === 'task' ? taskSummary(t, redact) : summarize(t.lines, { folder: v.folder, redact });
  // WT3: from its first step (the turn's start) to when it finished, else its last step; "now" only while it runs.
  const start = s.first ?? v.createdAt;
  const end = v.finishedAt ?? (v.result || ['done', 'failed', 'blocked', 'stalled', 'stopped'].includes(v.status) ? s.last : new Date().toISOString());
  const note =
    t.kind === 'engine' ? redact(t.note ?? '')
    : t.note ? t.note
    : t.kind === 'claude' && !t.lines.length ? 'No steps yet: the worker hasn’t started its first turn.' : undefined;
  const view: Timeline & { id: string; folder: string; host: HostInfo } = {
    ...s,
    // WT3: started when the worker was, when its session doesn't say.
    first: s.first ?? v.createdAt ?? null,
    id: v.id,
    folder: v.folder,
    title: v.name,
    task: redact(t.kind === 'task' ? (v.task || `Task job: ${t.task?.script.split('\n')[0] ?? ''}`) : v.task ?? ''),
    engine: [v.harnessLabel, t.kind === 'claude' && v.model ? v.model : null, t.kind === 'claude' && v.effort ? `effort ${v.effort}` : null, `on ${t.machine}`].filter(Boolean).join(' · '),
    status: v.status,
    result: v.result ? { status: v.result.status, summary: redact(v.result.summary ?? '') } : null,
    durationS: start && end ? Math.max(0, (Date.parse(end) - Date.parse(start)) / 1000) : null,
    costUsd: v.costUsd ?? null,
    ...(s.tokens ? {} : v.tokens ? { tokens: { input: v.tokens.input_tokens ?? 0, output: v.tokens.output_tokens ?? 0 } } : {}),
    ...(note ? { note } : {}),
    host: hostOf(t),
  };
  // The compact text the master's verbs read (and the page's "Copy as text", WT1b).
  return { ...view, text: timelineText(view) };
}
