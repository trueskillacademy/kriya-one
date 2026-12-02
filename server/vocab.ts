import fs from 'node:fs';
import path from 'node:path';
import { bus } from './bus.ts';
import * as canvas from './canvas.ts';
import { workApi, localWork, workEnabled } from './localwork.ts';
import { paths } from './config.ts';
import { atomicWrite } from './store.ts';
import { approvalExtras, recentUntrusted } from './guard.ts';
import { correct, mergeTerms, type Term } from './vocabfix.ts';

// Custom vocabulary for speech recognition, agent side: the company's words and this agent's owner's (the launchpad's
// Settings → Vocabulary, GET /agent-api/vocab, cached a minute) go to the speech-to-text service as keywords
// (voice.ts) and correct every transcript (vocabfix.ts), whichever client sent the audio. The master proposes a word
// with vocab_suggest: the user approves it like any approval, and only then is it added (POST /agent-api/vocab/add).

const TTL_MS = 60_000;
let cache: { at: number; terms: Required<Term>[] } = { at: 0, terms: [] };
let loading: Promise<void> | null = null;

/** Fetch the words when the cache is older than a minute (a failure keeps the last list). */
export function refreshVocab(force = false): Promise<void> {
  if (!workEnabled() || (!force && Date.now() - cache.at < TTL_MS)) return Promise.resolve();
  loading ??= workApi('GET', '/vocab', undefined, 3000)
    .then((r) => void (cache = { at: Date.now(), terms: mergeTerms(r.company ?? [], r.personal ?? []) }))
    .catch((e) => {
      cache.at = Date.now() - TTL_MS + 10_000; // try again in 10 s
      console.error(`vocab: ${(e as Error).message}`);
    })
    .finally(() => (loading = null));
  return loading;
}

export const vocabTerms = () => cache.terms;
/** Tests and a standalone server: set the words directly. */
export const _setVocab = (terms: Term[]) => void (cache = { at: Date.now() + 365 * 86400_000, terms: mergeTerms(terms) });

/** The transcript with the vocabulary applied. */
export const fixTranscript = (text: string) => correct(text, cache.terms);

// ---------------------------------------------------------------- suggestions (approved by the user)
// R11: a whole list is ONE approval (the card lists every word with a tick box; the user may untick some), not one
// card per word. After the assistant read untrusted content (guard.ts), a word it proposes may have been planted
// there (one that makes speech hear "approve"): then each word is approved on its own, and only a few at a time.
// Words that touch the words approvals are decided with are flagged on the card either way.

type Suggestion = { approval: string; words: Term[]; ts: string; done?: string; term?: string; sounds?: string[] };
const file = () => path.join(paths.state, 'vocab-suggestions.json');
/** A list: at most this many words in one approval. After an untrusted read: at most UNTRUSTED_MAX, one card each. */
export const MAX_WORDS = 200;
export const UNTRUSTED_MAX = 5;
// The words an approval is decided with by voice (canvas.ts, voiceapprove.js): a vocabulary word must not turn
// something else into one of them, nor one of them into something else.
const CONTROL = ['approve', 'approved', 'reject', 'rejected', 'yes', 'no', 'cancel', 'confirm', 'deny', 'send', 'delete', 'stop', 'changes'];

function readSuggestions(): Suggestion[] {
  try {
    const l = JSON.parse(fs.readFileSync(file(), 'utf8'));
    return Array.isArray(l) ? l.map((x) => (Array.isArray(x?.words) ? x : { ...x, words: [{ term: x?.term, sounds: x?.sounds ?? [] }] })) : [];
  } catch {
    return [];
  }
}
const saveSuggestions = (l: Suggestion[]) => atomicWrite(file(), JSON.stringify(l.slice(-200)));

const clean = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();
type Raw = { term?: string; sounds_like?: string[] };

/** The words asked for, cleaned: one term once (its sounds joined), each 1 to 60 characters. */
function wordsOf(a: { term?: string; sounds_like?: string[]; words?: Raw[] }): Term[] {
  const raw: Raw[] = [...(a.term !== undefined ? [{ term: a.term, sounds_like: a.sounds_like }] : []), ...(a.words ?? [])];
  if (!raw.length) throw new canvas.CanvasError('give term, or words: [{term, sounds_like}]');
  const out = new Map<string, Required<Term>>();
  for (const w of raw) {
    const term = clean(w.term);
    if (!term || term.length > 60) throw new canvas.CanvasError(`a term is 1 to 60 characters${term ? ` (${term.slice(0, 20)}…)` : ''}`);
    const row = out.get(term.toLowerCase()) ?? out.set(term.toLowerCase(), { term, sounds: [] }).get(term.toLowerCase())!;
    for (const v of w.sounds_like ?? []) {
      const s = clean(v);
      if (s && s.toLowerCase() !== term.toLowerCase() && !row.sounds.some((x) => x.toLowerCase() === s.toLowerCase())) row.sounds.push(s);
    }
  }
  if (out.size > MAX_WORDS) throw new canvas.CanvasError(`at most ${MAX_WORDS} words in one suggestion`);
  return [...out.values()];
}

