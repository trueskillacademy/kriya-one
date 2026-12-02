import { AgyParser, agyEffortArg, promptLine, renderEvents as agyRender, turnOutcome as agyOutcome } from '../agyproto.ts';
import { followTurn, renderEvents as codexRender, turnOutcome as codexOutcome, type TurnSource } from '../codexproto.ts';
import { agyFiles } from './agyhost.ts';
import { codexFiles, type CodexHostWorker, type HostTurn } from './codexhost.ts';

// Codex and Antigravity host workers on a machine joined with Kriya Host (Kriya One 0.4.7, N10). The same turns as on
// the launchpad's own host (codexhost.ts, agyhost.ts): the same files (codexFiles / agyFiles, its MCP server being
// Kriya's address as that machine reaches it), the same prompt, the same reading of the events (codexproto.ts
// followTurn, turnOutcome). Only where it runs differs: the machine's kriya-host (host/engine.go) writes the files into
// the job's state folder, links its own sign-in in, and runs one turn in its job supervisor (`engine`); this follows it
// over the connection (`enginestate`: turn.jsonl from an offset, turn.exit, turn.err) and stops it with `jobkill`.
// hostworkers.ts drives it like the other host workers: the pump, the MCP verbs, the relays, the folder copies.

export type Engine = 'codex' | 'agy';

export interface JoinedEngineIO {
  id: string; // the machine
  label: string; // its name, for messages
  folder: string; // the job folder there
  reportUrl: string; // Kriya's /hw/mcp as the machine reaches it
  call: <T = any>(op: string, args: Record<string, unknown>, timeoutMs?: number) => Promise<T>;
  stopped: () => boolean;
  save: (fn: () => void) => void;
  // The turn's usage, for the worker's view (status.json on the launchpad's host).
  status: (s: Record<string, unknown>) => void;
  timeoutMs: number;
  pollMs?: number;
}

const NAME: Record<Engine, string> = { codex: 'Codex', agy: 'Antigravity' };

/** The sign-in hint for an engine that stopped being signed in on that machine. */
export const notSignedInOn = (e: Engine, label: string) =>
  e === 'codex' ? `Codex is not signed in on ${label}: its owner runs \`codex login\` there, then message_host_worker continues it` : `Antigravity is not signed in on ${label}: its owner runs \`agy\` there and signs in, then message_host_worker continues it`;

type State = { exists: boolean; running: boolean; size: number; offset: number; chunk: string; exit: string | null; stderr: string };

/** One turn on the machine; `prompt === null` follows the turn in flight again after a restart of Kriya. */
export async function runJoinedEngineTurn(engine: Engine, w: CodexHostWorker, prompt: string | null, io: JoinedEngineIO): Promise<HostTurn> {
  let sent = false;
  let running = true;
  try {
    let sentAt: number;
    if (prompt === null && w.turn) {
      sentAt = w.turn.sentAt;
      sent = true;
    } else {
      if (prompt === null) return { ok: false, sent, text: '', reason: 'error', error: 'no turn to resume' };
      const files = engine === 'codex' ? codexFiles({ ...w, extraDirs: [] }, io.reportUrl).map((f) => ({ name: `codex/${f.name}`, content: f.content })) : agyFiles(w, io.reportUrl).map((f) => ({ name: `agy/.gemini/${f.name}`, content: f.content }));
      const open = w.allow.includes('delete-outside-folder');
      sentAt = Date.now();
      io.save(() => (w.turn = { sentAt }));
      try {
        await io.call(
          'engine',
          {
            job: w.id,
            engine,
            folder: io.folder,
            prompt: engine === 'agy' ? promptLine(prompt) : prompt,
            threadId: w.threadId ?? '',
            // Codex reads its model and effort from config.toml; agy takes them as flags.
            ...(engine === 'agy' ? { model: w.model || '', effort: agyEffortArg(w.model, w.effort) ?? '', sandbox: !open } : {}),
            token: w.token,
            files,
          },
          60_000,
        );
      } catch (e) {
        // Not installed or not signed in there, the folder refused, the machine offline: never reached the engine.
        // The machine's own words ("<id>: why"), said as on that machine.
        const said = (e as Error).message;
        const why = said.startsWith(`${io.id}: `) ? said.slice(io.id.length + 2) : said;
        return { ok: false, sent: false, text: '', reason: 'error', error: why.includes(NAME[engine]) ? `${io.label}: ${why}` : `${NAME[engine]} on ${io.label}: ${why}` };
      }
      sent = true;
    }
    const source: TurnSource = async (offset) => {
      const st = await io.call<State>('enginestate', { job: w.id, offset }).catch(() => null);
      if (!st) return null;
      running = st.running;
      return { chunk: Buffer.from(st.chunk ?? '', 'base64'), offset: st.offset ?? 0, exit: st.exit ?? null, stderr: st.stderr ?? '' };
    };
    const f = await followTurn({
      dir: '',
      source,
      // Offline (the last look failed): unknown, so still alive; it is over only when the machine says so.
      alive: async () => running,
      cancelled: io.stopped,
      deadline: sentAt + io.timeoutMs,
      kill: () => io.call('jobkill', { job: w.id }).catch(() => null),
      pollMs: io.pollMs ?? 1500,
      ...(engine === 'agy' ? { parser: new AgyParser() } : {}),
    });
    if (f.parser.threadId && f.parser.threadId !== w.threadId) io.save(() => (w.threadId = f.parser.threadId));
    const usage = f.parser.usage;
    const model = w.model || `${NAME[engine]} default`;
    io.status({ harness: engine, session_id: w.threadId ?? undefined, model: { id: model, display_name: model }, ...(usage ? { usage } : {}) });
    if (io.stopped()) return { ok: false, sent, text: '', reason: 'stopped' };
    const o = engine === 'agy' ? agyOutcome(f as Parameters<typeof agyOutcome>[0], notSignedInOn(engine, io.label)) : codexOutcome(f, notSignedInOn(engine, io.label));
    const reason: HostTurn['reason'] = o.ok ? 'done' : o.kind === 'exited' || o.kind === 'timeout' ? o.kind : o.kind === 'cancelled' ? 'stopped' : 'error';
    return { ok: o.ok, sent: sent && o.reached, text: o.text, reason, ...(o.error ? { error: o.error } : {}) };
  } catch (e) {
    return { ok: false, sent, text: '', reason: 'error', error: (e as Error).message };
  }
}

/** The last turn's events as lines (get_host_worker screen), read from the machine. */
export async function joinedEngineScreen(engine: Engine, job: string, call: JoinedEngineIO['call'], lines = 60) {
  const st = await call<State>('enginestate', { job, tail: 256 * 1024 }).catch((e: Error) => ({ chunk: '', stderr: `(${e.message})` }) as Partial<State>);
  const text = Buffer.from(st.chunk ?? '', 'base64').toString('utf8');
  // A tail starts mid-line: the first (partial) line is dropped unless it is the file's start.
  const all = text.split('\n');
  const events = ((st.offset ?? 0) > 0 ? all.slice(1) : all).filter(Boolean);
  const err = String(st.stderr ?? '').trim();
  const render = engine === 'agy' ? agyRender : codexRender;
  return [render(events), err && `[stderr]\n${err.split('\n').slice(-20).join('\n')}`].filter(Boolean).join('\n').split('\n').slice(-lines).join('\n');
}
