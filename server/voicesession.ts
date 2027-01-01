import * as activityLog from './activitylog.ts';
import type http from 'node:http';
import type { Duplex } from 'node:stream';
import { bus, type ChatMessage, type UpaEvent } from './bus.ts';
import * as canvas from './canvas.ts';
import { config } from './config.ts';
import { deviceForToken } from './devices.ts';
import { setLive } from './onephones.ts';
import { MAX_ATTACHMENTS, resolveAttachments, withFiles, type Attachment } from './files.ts';
import { DEFAULT_WINDOW_MS, enqueue, inboxEvents, noteActivity, origin, runningAsker, setLiveCheck, setOriginWindow, turnClass, turnEvents, type TurnEnd } from './inbox.ts';
import { classifyReply, NO_APP_ERROR, setActionTarget, type ActionResult, type PhoneAction } from './phoneaction.ts';
import { interruptMaster } from './master.ts';
import { store, type Approval, type InboxItem } from './store.ts';
import { claimUpdates, clearUpdates, pendingUpdates, releaseUpdates, updateEvents, type Update } from './updates.ts';
import { pcmToWav, speakable, splitSay, transcribe, tts, ttsParts } from './voice.ts';
import { claimTake } from './takes.ts';
import { body as readBody, env, ApiError, send as sendJson } from './apiutil.ts';
import { z } from 'zod';
import { acceptUpgrade, refuseUpgrade, WsError, type WsSocket } from './ws.ts';
import { pendingUnheard, takeUnheard, unheardCount, unheardEvents } from './unheard.ts';
import { cueLine, isFocused, setFocus } from './voicefocus.ts';

// The headless voice session (docs/voice-session.md): GET /api/voice/session upgrades to a WebSocket. A phone app
// streams what the user says, the server transcribes it, puts it in the master's inbox as "(spoken)", waits for that
// turn's reply and streams the SAY line back as audio, sentence by sentence, plus progress notes and approvals.

export const PROTOCOL = 1;
/**
 * A take's limits, from UPA_VOICE_MAX_TAKE_S (20 minutes by default). Clients stop and send there themselves (the
 * hello and listening messages say when); the server stops a take a few seconds later, and sends it, if they don't.
 * Bytes: the PCM at its rate for that long (38 MB at 16 kHz), compressed formats 20 KB a second. Over it, the take
 * so far is sent too: never dropped.
 */
export function takeLimits(maxTakeS: number, format: string, rate: number) {
  const bytes = format === 'pcm16' || format === 'wav' ? Math.ceil((maxTakeS + 10) * rate * 2) + 1024 : Math.max(8 * 1024 * 1024, maxTakeS * 20_000);
  return { listenMs: (maxTakeS + 3) * 1000, bytes };
}
/** How long play_update holds its claim on the updates it speaks (released sooner when done or cut short). */
const SESSION_CLAIM_MS = 15 * 60_000;
const FORMATS: Record<string, string> = { webm: 'audio/webm', ogg: 'audio/ogg', wav: 'audio/wav', pcm16: 'audio/wav' };

export type Auth = { kind: 'device'; id: string; name: string } | { kind: 'cookie' };

export { pcmToWav };

/** What gets spoken for a final reply: the SAY line (plus a short summary of the rest when asked), else the reply. */
export function spokenReply(text: string, summary = false): { say: string; summary: string | null } {
  const { say, body } = splitSay(text);
  if (!say) return { say: ttsParts(text).slice(0, 3).join(' '), summary: null };
  if (!summary || body.trim() === say.trim()) return { say, summary: null };
  // The first sentences of the rest, up to ~240 characters.
  const rest = ttsParts(body);
  let out = '';
  for (const p of rest.join(' ').split(/(?<=[.!?…])\s+/)) {
    if (out && out.length + p.length > 240) break;
    out = out ? `${out} ${p}` : p;
  }
  return { say, summary: out.slice(0, 300) || null };
}

export const approvalPrompt = (title: string, hint: string) => `Approve ${speakable(title).replace(/[.?!]+$/, '')}? ${hint}`.trim();

type Out = { kind: 'say' | 'reply_part' | 'approval'; text: string; meta: Record<string, unknown> };

interface Options {
  replyFormat: 'opus' | 'mp3';
  voice?: string;
  summary: boolean;
  approvalHint: string;
  // Item 78 (docs/voice-focus.md): `speak_others` speaks other agents' replies right away (default off); `cue` says
  // "<Agent> has a reply for you" when another agent holds one (default on), else `chime` asks the app for its chime.
  speakOthers: boolean;
  cue: boolean;
  chime: boolean;
}

let nextSession = 1;

/** How long the phone has to answer an action (a permission dialog comes first, it answers "permission" at once). */
export const ACTION_TIMEOUT_MS = Number(process.env.UPA_ACTION_TIMEOUT_MS ?? 30_000);
/** A confirm sheet or choice list waits this long for a spoken answer. */
const DECISION_MS = 5 * 60_000;
const STATUSES = new Set(['done', 'confirm', 'choose', 'permission', 'cancelled', 'failed', 'unsupported']);

type PendingAction = { id: string; action: PhoneAction; state: 'sent' | 'confirm' | 'choose' | 'permission'; choices: string[]; at: number; resolve: ((r: ActionResult) => void) | null; timer: NodeJS.Timeout | null };

