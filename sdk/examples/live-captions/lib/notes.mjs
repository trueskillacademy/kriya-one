// Saves Live Captions transcripts into a dedicated notes folder with safe filenames.

import fs from 'node:fs';
import path from 'node:path';

function safeSlug(title) {
  const s = String(title ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return s || 'live-captions';
}

function stamp(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  );
}

export function formatTranscriptMarkdown({ title = 'Live Captions', entries = [], now = new Date() }) {
  const lines = [
    `# ${String(title || 'Live Captions').trim()}`,
    '',
    `Saved: ${now.toISOString()}`,
    '',
  ];
  const valid = entries.filter((e) => e.english || e.hindi);
  if (valid.length === 0) {
    lines.push('_No captions recorded yet._', '');
    return lines.join('\n');
  }
  for (const [i, e] of valid.entries()) {
    const t = new Date(e.createdAt || now.getTime()).toISOString().slice(11, 19);
    const timing =
      e.listenMs != null || e.translateMs != null
        ? ` _(EN ${e.listenMs ?? '-'} ms, HI ${e.translateMs ?? '-'} ms)_`
        : '';
    lines.push(`## #${i + 1} · ${t}${timing}`);
    if (e.english) lines.push(`- **English:** ${e.english}`);
    if (e.hindi) lines.push(`- **Hindi:** ${e.hindi}`);
    lines.push('');
  }
  return lines.join('\n');
}

export function saveTranscriptNotes({ notesDir, title = 'Live Captions', entries = [], now = new Date() }) {
  fs.mkdirSync(notesDir, { recursive: true, mode: 0o700 });
  const base = `${stamp(now)}-${safeSlug(title)}`;
  let filename = `${base}.md`;
  let fullPath = path.join(notesDir, filename);
  let suffix = 1;
  while (fs.existsSync(fullPath)) {
    filename = `${base}-${suffix++}.md`;
    fullPath = path.join(notesDir, filename);
  }
  const md = formatTranscriptMarkdown({ title, entries, now });
  fs.writeFileSync(fullPath, md, { encoding: 'utf8', mode: 0o600 });
  return {
    saved: true,
    filename,
    path: fullPath,
    count: entries.filter((e) => e.english || e.hindi).length,
    savedAt: now.toISOString(),
  };
}

export function listSavedNotes(notesDir) {
  try {
    return fs
      .readdirSync(notesDir)
      .filter((f) => f.endsWith('.md'))
      .sort()
      .reverse()
      .slice(0, 50)
      .map((filename) => {
        const full = path.join(notesDir, filename);
        const st = fs.statSync(full);
        return { filename, bytes: st.size, savedAt: st.mtime.toISOString() };
      });
  } catch {
    return [];
  }
}
