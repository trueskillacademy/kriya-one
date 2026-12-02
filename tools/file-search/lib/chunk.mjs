// File search: a file's text in chunks of about 1,500 characters with 200 of overlap, each with the line it starts
// on. Markdown is cut at its headings first (a section stays whole when it fits), then long sections in windows.

export const CHUNK = 1500;
export const OVERLAP = 200;

/** Windows of `size` with `overlap`, cut at a newline or space near the end when there is one. */
function windows(text, base, size, overlap) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    let end = Math.min(text.length, i + size);
    if (end < text.length) {
      const nl = text.lastIndexOf('\n', end);
      const sp = text.lastIndexOf(' ', end);
      const cut = nl > i + size / 2 ? nl : sp > i + size / 2 ? sp : end;
      end = cut;
    }
    out.push({ start: base + i, text: text.slice(i, end) });
    if (end >= text.length) break;
    i = Math.max(end - overlap, i + 1);
  }
  return out;
}

/** Markdown sections: each heading starts one (text before the first heading is one too). */
function sections(text) {
  const out = [];
  const re = /^#{1,6}\s.*$/gm;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push({ start: last, text: text.slice(last, m.index) });
    last = m.index;
  }
  out.push({ start: last, text: text.slice(last) });
  return out.filter((s) => s.text.trim());
}

/** Chunks of a file's text: [{text, line}] (line is 1-based). */
export function chunkText(text, kind, size = CHUNK, overlap = OVERLAP) {
  if (!text || !text.trim()) return [];
  const parts = kind === 'markdown' ? sections(text).flatMap((s) => (s.text.length <= size ? [s] : windows(s.text, s.start, size, overlap))) : windows(text, 0, size, overlap);
  // Line numbers from the offsets, in one pass.
  const starts = parts.map((p) => p.start);
  const lines = [];
  let line = 1;
  let pos = 0;
  for (const s of starts) {
    for (; pos < s; pos++) if (text.charCodeAt(pos) === 10) line++;
    lines.push(line);
  }
  return parts.map((p, i) => ({ text: p.text.trim(), line: lines[i] })).filter((c) => c.text);
}