export class VoiceSession {
  readonly id = `vs${nextSession++}`;
  private ws: WsSocket;
  private auth: Auth;
  private opts: Options = { replyFormat: 'opus', summary: false, approvalHint: 'Say or press approve, or request changes.', speakOthers: false, cue: true, chime: true };
  // Recording
  private rec: { turn: string; format: string; rate: number; chunks: Buffer[]; size: number; max: number; timer: NodeJS.Timeout; attachments: Attachment[]; answer?: { id: string; decision: 'approve' | 'changes' }; take?: string } | null = null;
  private turnSeq = 0;
  // Inbox items this session waits on, with the turn id they belong to.
  private awaiting = new Map<string, string>();
  private activeTurn: string | null = null; // a master turn carrying one of our items is running
  private follow = false;
  // Speaking: a sequential queue; `gen` bumps on barge-in/cancel so stale audio is dropped.
  private gen = 0;
  private speech = new AbortController(); // aborted with each gen bump: stale TTS leaves Magpie's queue
  private queue: Promise<void> = Promise.resolve();
  private pendingApprovals: Approval[] = [];
  private handoff: unknown = null;
  private lastReply: { turn: string; texts: string[] } | null = null;
  private playingIds: string[] = []; // the updates play_update claimed and is speaking: released if it's cut short
  private outSeq = 0;
  private listeners: [import('node:events').EventEmitter, string, (...a: any[]) => void][] = [];
  // Item 81: the phone actions this app runs (its config's `actions`; null: an app without them), and those in flight.
  actionCaps: string[] | null = null;
  lastActive = 0;
  private actions = new Map<string, PendingAction>();

  constructor(ws: WsSocket, auth: Auth) {
    this.ws = ws;
    this.auth = auth;
    // What this session queues (takes, typed text, answers) is ours: its replies aren't read aloud by panels.
    ws.on('text', (t) => void origin.run(`voice:${this.id}`, () => this.onText(t)).catch((e) => this.error('internal', (e as Error).message)));
    ws.on('binary', (b) => this.onAudio(b));
    ws.on('close', () => this.dispose());
    this.listen(turnEvents, 'start', (items: InboxItem[]) => this.onTurnStart(items));
    this.listen(turnEvents, 'join', (items: InboxItem[]) => items.forEach((i) => this.joined(i)));
    this.listen(turnEvents, 'back', (items: InboxItem[]) => this.ours(items).forEach((i) => this.send({ type: 'thinking', turn: this.awaiting.get(i.id)!, state: 'queued' })));
    this.listen(turnEvents, 'end', (e: TurnEnd) => void this.onTurnEnd(e));
    this.listen(bus, 'event', (e: UpaEvent) => this.onBus(e));
    this.listen(updateEvents, 'update', (u: Update) => this.send(updateEvent(u)));
    this.listen(updateEvents, 'cleared', (ids: string[]) => this.send({ type: 'update_cleared', ids }));
    sessions.add(this);
    this.lastActive = Date.now();
    this.send({
      type: 'hello',
      protocol: PROTOCOL,
      session: this.id,
      agent: { id: config.agentId || null, name: config.agentName || null },
      device: auth.kind === 'device' ? { id: auth.id, name: auth.name } : null,
      approvals: pendingApprovals().map((a) => ({ id: a.id, title: a.title })),
      formats: Object.keys(FORMATS),
      features: ['updates', 'reply_window', 'max_take', 'unheard'],
      unheard: unheardCount(),
      reply_window: DEFAULT_WINDOW_MS / 1000,
      max_take_s: config.voiceMaxTakeS,
    });
    // Updates made while this device was away (or not yet acked): the old ones (stale) to list, not to notify.
    for (const u of pendingUpdates()) this.send({ ...updateEvent(u), queued: true, stale: u.stale });
    // Item 78: connecting is switching to this agent: what it held is spoken here (after the app's config, if any).
    this.listen(unheardEvents, 'added', () => this.playUnheard());
    setTimeout(() => this.playUnheard(), 250).unref?.();
  }

  private get origin() {
    return `voice:${this.id}`;
  }

  private listen(em: import('node:events').EventEmitter, ev: string, fn: (...a: any[]) => void) {
    em.on(ev, fn);
    this.listeners.push([em, ev, fn]);
  }

  private dispose() {
    for (const [em, ev, fn] of this.listeners) em.off(ev, fn);
    this.listeners = [];
    if (this.rec) clearTimeout(this.rec.timer);
    this.rec = null;
    this.releasePlaying();
    this.gen++;
    this.speech.abort();
    for (const p of this.actions.values()) this.settle(p, { ok: false, status: 'failed', code: 'disconnected', message: 'the app disconnected' });
    this.actions.clear();
    sessions.delete(this);
    setOriginWindow(this.origin, null);
  }

  private send(msg: Record<string, unknown>) {
    this.ws.send(msg);
  }

  private error(code: string, message: string, turn?: string | null) {
    this.send({ type: 'error', code, message, ...(turn ? { turn } : {}) });
  }

  private get state() {
    if (this.rec) return 'listening';
    if (this.awaiting.size) return 'thinking';
    return 'idle';
  }

  // ---- client messages ----

  private async onText(raw: string) {
    let m: any;
    try {
      m = JSON.parse(raw);
    } catch {
      return this.error('bad_message', 'messages are JSON');
    }
    switch (m?.type) {
      case 'config':
        return this.configure(m);
      case 'start':
        return this.start(m);
      case 'stop':
        return this.stop(m.turn, undefined, m.attachments);
      case 'cancel':
        return this.cancel(m.interrupt === true);
      case 'text': {
        const turn = this.newTurn();
        return this.submit(String(m.text ?? '').trim(), turn, null, this.attachments(m.attachments, [], turn), typeof m.take === 'string' ? m.take : undefined);
      }
      case 'answer':
        return this.answer(m);
      case 'repeat':
        return this.repeat();
      case 'follow':
        return this.startFollow();
      case 'update_ack':
        return void clearUpdates(updateIds(m) ?? []);
      case 'play_update':
        return this.playUpdates(updateIds(m));
      case 'ping':
        return this.send({ type: 'pong', t: m.t ?? null, state: this.state });
      case 'action_result':
        return this.onActionResult(m);
      default:
        return this.error('bad_message', `unknown message type ${String(m?.type)}`);
    }
  }

