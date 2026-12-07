import { redactor } from './workertranscript.ts';

// FG1: a worker's task in one line, for the Fleet map's popover (web/app/fleetmap.js) and anywhere a list needs it:
// the brief's first line with text in it, its Markdown marks taken off, every secret that has a known shape redacted
// (workertranscript.ts: keys, tokens, password=…), at most 120 characters.

const MAX = 120;
const redact = redactor([]);

export function taskLine(task: string | null | undefined): string {
  const first = String(task ?? '').split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  const plain = first
    .replace(/^(#{1,6}\s+|>\s*|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)/, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  const line = redact(plain);
  return line.length > MAX ? `${line.slice(0, MAX - 1).trimEnd()}…` : line;
}
