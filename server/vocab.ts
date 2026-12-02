import fs from 'node:fs';
import path from 'node:path';
import { bus } from './bus.ts';
import * as canvas from './canvas.ts';
import { workApi, localWork, workEnabled } from './localwork.ts';
import { paths } from './config.ts';
import { atomicWrite } from './store.ts';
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

type Suggestion = { approval: string; term: string; sounds: string[]; ts: string; done?: string };
const file = () => path.join(paths.state, 'vocab-suggestions.json');

function readSuggestions(): Suggestion[] {
  try {
    const l = JSON.parse(fs.readFileSync(file(), 'utf8'));
    return Array.isArray(l) ? l : [];
  } catch {
    return [];
  }
}
const saveSuggestions = (l: Suggestion[]) => atomicWrite(file(), JSON.stringify(l.slice(-200)));

export function suggest(a: { term: string; sounds_like?: string[]; reason?: string }) {
  if (!workEnabled()) throw new canvas.CanvasError('the vocabulary lives in the launchpad; this agent is not running under one');
  const term = a.term.replace(/\s+/g, ' ').trim();
  const sounds = (a.sounds_like ?? []).map((s) => s.replace(/\s+/g, ' ').trim()).filter((s) => s && s.toLowerCase() !== term.toLowerCase());
  if (!term || term.length > 60) throw new canvas.CanvasError('term is 1 to 60 characters');
  const details = [`Add “${term}” to your words for speech recognition${sounds.length ? `, recognised also when it sounds like: ${sounds.join(', ')}` : ''}.`, a.reason ? `Why: ${a.reason}` : '', localWork() ? 'Change or remove it later in Kriya One settings → Vocabulary.' : 'Change or remove it later in the launchpad: Settings → Vocabulary.'].filter(Boolean).join('\n');
  const r = canvas.requestApproval({ title: `Add “${term}” to the vocabulary`, details });
  saveSuggestions([...readSuggestions(), { approval: r.approval_id, term, sounds, ts: new Date().toISOString() }]);
  return { ...r, note: 'Nothing is added until the user approves; the decision arrives in your inbox. End your turn.' };
}

/** An approval for a suggestion was decided: add the word when approved. */
export async function onDecided(approval: { id: string; status: string }) {
  const list = readSuggestions();
  const s = list.find((x) => x.approval === approval.id && !x.done);
  if (!s) return;
  if (approval.status === 'approved') {
    try {
      await workApi('POST', '/vocab/add', { term: s.term, sounds: s.sounds, approval_id: s.approval });
      s.done = 'added';
      void refreshVocab(true);
    } catch (e) {
      s.done = `failed: ${(e as Error).message}`;
      console.error(`vocab: adding “${s.term}”: ${(e as Error).message}`);
    }
  } else s.done = approval.status;
  saveSuggestions(list);
}

bus.on('event', (e) => {
  if (e.type === 'approval') {
    const a = e.approval as { id: string; status: string };
    if (a.status !== 'pending') void onDecided(a);
  }
});