  private configure(m: any) {
    if (m.reply_format === 'opus' || m.reply_format === 'mp3') this.opts.replyFormat = m.reply_format;
    if (typeof m.voice === 'string') this.opts.voice = m.voice || undefined;
    if (typeof m.summary === 'boolean') this.opts.summary = m.summary;
    if (typeof m.approval_hint === 'string') this.opts.approvalHint = m.approval_hint.slice(0, 200);
    if (typeof m.speak_others === 'boolean') {
      this.opts.speakOthers = m.speak_others;
      if (m.speak_others) setFocus(this.origin, true);
    }
    if (typeof m.cue === 'boolean') this.opts.cue = m.cue;
    if (typeof m.chime === 'boolean') this.opts.chime = m.chime;
    if (Array.isArray(m.actions)) this.actionCaps = m.actions.filter((a: unknown) => typeof a === 'string').slice(0, 50);
    if (m.reply_window === null) setOriginWindow(this.origin, null);
    else if (typeof m.reply_window === 'number' && m.reply_window >= 0) setOriginWindow(this.origin, Math.min(m.reply_window, 3600) * 1000);
  }

  private newTurn() {
    return `t${++this.turnSeq}`;
  }

  /** Give back the claim on updates that were cut short, so a panel (or a later Play) can play them. */
  private releasePlaying() {
    if (this.playingIds.length) releaseUpdates(this.playingIds, this.origin);
    this.playingIds = [];
  }

  /** Stop whatever is being spoken (barge-in, cancel). */
  private hush(reason: string) {
    this.releasePlaying();
    this.gen++;
    this.speech.abort();
    this.speech = new AbortController();
    this.queue = Promise.resolve();
    this.send({ type: 'hush', reason });
  }

  private start(m: any) {
    this.configure(m);
    const format = String(m.format ?? 'pcm16');
    if (!FORMATS[format]) return this.error('bad_format', `format is one of ${Object.keys(FORMATS).join(', ')}`);
    const rate = Number(m.rate ?? 16000);
    if (format === 'pcm16' && ![8000, 16000, 22050, 24000, 44100, 48000].includes(rate)) return this.error('bad_format', 'rate is 16000 or 48000 (or 8000, 22050, 24000, 44100)');
    let answer: { id: string; decision: 'approve' | 'changes' } | undefined;
    if (m.answer) {
      if (m.answer.decision !== 'approve' && m.answer.decision !== 'changes') return this.error('bad_message', 'answer.decision is approve or changes');
      answer = { id: String(m.answer.id ?? ''), decision: m.answer.decision };
    }
    // Barge-in: a new start stops the reply being spoken (the earlier turn's reply stays in the chat).
    this.hush('barge-in');
    noteActivity(this.origin);
    this.lastActive = Date.now();
    if (this.rec) clearTimeout(this.rec.timer);
    this.autoStopped = null;
    const turn = this.newTurn();
    const limits = takeLimits(config.voiceMaxTakeS, format, rate);
    const timer = setTimeout(() => void this.stop(null, 'max_length'), limits.listenMs);
    this.rec = { turn, format, rate, chunks: [], size: 0, max: limits.bytes, timer, attachments: this.attachments(m.attachments, [], turn), answer, ...(typeof m.take === 'string' ? { take: m.take } : {}) };
    this.send({ type: 'listening', turn, max_take_s: config.voiceMaxTakeS });
  }

  private onAudio(b: Buffer) {
    const r = this.rec;
    if (!r) return;
    if (r.size + b.length > r.max) {
      // As long as a take can be: what came so far is sent, the rest is ignored (the client stops on "transcribing").
      r.chunks.push(b.subarray(0, Math.max(0, r.max - r.size)));
      r.size = r.max;
      return void this.stop(null, 'max_length');
    }
    r.size += b.length;
    r.chunks.push(b);
  }

  /**
   * Files sent with a take or a text (`[{id} | {path}, name]`): added to `to`, up to MAX_ATTACHMENTS. Unknown ones are
   * left out, with an `attachment` error; the take goes on.
   */
  private attachments(list: unknown, to: Attachment[], turn: string): Attachment[] {
    if (list === undefined) return to;
    const { attachments, dropped } = resolveAttachments(list);
    const out = [...to];
    let lost = dropped;
    for (const a of attachments) {
      if (out.some((x) => x.path === a.path)) continue;
      if (out.length < MAX_ATTACHMENTS) out.push(a);
      else lost++;
    }
    if (lost) this.error('attachment', `${lost} attachment${lost === 1 ? ' was' : 's were'} not found (or over ${MAX_ATTACHMENTS}) and left out`, turn);
    return out;
  }

  /** The take is over: transcribe it and queue the text. `auto`: the server stopped it at the take limit. */
  private async stop(turn?: unknown, auto?: 'max_length', attachments?: unknown) {
    const r = this.rec;
    // The client's stop for a take the server already stopped at its limit: nothing to do.
    if (!r && this.autoStopped && (typeof turn !== 'string' || turn === this.autoStopped)) return void (this.autoStopped = null);
    if (!r) return this.error('not_listening', 'stop without start');
    clearTimeout(r.timer);
    this.rec = null;
    // Files added during the take come with its stop.
    const files = this.attachments(attachments, r.attachments, r.turn);
    if (auto) this.autoStopped = r.turn;
    let audio: Buffer = Buffer.concat(r.chunks);
    if (r.format === 'pcm16') audio = pcmToWav(audio, r.rate);
    this.send({ type: 'transcribing', turn: r.turn, bytes: audio.length, ...(auto ? { reason: auto } : {}) });
    if (audio.length < 1000) {
      // Files with no words: sent on their own, like a chat message with only attachments.
      if (files.length && !r.answer) return this.submit('', r.turn, null, files, r.take);
      this.error('no_speech', "I didn't hear anything.", r.turn);
      return this.send({ type: 'done', turn: r.turn });
    }
    let text: string;
    try {
      // A long take in pieces: each finished piece says so, so the phone knows the server is still on it.
      text = (await transcribe(audio, FORMATS[r.format]!, { onProgress: (done, total) => this.send({ type: 'transcribing', turn: r.turn, bytes: audio.length, part: done, parts: total }) })).text;
    } catch (e) {
      this.error('asr', (e as Error).message, r.turn);
      return this.send({ type: 'done', turn: r.turn });
    }
    // A newer start or a cancel while transcribing: this take is dropped.
    if (this.rec || this.cancelledTurn === r.turn) return;
    await this.submit(text, r.turn, r.answer ?? null, files, r.take);
  }