/** The card's warning for a word that touches a control word ("approve"), or null. */
export function controlWarning(t: Term): string | null {
  const said = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ');
  const hit = [t.term, ...(t.sounds ?? [])].flatMap(said).find((w) => CONTROL.includes(w));
  return hit ? `⚠ “${t.term}” touches “${hit}”, a word approvals are decided with by voice: speech could hear one as the other. Untick it unless you are sure.` : null;
}

const soundsLine = (t: Term) => (t.sounds?.length ? `sounds like ${t.sounds.join(', ')}` : '');
const later = () => (localWork() ? 'Change or remove them later in Kriya One settings → Vocabulary.' : 'Change or remove them later in the launchpad: Settings → Vocabulary.');

export function suggest(a: { term?: string; sounds_like?: string[]; words?: Raw[]; reason?: string }, session = 'master') {
  if (!workEnabled()) throw new canvas.CanvasError('the vocabulary lives in the launchpad; this agent is not running under one');
  const words = wordsOf(a);
  const why = a.reason ? `Why: ${a.reason}` : '';
  const recent = recentUntrusted(session);
  const ts = new Date().toISOString();
  if (recent.length) {
    // (c) Soon after an untrusted read: each word on its own card, with the guard's warning, and only a few.
    if (words.length > UNTRUSTED_MAX) throw new canvas.CanvasError(`you read untrusted content lately (${recent.map((r) => r.source).slice(-2).join(', ')}): propose at most ${UNTRUSTED_MAX} words at a time; each is approved on its own. If the user gave you the list, they import it themselves in Settings → Vocabulary → Import a list.`);
    const { warnings = [] } = approvalExtras(session, {});
    const ids = words.map((w) => {
      const details = [`Add “${w.term}” to your words for speech recognition${w.sounds?.length ? `, recognised also when it sounds like: ${w.sounds.join(', ')}` : ''}.`, why, later()].filter(Boolean).join('\n');
      const warn = [...warnings, controlWarning(w)].filter((x): x is string => !!x);
      return canvas.requestApproval({ title: `Add “${w.term}” to the vocabulary`, details, warnings: warn }).approval_id;
    });
    saveSuggestions([...readSuggestions(), ...ids.map((approval, i) => ({ approval, words: [words[i]!], ts }))]);
    return { status: 'pending', approval_ids: ids, note: `You read untrusted content lately, so each word is approved on its own (${ids.length} cards). Nothing is added until the user approves; the decisions arrive in your inbox. End your turn.` };
  }
  const warnings = words.map(controlWarning).filter((x): x is string => !!x);
  if (words.length === 1) {
    const w = words[0]!;
    const details = [`Add “${w.term}” to your words for speech recognition${w.sounds?.length ? `, recognised also when it sounds like: ${w.sounds.join(', ')}` : ''}.`, why, later().replace('them', 'it')].filter(Boolean).join('\n');
    const r = canvas.requestApproval({ title: `Add “${w.term}” to the vocabulary`, details, warnings });
    saveSuggestions([...readSuggestions(), { approval: r.approval_id, words, ts }]);
    return { ...r, note: 'Nothing is added until the user approves; the decision arrives in your inbox. End your turn.' };
  }
  // (a) A list: one card with every word; the user approves all, rejects, or unticks some first.
  const details = [`Add these ${words.length} words to your words for speech recognition (untick any you don't want).`, why, later()].filter(Boolean).join('\n');
  const list = words.map((w) => ({ label: w.term, ...(soundsLine(w) ? { detail: soundsLine(w) } : {}) }));
  const r = canvas.requestApproval({ title: `Add ${words.length} words to the vocabulary`, details, warnings, list });
  saveSuggestions([...readSuggestions(), { approval: r.approval_id, words, ts }]);
  return { ...r, note: `One approval for all ${words.length} words (the user may untick some). Nothing is added until they approve; the decision (with any left out) arrives in your inbox. End your turn.` };
}

/** An approval for a suggestion was decided: add its words (less the unticked ones) when approved. */
export async function onDecided(approval: { id: string; status: string; unticked?: number[] }) {
  const list = readSuggestions();
  const s = list.find((x) => x.approval === approval.id && !x.done);
  if (!s) return;
  if (approval.status === 'approved') {
    const skip = new Set(approval.unticked ?? []);
    const take = s.words.filter((_, i) => !skip.has(i));
    const failed: string[] = [];
    // The launchpad's /vocab/add takes one word (Kriya One's too): one call each, all on this one approval.
    for (const w of take) {
      try {
        await workApi('POST', '/vocab/add', { term: w.term, sounds: w.sounds ?? [], approval_id: s.approval });
      } catch (e) {
        failed.push(w.term);
        console.error(`vocab: adding “${w.term}”: ${(e as Error).message}`);
      }
    }
    s.done = failed.length ? `failed: ${failed.join(', ')}` : `added ${take.length}`;
    void refreshVocab(true);
  } else s.done = approval.status;
  saveSuggestions(list);
}

bus.on('event', (e) => {
  if (e.type === 'approval') {
    const a = e.approval as { id: string; status: string; unticked?: number[] };
    if (a.status !== 'pending') void onDecided(a);
  }
});
