import { hideNames } from '../web/coach/hidenames.js';
import { PackError } from './coachpacks.ts';

// Meeting app, names to hide (0.5.9): the window sends the names the user lists as tags ([Person A]) in the transcript.
// What the SERVER adds to a prompt (a file's text and name, the context pack, a saved layout, Kriya's answer, a question
// to Kriya) can hold those names too, so the window also sends the list (session.start / layout.update `hide`) and
// every such text goes through one Hider. The list lives in the session's memory only: never logged, never stored,
// never sent to an engine or the master.

export const HIDE_MAX = 40;
export const HIDE_NAME_MAX = 60;
export type Hidden = { name: string; tag: string };

const TAG = /^\[[\p{L}\p{M}\p{N} ._-]{1,30}\]$/u;

/** The `hide` list of a message, checked (throws PackError 400). The error never repeats a name. */
export function cleanHide(raw: unknown): Hidden[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new PackError('hide is a list of { name, tag }');
  if (raw.length > HIDE_MAX) throw new PackError(`at most ${HIDE_MAX} names to hide`);
  const out: Hidden[] = [];
  for (const h of raw) {
    const name = typeof h?.name === 'string' ? h.name.normalize('NFC').replace(/[\u200b-\u200f\ufeff]/g, '').replace(/\s+/g, ' ').trim() : '';
    const tag = typeof h?.tag === 'string' ? h.tag.trim() : '';
    if ([...name].length < 2 || name.length > HIDE_NAME_MAX) throw new PackError(`a name to hide has 2 to ${HIDE_NAME_MAX} characters`);
    if (!TAG.test(tag)) throw new PackError('a tag looks like [Person A]');
    out.push({ name, tag });
  }
  return out;
}

/** Text with every listed name as its tag (web/coach/hidenames.js: the window hides what was said the same way). */
export type Hider = (text: string) => string;
export const hider: (list: Hidden[]) => Hider = hideNames;