  private cancelledTurn: string | null = null;
  private autoStopped: string | null = null;

  private cancel(interrupt: boolean) {
    // While listening a cancel drops the take only: earlier turns still answer, and what the client holds for after the
    // take (it doesn't play the agent over a recording) plays then.
    if (this.rec) {
      const r = this.rec;
      clearTimeout(r.timer);
      this.rec = null;
      this.cancelledTurn = r.turn;
      this.send({ type: 'cancelled', turn: r.turn });
      return this.send({ type: 'done', turn: r.turn });
    }
    const turn = [...this.awaiting.values()].at(-1) ?? null;
    this.cancelledTurn = `t${this.turnSeq}`;
    this.awaiting.clear();
    this.pendingApprovals = [];
    this.hush('cancel');
    if (interrupt && this.activeTurn) void interruptMaster();
    this.activeTurn = null;
    this.send({ type: 'cancelled', turn });
    this.send({ type: 'done', turn });
  }

  /**
   * A transcript (or typed text) enters the inbox, with its attachments listed like /api/chat does; an answer take
   * decides the approval with it as the comment (attachments aren't part of an answer).
   */
  private async submit(text: string, turn: string, answer: { id: string; decision: 'approve' | 'changes' } | null, attachments: Attachment[] = [], take?: string) {
    if (answer) return this.decide(turn, answer.id, answer.decision, text || null);
    if (!text && !attachments.length) {
      this.error('no_speech', "I didn't catch that.", turn);
      return this.send({ type: 'done', turn });
    }
    this.lastActive = Date.now();
    if (!attachments.length && this.decideAction(text, turn)) return;
    // A take (its optional `take` id from start / text) is accepted once, by one agent (takes.ts).
    const claim = await claimTake(take);
    if (!claim.ok) {
      this.error('duplicate_take', `This take was already delivered${claim.agent ? ` to ${claim.agent}` : ''}.`, turn);
      return this.send({ type: 'done', turn });
    }
    const device = this.auth.kind === 'device' ? this.auth.name : null;
    const msg = store.postChat('user', text, { voice: true, ...(device ? { device } : {}), ...(attachments.length ? { attachments } : {}) });
    const item = enqueue('you (spoken)', withFiles(text, attachments), { chat: msg.id });
    void activityLog.note(null).catch(() => {}); // screen time for the break reminders (activitylog.ts)
    this.awaiting.set(item.id, turn);
    this.send({ type: 'transcript', turn, text, chat_id: msg.id, inbox_id: item.id, ...(attachments.length ? { attachments: attachments.map((a) => ({ name: a.name, path: a.path })) } : {}) });
    this.send({ type: 'thinking', turn, state: 'queued' });
    this.startedAlready(item);
  }

  /**
   * An idle master starts its turn inside the enqueue() that woke it, before the item was in [awaiting]: that turn's
   * start (and its "working", and the progress notes) would be missed. Caught up here.
   */
  private startedAlready(item: InboxItem) {
    if (!current.items?.some((i) => i.id === item.id)) return;
    if (this.ours(current.items).length > 1) this.joined(item);
    else this.onTurnStart(current.items);
  }

  /** A message of this session went into the running turn (sendnow.ts): it is worked on now. */
  private joined(item: InboxItem) {
    const turn = this.awaiting.get(item.id);
    if (!turn) return;
    this.activeTurn = turn;
    this.send({ type: 'thinking', turn, state: 'working' });
  }

  private answer(m: any) {
    if (m.decision !== 'approve' && m.decision !== 'changes') return this.error('bad_message', 'decision is approve or changes');
    this.hush('answer');
    noteActivity(this.origin);
    return this.decide(this.newTurn(), String(m.id ?? ''), m.decision, typeof m.comment === 'string' ? m.comment : null);
  }

  private decide(turn: string, id: string, decision: 'approve' | 'changes', comment: string | null) {
    // decide() queues "[approval (spoken)] …" for the master; catch that item to wait for its turn.
    let item: InboxItem | null = null;
    const grab = (i: InboxItem) => (item ??= i);
    inboxEvents.on('item', grab);
    try {
      canvas.decide(id, decision, comment, true);
    } catch (e) {
      this.error('approval', (e as Error).message, turn);
      return this.send({ type: 'done', turn });
    } finally {
      inboxEvents.off('item', grab);
    }
    this.pendingApprovals = this.pendingApprovals.filter((a) => a.id !== id);
    this.send({ type: 'answered', turn, id, decision, comment });
    const it = item as InboxItem | null;
    if (it) {
      this.awaiting.set(it.id, turn);
      this.send({ type: 'thinking', turn, state: 'queued' });
      this.startedAlready(it);
    } else this.send({ type: 'done', turn });
  }

  private repeat() {
    if (!this.lastReply) return this.error('nothing', 'there is no reply to repeat yet');
    this.hush('repeat');
    const { turn, texts } = this.lastReply;
    this.speakParts(turn, texts, 'repeat');
    this.enqueueOut(this.gen, async () => this.send({ type: 'done', turn }));
  }

