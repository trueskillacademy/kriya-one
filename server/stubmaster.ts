import { requestApproval } from './canvas.ts';
import { drain, inboxEvents, turnEvents, turnOrigin } from './inbox.ts';
import { store } from './store.ts';
import { guessKind } from './engineregistry.ts';
import { spawnWorker } from './workers.ts';
import { earlySay, splitSay } from './voice.ts';
import { isWatchdogItem, OK, settleTurn, startWatchdog, unwatch, watch } from './watchdog.ts';

// A stand-in master for tests and demos without Claude (UPA_NO_AGENTS=1 UPA_STUB_MASTER=1): it drains the inbox
// like the real loop, posts a progress note, answers spoken items with a SAY line, and asks for an approval when
// told to "approve" or "publish" something, hands over on "switch to <agent>", registers a watch on "watch <id>" and
// removes it on "unwatch <id>". Turn events fire exactly as for the real master. Like the real one (its CLAUDE.md,
// "Stay free for the user"), a build / research job ("build a dinosaur game") goes to a worker first, then a quick reply.

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let running = false;

export function stubReply(items: { from: string; text: string }[]): { text: string; approval?: string; watch?: string; unwatch?: string; delegate?: { name: string; task: string } } {
  // A watchdog check: all fine unless something is flagged (⚠).
  if (items.length && items.every(isWatchdogItem)) {
    const stuck = items.at(-1)!.text.split('\n').filter((l) => l.startsWith('- ⚠'));
    return { text: stuck.length ? `Watchdog: ${stuck.length} stuck, looked into it.\n\n${stuck.join('\n')}` : OK };
  }
  // Spoken: the user said it, or an automation they want to hear about on the phone (its notify: phone).
  const spoken = items.some((i) => i.from.includes('(spoken)') || /hear about this on the phone/.test(i.text));
  const decided = items.find((i) => i.from.startsWith('approval'));
  if (decided) {
    const ok = /APPROVED/.test(decided.text);
    const comment = decided.text.match(/\nComment: (.+)/)?.[1];
    return { text: `SAY: ${ok ? 'Approved, publishing it now.' : `Changes noted${comment ? `: ${comment}` : ''}.`}\n\n${decided.text}` };
  }
  const said = items.map((i) => i.text.trim()).join(' ');
  const unwatched = said.match(/\bunwatch ([\w.:-]+)/i)?.[1];
  if (unwatched) return { text: `SAY: ${unwatched} is done.\n\nThe stub master reports ${unwatched}.`, unwatch: unwatched };
  const watched = said.match(/\bwatch ([\w.:-]+)/i)?.[1];
  if (watched) return { text: `${spoken ? 'SAY: Started it, I will tell you when it is done.\n\n' : ''}Watching ${watched}.`, watch: watched };
  const job = said.match(/\b(?:build|make|create|write|code|develop|research)\b(?:\s+me)?\s+(?:an?\s+|the\s+)?([\w -]{0,40}?\b(?:app|game|script|website|site|report|tool|dashboard))\b/i);
  if (job) {
    const what = job[1]!.trim();
    const name = what.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'job';
    return { text: `${spoken ? `SAY: On it: a worker is building the ${what}. I will tell you when it is ready.\n\n` : ''}A worker ("${name}") is on the ${what} now; I will show it here when it is done.`, delegate: { name, task: said } };
  }
  if (/\b(approv|publish)/i.test(said)) {
    return { text: `${spoken ? 'SAY: I need your approval to publish the weekend post.\n\n' : ''}Waiting for your approval.`, approval: 'Publish the weekend post' };
  }
  const body = 'This is the stub master. The real assistant would answer here. It writes the details in the chat.';
  return { text: spoken ? `SAY: You said: ${said.slice(0, 200)}\n\n${body}` : body };
}

async function loop() {
  if (running) return;
  running = true;
  try {
    for (let first = true; store.state.inbox.length; first = false) {
      // Like the real master: an idle one starts its turn at once, inside the enqueue() that woke it (no await first).
      if (!first) await sleep(Number(process.env.UPA_STUB_DELAY_MS ?? 400));
      const items = drain();
      if (!items.length) break;
      turnEvents.emit('start', items);
      const r = stubReply(items);
      // The real master's notes come from its running turn, never in the tick it started in.
      await sleep(0);
      // Like the real master's watchdog turns: no progress note, and a WATCHDOG_OK reply posts nothing.
      if (!items.every(isWatchdogItem)) store.postChat('assistant', 'Looking into it.', { progress: true, ...turnOrigin() });
      await sleep(Number(process.env.UPA_STUB_DELAY_MS ?? 400));
      if (r.delegate) {
        try {
          spawnWorker({ name: r.delegate.name, task: r.delegate.task, kind: guessKind(r.delegate.task) });
        } catch (e) {
          store.postChat('event', `worker failed to start: ${(e as Error).message}`, { error: true });
        }
      }
      if (r.approval) requestApproval({ title: r.approval });
      if (r.watch) watch({ id: r.watch, what: `stub: ${r.watch}` });
      if (r.unwatch) {
        try {
          unwatch(r.unwatch);
        } catch {
          /* not watched */
        }
      }
      const settled = settleTurn(items, r.text);
      // Like the real master: the SAY line as soon as the "transcript" has it, then the end of the turn after
      // UPA_STUB_TAIL_MS (the real one's Stop hook and transcript catch-up take about a second).
      if (!settled.silent && earlySay(settled.text, { ...turnOrigin() })) await sleep(Number(process.env.UPA_STUB_TAIL_MS ?? 0));
      if (!settled.silent) {
        const { say, body } = splitSay(settled.text);
        store.postChat('assistant', body, { ...(say ? { say } : {}), ...turnOrigin(true) });
      }
      turnEvents.emit('end', { items, sent: true, ok: true, text: settled.text, ...(settled.silent ? { silent: true } : {}) });
    }
  } finally {
    running = false;
  }
}

export function startStubMaster() {
  inboxEvents.on('item', () => void loop());
  void loop();
  startWatchdog(() => running);
}
