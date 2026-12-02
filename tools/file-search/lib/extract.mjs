// File search (tools/file-search): which files it reads and how it turns each into plain text. Text, markdown,
// code, csv, json and html (tags stripped) directly; PDF through `pdftotext` (poppler-utils) when it is installed;
// docx from its word/document.xml (through `unzip`). Everything else, and binaries, are skipped.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const MAX_BYTES = 5 * 1024 * 1024;

const CODE = new Set(['js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'go', 'rs', 'java', 'kt', 'c', 'h', 'cc', 'cpp', 'hpp', 'cs', 'rb', 'php', 'swift', 'scala', 'sh', 'bash', 'zsh', 'ps1', 'sql', 'lua', 'r', 'dart', 'vue', 'svelte', 'css', 'scss', 'less', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'xml', 'gradle', 'tf', 'proto', 'graphql', 'dockerfile', 'makefile']);
const TEXT = new Set(['txt', 'text', 'log', 'rst', 'org', 'tex', 'srt', 'vtt', 'env.example']);
const KINDS = { md: 'markdown', markdown: 'markdown', mdx: 'markdown', csv: 'csv', tsv: 'csv', json: 'json', jsonl: 'json', html: 'html', htm: 'html', pdf: 'pdf', docx: 'docx' };

/** The kind of a file by its name, or null when file search doesn't read it. */
export function kindOf(file) {
  const base = path.basename(file).toLowerCase();
  if (base === 'dockerfile' || base === 'makefile') return 'code';
  const ext = base.includes('.') ? base.slice(base.lastIndexOf('.') + 1) : '';
  if (KINDS[ext]) return KINDS[ext];
  if (CODE.has(ext)) return 'code';
  if (TEXT.has(ext)) return 'text';
  return null;
}

/** The kinds a search can be limited to (file_search kind). */
export const SEARCH_KINDS = ['text', 'markdown', 'code', 'csv', 'json', 'html', 'pdf', 'docx'];

const run = (cmd, args, max = 32 * 1024 * 1024) =>
  new Promise((resolve, reject) =>
    execFile(cmd, args, { maxBuffer: max, timeout: 60_000, encoding: 'utf8' }, (e, out) => (e ? reject(e) : resolve(out))),
  );

let pdftotext = null;
/** Whether pdftotext is on PATH (checked once). */
export async function hasPdftotext() {
  if (pdftotext === null) pdftotext = await run('pdftotext', ['-v']).then(() => true, (e) => e?.code !== 'ENOENT');
  return pdftotext;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENTITIES[e.toLowerCase()] ?? m));

/** HTML to text: scripts, styles and tags out, block ends as newlines, entities decoded. */
export function htmlText(html) {
  return decode(
    html
      .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/article)\b[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n\n')
    .trim();
}

/** word/document.xml to text: a paragraph per line. */
export function docxText(xml) {
  return decode(xml.replace(/<w:tab\/>/g, '\t').replace(/<\/w:p>/g, '\n').replace(/<[^>]+>/g, ''))
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const looksBinary = (buf) => buf.subarray(0, 8192).includes(0);

/** The text of a file of a known kind; null when it can't be read (a binary, no pdftotext). */
export async function extract(file, kind) {
  if (kind === 'pdf') {
    if (!(await hasPdftotext())) return null;
    return (await run('pdftotext', ['-q', '-enc', 'UTF-8', file, '-'])).replace(/\f/g, '\n').trim();
  }
  if (kind === 'docx') return docxText(await run('unzip', ['-p', file, 'word/document.xml']));
  const buf = await fs.promises.readFile(file);
  if (looksBinary(buf)) return null;
  const text = buf.toString('utf8');
  return kind === 'html' ? htmlText(text) : text;
}