  /**
   * After a handoff the app reconnects here and asks to follow: speak the turn that answers the spoken handoff. It
   * may be running already, or even be over (the source agent's turn ends after the delivery), so look at those first.
   */
  private startFollow() {
    const spoken = (items: InboxItem[]) => items.some((i) => i.from.includes('(spoken)'));
    if (current.items && spoken(current.items)) {
      const turn = this.newTurn();
      for (const i of current.items) this.awaiting.set(i.id, turn);
      this.activeTurn = turn;
      this.send({ type: 'following', turn });
      return this.send({ type: 'thinking', turn, state: 'working' });
    }
    const last = current.last;
    if (last && Date.now() - last.at < 90_000 && spoken(last.end.items) && last.end.items.some((i) => i.from.startsWith('handoff'))) {
      current.last = null; // spoken once
      const turn = this.newTurn();
      for (const i of last.end.items) this.awaiting.set(i.id, turn);
      this.send({ type: 'following', turn });
      return void this.onTurnEnd(last.end);
    }
    this.follow = true;
    this.send({ type: 'following' });
  }

  // ---- the master's turns ----

  private ours(items: InboxItem[]) {
    return items.filter((i) => this.awaiting.has(i.id));
  }

  private onTurnStart(items: InboxItem[]) {
    const mine = this.ours(items);
    const followed = this.follow && !mine.length && items.some((i) => i.from.includes('(spoken)'));
    if (!mine.length && !followed) return;
    const turn = mine.length ? this.awaiting.get(mine[0]!.id)! : this.newTurn();
    this.activeTurn = turn;
    if (followed) {
      this.follow = false;
      for (const i of items) this.awaiting.set(i.id, turn);
    }
    this.send({ type: 'thinking', turn, state: 'working' });
  }

  private async onTurnEnd(e: TurnEnd) {
    const mine = this.ours(e.items);
    if (!mine.length) return this.adopt(e);
    const turn = this.awaiting.get(mine[0]!.id)!;
    this.activeTurn = null;
    // Never reached Claude: the items are back in the inbox and come again in a later turn.
    if (!e.sent) return this.send({ type: 'thinking', turn, state: 'queued' });
    // One reply for all that was said: the other turns are over with it.
    const also = new Set(mine.map((i) => this.awaiting.get(i.id)!).filter((t) => t !== turn));
    for (const i of mine) this.awaiting.delete(i.id);
    const gen = this.gen;
    if (!e.ok || !e.text.trim()) {
      const why = e.ok ? 'The assistant finished without a reply.' : e.reason === 'cancelled' ? 'The turn was interrupted.' : `The turn ended early: ${e.reason ?? 'error'}.`;
      this.error('turn', why, turn);
      this.speakParts(turn, [why], 'reply');
    } else if (turnClass(e.items).held) {
      // Item 78: the user switched this phone to another agent while this turn ran. Not spoken: held (unheard.ts)
      // and spoken when a device switches back here. The text still comes, for the app's transcript.
      const { say, summary } = spokenReply(e.text, this.opts.summary);
      this.send({ type: 'reply', turn, say, summary, text: splitSay(e.text).body, held: turnClass(e.items).held });
    } else {
      const { say, summary } = spokenReply(e.text, this.opts.summary);
      const { body } = splitSay(e.text);
      this.send({ type: 'reply', turn, say, summary, text: body });
      const texts = [...ttsParts(say), ...(summary ? ttsParts(summary) : [])];
      this.lastReply = { turn, texts };
      this.speakParts(turn, texts, 'reply');
    }
    // Approvals asked for in that turn, then where the user was handed over to.
    const approvals = this.pendingApprovals.splice(0);
    for (const a of approvals) this.speakApproval(turn, a);
    const handoff = this.handoff;
    this.handoff = null;
    this.enqueueOut(gen, async () => {
      if (handoff) this.send({ type: 'handoff', turn, ...(handoff as object) });
      for (const t of [turn, ...also]) this.send({ type: 'done', turn: t });
    });
  }

  /**
   * A turn this session didn't queue but that is part of its conversation: it ended within the window of the user's
   * last activity, which was here (a worker finished while the user was talking on the phone). Spoken like a reply.
   */
  private adopt(e: TurnEnd) {
    if (!e.sent || !e.ok || e.silent || !e.text.trim() || !turnClass(e.items).origin?.includes(this.origin)) return;
    if (turnClass(e.items).held) return; // item 78: held for whichever device switches here
    if (e.items.some((i) => i.origin === this.origin)) return; // ours, but cancelled
    // Waiting for their own reply: theirs first. Recording: sent anyway, the client holds it until the take is over.
    if (this.awaiting.size) return;
    const turn = this.newTurn();
    const { say, summary } = spokenReply(e.text, this.opts.summary);
    this.send({ type: 'reply', turn, say, summary, text: splitSay(e.text).body, unasked: true });
    const texts = [...ttsParts(say), ...(summary ? ttsParts(summary) : [])];
    this.lastReply = { turn, texts };
    this.speakParts(turn, texts, 'reply');
    this.enqueueOut(this.gen, async () => this.send({ type: 'done', turn }));
  }

  /**
   * Speak updates (all pending when no ids), oldest first, then ack them: Play on the notification, a long press, or
   * the app's foreground auto-play. They're claimed first (the same claim as a focused panel's): ids a panel is
   * playing, or already played and acked, are `skipped`, so exactly one device plays each update.
   */
  private playUpdates(ids: string[] | null) {
    const all = pendingUpdates();
    const asked = ids ? all.filter((u) => ids.includes(u.id)) : all;
    noteActivity(this.origin);
    const claim = () => claimUpdates(asked.map((u) => u.id), this.origin, Date.now(), SESSION_CLAIM_MS);
    let mine = claim();
    const skipped = (ids ?? asked.map((u) => u.id)).filter((id) => !mine.includes(id));
    if (mine.length) {
      this.hush('play'); // gives back what was playing before, so claim again
      mine = claim();
    }
    const list = asked.filter((u) => mine.includes(u.id));
    if (!list.length) return this.send({ type: 'error', code: 'nothing', message: skipped.length ? 'those updates are being played on another device, or were played already' : 'there are no updates to play', ...(skipped.length ? { skipped } : {}) });
    this.playingIds = mine;
    const turn = this.newTurn();
    const gen = this.gen;
    this.send({ type: 'playing', turn, ids: list.map((u) => u.id), ...(skipped.length ? { skipped } : {}) });
    const texts: string[] = [];
    for (const u of list) {
      const parts = ttsParts(u.text);
      texts.push(...parts);
      parts.forEach((t, i) => this.speak(turn, 'reply_part', t, { part: i, parts: parts.length, update: u.id }));
      for (const a of u.approvals) {
        const now = store.state.approvals.find((x) => x.id === a.id);
        if (now?.status === 'pending') this.speakApproval(turn, now);
      }
    }
    this.lastReply = { turn, texts };
    this.enqueueOut(gen, async () => {
      this.playingIds = [];
      clearUpdates(list.map((u) => u.id));
      this.send({ type: 'done', turn });
    });
  }

  /**
   * Item 78: this phone has this agent in focus (it connected here, or nothing moved it away): speak what was held,
   * oldest first, as reply parts with `unheard: <id>`, then `done`. The take marks them heard by this device, so no
   * other device says them again. Not while recording or waiting for a reply of its own: the next chance takes them.
   */
  playUnheard() {
    if (!this.ws.isOpen || !isFocused(this.origin) || this.rec || this.awaiting.size || !pendingUnheard().length) return;
    const device = this.auth.kind === 'device' ? this.auth.name || this.auth.id : this.origin;
    const list = takeUnheard(this.origin, device);
    if (!list.length) return;
    const turn = this.newTurn();
    this.send({ type: 'unheard', turn, ids: list.map((u) => u.id), count: list.length });
    const texts: string[] = [];
    for (const u of list) {
      const parts = ttsParts(u.text);
      texts.push(...parts);
      parts.forEach((t, i) => this.speak(turn, 'reply_part', t, { part: i, parts: parts.length, unheard: u.id }));
    }
    this.lastReply = { turn, texts };
    this.enqueueOut(this.gen, async () => this.send({ type: 'done', turn }));
  }

  /**
   * Item 78: another agent of this user holds a reply (the launchpad, POST /api/inbound/unheard). A phone that has
   * this agent in focus hears the cue "<Agent> has a reply for you" (no content), or gets `chime: true` for its own
   * chime; `elsewhere` either way, for a badge.
   */
  heldElsewhere(agent: { id: string; name: string }, count: number, deviceIds: string[] | null) {
    if (this.auth.kind !== 'device' || (deviceIds && !deviceIds.includes(this.auth.id)) || !isFocused(this.origin)) return false;
    const cue = this.opts.cue ? cueLine(agent.name) : null;
    this.send({ type: 'elsewhere', agent, count, cue, chime: !cue && this.opts.chime });
    if (cue && !this.rec) {
      const turn = this.newTurn();
      this.speak(turn, 'say', cue, { cue: true, agent });
    }
    return true;
  }

  /**
   * The user put another agent on screen in the launchpad (POST /api/inbound/switched): a phone of theirs talking to
   * this agent moves there, with the same `handoff` event as after a handoff (`switched: true`), so the app reconnects
   * to the agent on screen and a take never lands on an agent in the background (item 54). A take or turn of this
   * connection that is under way finishes here first.
   */
  switchedTo(agent: { id: string; name: string; url: string | null }, deviceIds: string[]) {
    if (this.auth.kind !== 'device' || !deviceIds.includes(this.auth.id)) return false;
    // Item 78: this agent is no longer the one in focus on that phone; what it says from now on waits (unheard.ts).
    if (!this.opts.speakOthers) setFocus(this.origin, false);
    const handoff = { agent, spoken: false, switched: true };
    if (this.activeTurn || this.rec) this.handoff = handoff;
    else this.send({ type: 'handoff', ...handoff });
    return true;
  }

  private onBus(e: UpaEvent) {
    // The user was handed over to another agent and the launchpad switched their screen: this connection follows. In
    // this connection's turn it's sent after the reply (onTurnEnd); otherwise (the panel, another device) right away.
    if (e.type === 'chat') {
      const m = e.message as ChatMessage;
      if (m.role === 'event' && m.meta?.kind === 'handoff-out') {
        const h = m.meta.handoff as { target?: { id: string; name: string; url: string | null }; spoken?: boolean; switch?: boolean } | undefined;
        if (h?.target && h.switch !== false) {
          if (!this.opts.speakOthers) setFocus(this.origin, false); // item 78: the user went to the target
          const handoff = { agent: h.target, spoken: h.spoken === true };
          if (this.activeTurn) this.handoff = handoff;
          else this.send({ type: 'handoff', ...handoff });
        }
      }
    }
    if (!this.activeTurn) {
      // A new approval while nothing is running (e.g. asked by a worker's result turn we don't follow): announce it
      // without audio so the app can show or speak it on request.
      if (e.type === 'approval') {
        const a = e.approval as Approval;
        if (a.status === 'pending') this.send({ type: 'approval_pending', id: a.id, title: a.title });
      }
      return;
    }
    const turn = this.activeTurn;
    if (e.type === 'chat') {
      const m = e.message as ChatMessage;
      // Progress notes only while this agent is in focus here (item 78).
      if (m.role === 'assistant' && m.meta?.progress && m.text.trim() && isFocused(this.origin)) this.speak(turn, 'say', m.text, { turn });
    } else if (e.type === 'approval') {
      const a = e.approval as Approval;
      if (a.status === 'pending' && !this.pendingApprovals.some((x) => x.id === a.id)) this.pendingApprovals.push(a);
    }
  }

  // ---- speaking ----

  private enqueueOut(gen: number, job: () => Promise<void>) {
    this.queue = this.queue.then(() => (gen === this.gen && this.ws.isOpen ? job() : undefined)).catch(() => {});
  }

  /** Send one JSON event followed by its audio as one binary message. */
  private sendAudio(msg: Record<string, unknown>, audio: { audio: Buffer; type: string }) {
    this.send({ ...msg, seq: ++this.outSeq, audio: { mime: audio.type, bytes: audio.audio.length } });
    this.ws.send(audio.audio);
  }

  /** voice.ts keeps Magpie to a couple of requests at once (every session and the panel) and retries what's worth it. */
  private synth(text: string) {
    return tts(text, this.opts.voice, { format: this.opts.replyFormat, signal: this.speech.signal });
  }

  private speak(turn: string, kind: Out['kind'], text: string, meta: Record<string, unknown>) {
    const gen = this.gen;
    const audio = this.synth(text).catch((e: Error) => e);
    this.enqueueOut(gen, async () => {
      const a = await audio;
      if (gen !== this.gen) return;
      if (a instanceof Error) return this.error('tts', a.message, turn);
      this.sendAudio({ type: kind, turn, text, ...meta }, a);
    });
  }

  /** Reply parts: all asked for at once (they queue for the TTS slots in order), sent in order. */
  private speakParts(turn: string, texts: string[], kind: 'reply' | 'repeat') {
    texts.forEach((t, i) => this.speak(turn, 'reply_part', t, { part: i, parts: texts.length, ...(kind === 'repeat' ? { repeat: true } : {}) }));
  }

  private speakApproval(turn: string, a: Approval) {
    this.speak(turn, 'approval', approvalPrompt(a.title, this.opts.approvalHint), { id: a.id, title: a.title });
  }

  // ---- item 81: phone actions (phoneaction.ts, docs/PHONE-ACTIONS.md) ----

  /** Close it (Kriya One: its phone was revoked). */
  kick(code: number, reason: string) {
    this.ws.close(code, reason);
  }

  /** The device this session is for (id and name), or null for a panel's cookie session. */
  get device() {
    return this.auth.kind === 'device' ? { id: this.auth.id, name: this.auth.name } : null;
  }

  get originId() {
    return this.origin;
  }

  get open() {
    return this.ws.isOpen;
  }

  /** Send an action to the app; its first answer (done, confirm, choose, permission, …), or a timeout. */
  sendAction(action: PhoneAction): Promise<ActionResult> {
    if (this.actionCaps && !this.actionCaps.includes(action.action)) return Promise.resolve({ ok: false, status: 'unsupported', code: 'unsupported', message: `this app can't do ${action.action} (it can: ${this.actionCaps.join(', ') || 'nothing'})` });
    const id = `pa_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    return new Promise((resolve) => {
      const p: PendingAction = { id, action, state: 'sent', choices: [], at: Date.now(), resolve, timer: null };
      p.timer = setTimeout(() => {
        this.settle(p, { ok: false, status: 'failed', code: 'timeout', message: "the phone didn't answer (is the app open and connected?)" });
        this.actions.delete(id);
      }, ACTION_TIMEOUT_MS);
      p.timer.unref?.();
      this.actions.set(id, p);
      this.send({ type: 'action', id, action: action.action, params: action.params, confirm: action.confirm });
    });
  }

  private settle(p: PendingAction, r: ActionResult) {
    if (p.timer) clearTimeout(p.timer);
    p.timer = null;
    const resolve = p.resolve;
    p.resolve = null;
    resolve?.(r);
    return !!resolve;
  }

  /** The app's answer to an action: the verb's result the first time, later ones (after a confirm) spoken here. */
  private onActionResult(m: any) {
    const p = this.actions.get(String(m.id ?? ''));
    if (!p) return this.error('bad_message', `no action ${String(m.id)}`);
    const status = STATUSES.has(m.status) ? (m.status as ActionResult['status']) : 'failed';
    const str = (v: unknown, n: number) => (typeof v === 'string' && v ? v.slice(0, n) : undefined);
    const r: ActionResult = { ok: status !== 'failed' && status !== 'unsupported', status };
    const say = str(m.say, 300);
    const message = str(m.message, 500);
    if (say) r.say = say;
    if (message) r.message = message;
    if (status === 'choose') r.choices = (Array.isArray(m.choices) ? m.choices : []).filter((c: unknown) => typeof c === 'string').slice(0, 10).map((c: string) => c.slice(0, 120));
    if (status === 'confirm' || status === 'choose' || status === 'permission') Object.assign(p, { state: status, choices: r.choices ?? [], at: Date.now() });
    else this.actions.delete(p.id);
    if (this.settle(p, r)) return;
    // Later: the user confirmed (tap or voice), chose, granted, or cancelled on the phone.
    store.postChat('event', `Phone (${p.action.action}): ${say ?? message ?? status}`, { kind: 'phone-action', action: p.action.action, status, ...(this.device ? { device: this.device.name } : {}) });
    if (say && m.quiet !== true) {
      // Its own turn: the app's idle check waits for that turn's done (as after a repeat).
      const turn = `action-${p.id}`;
      this.speak(turn, 'say', say, { action: p.id });
      this.enqueueOut(this.gen, async () => this.send({ type: 'done', turn }));
    }
  }

  /** A short spoken "yes" / "no" / "the second one" to the confirm sheet or choice list on the phone: decided here. */
  private decideAction(text: string, turn: string): boolean {
    const now = Date.now();
    const p = [...this.actions.values()].filter((a) => (a.state === 'confirm' || a.state === 'choose') && now - a.at < DECISION_MS).at(-1);
    if (!p) return false;
    const c = classifyReply(text, p.state === 'choose' ? p.choices : []);
    if (c.kind === 'other') return false;
    const decision = c.kind === 'choose' ? { decision: 'choose', choice: c.index } : { decision: c.kind };
    const device = this.device?.name;
    const msg = store.postChat('user', text, { voice: true, ...(device ? { device } : {}) });
    this.send({ type: 'transcript', turn, text, chat_id: msg.id, action: p.id });
    this.send({ type: 'action_decision', turn, id: p.id, ...decision });
    if (c.kind === 'cancel') this.actions.delete(p.id);
    else p.state = 'sent';
    this.send({ type: 'done', turn });
    return true;
  }

  /** A phone (device token), not a panel's cookie session: where a private read-back may be played. */
  get personal() {
    return this.auth.kind === 'device';
  }

  /** Secure dictation's read-back (server/dictate.ts): audio only, no text, out of the speaking queue's history. */
  sendPrivate(audio: { audio: Buffer; type: string }) {
    if (!this.ws.isOpen) return false;
    this.sendAudio({ type: 'say', turn: 'secure-dictation', text: 'Secure read-back', private: true }, audio);
    return true;
  }
}

/** How many phones (device voice sessions, never a panel) are connected: secure dictation's read-back targets. */
export const personalSessions = () => [...sessions].filter((s) => s.personal).length;

/** Play a private read-back on every connected phone (never a panel or the TV); how many got it. */
export function playPrivate(audio: { audio: Buffer; type: string }): number {
  let n = 0;
  for (const s of sessions) if (s.personal && s.sendPrivate(audio)) n++;
  return n;
}

// The turn running now and the last one that ended, for sessions that start following mid-way.
const current: { items: InboxItem[] | null; last: { end: TurnEnd; at: number } | null } = { items: null, last: null };
turnEvents.on('start', (items: InboxItem[]) => (current.items = items));
turnEvents.on('end', (end: TurnEnd) => {
  current.items = null;
  if (end.sent) current.last = { end, at: Date.now() };
});

const sessions = new Set<VoiceSession>();
// Kriya One's Settings → Phone: which phones are connected, and cutting a revoked one off at once.
setLive({
  voice: (id) => [...sessions].some((s) => s.device?.id === id && s.open),
  closeVoice: (id) => {
    const mine = [...sessions].filter((s) => s.device?.id === id);
    for (const s of mine) s.kick(4401, 'this phone was revoked');
    return mine.length;
  },
});
setLiveCheck((o) => !o.startsWith('voice:') || [...sessions].some((s) => `voice:${s.id}` === o));

/**
 * phone_action's target (item 81): the named device's app, else the app the running turn's user spoke from, else the
 * only (or most recently used) connected app that runs actions. A panel or an app without actions never is.
 */
export function actionTarget(device: string | undefined) {
  const phones = [...sessions].filter((s) => s.device && s.open);
  const able = phones.filter((s) => s.actionCaps && s.open);
  const pick = (s: VoiceSession) => ({ ok: true as const, device: s.device!.name, send: (a: PhoneAction) => s.sendAction(a) });
  if (device) {
    const d = device.toLowerCase();
    const named = phones.filter((s) => s.device!.id.toLowerCase() === d || s.device!.name.toLowerCase() === d);
    if (!named.length)
      return {
        ok: false as const,
        code: 'no_app',
        error: `${device} isn't connected to this agent in the Kriya Android companion app (connected: ${phones.map((s) => s.device!.name).join(', ') || 'none'}). Talking by voice in the browser control panel does NOT connect a phone app; pair the Android app in Settings → Devices → Phones or fall back to an automation/reminder.`,
      };
    const s = named.find((x) => x.actionCaps) ?? named[0]!;
    return s.actionCaps ? pick(s) : { ok: false as const, code: 'app_too_old', error: `the Kriya app on ${device} doesn't run phone actions (update it)` };
  }
  const asker = runningAsker().origin;
  const from = asker ? phones.find((s) => s.originId === asker) : undefined;
  if (from) return from.actionCaps ? pick(from) : { ok: false as const, code: 'app_too_old', error: `the Kriya app on ${from.device!.name} doesn't run phone actions (update it)` };
  if (!able.length) return { ok: false as const, code: 'no_app', error: phones.length ? 'the connected Kriya app is too old for phone actions (update it)' : NO_APP_ERROR };
  return pick(able.sort((a, b) => b.lastActive - a.lastActive)[0]!);
}
setActionTarget(actionTarget);

const updateEvent = (u: Update) => ({ type: 'update', id: u.id, ts: u.ts, title: u.title, text: u.text, detail: u.detail, kind: u.kind, source: u.source, approvals: u.approvals, ...(u.handoff ? { handoff: u.handoff } : {}) });

/** `id` or `ids` of an update_ack / play_update; null when neither (play: all of them). */
function updateIds(m: any): string[] | null {
  if (Array.isArray(m.ids)) return m.ids.map(String);
  if (typeof m.id === 'string') return [m.id];
  return null;
}
export const sessionCount = () => sessions.size;

const pendingApprovals = () => store.state.approvals.filter((a) => a.status === 'pending');

function bearer(req: http.IncomingMessage, url: URL) {
  const h = req.headers.authorization?.match(/^Bearer\s+(\S+)/i)?.[1];
  if (h) return h;
  const q = url.searchParams.get('token');
  if (q) return q;
  // Browsers can't set headers on a WebSocket: "upa.token.<token>" as a subprotocol works too.
  const proto = String(req.headers['sec-websocket-protocol'] ?? '').split(',').map((s) => s.trim()).find((s) => s.startsWith('upa.token.'));
  return proto ? proto.slice('upa.token.'.length) : null;
}

/** http.ts upgrade handler: true when it took the request. `cookieOk` says whether the panel cookie is valid. */
export function voiceUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer, cookieOk: boolean): boolean {
  const url = new URL(req.url ?? '/', 'http://local');
  if (url.pathname !== '/api/voice/session') return false;
  const token = bearer(req, url);
  const device = deviceForToken(token);
  let auth: Auth | null = device ? { kind: 'device', id: device.id, name: device.name } : null;
  if (!auth && !token && cookieOk) auth = { kind: 'cookie' };
  if (!auth) {
    refuseUpgrade(socket, 401, token ? 'unknown or revoked device token' : 'a device token is required');
    return true;
  }
  try {
    const ws = acceptUpgrade(req, socket, head, { maxMessage: 1024 * 1024 });
    new VoiceSession(ws, auth);
  } catch (e) {
    refuseUpgrade(socket, e instanceof WsError ? e.status : 400, (e as Error).message);
  }
  return true;
}
