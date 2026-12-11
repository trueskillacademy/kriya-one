// File search (tools/file-search): which files it reads and how it turns each into plain text. Text, markdown,
// code, csv, json and html (tags stripped) directly; PDF through `pdftotext` (poppler-utils) when available with a
// pure-Node PDF stream fallback (T7); docx via built-in `node:zlib` ZIP XML extraction (zero external `unzip` needed).
// Everything else, and binaries, are skipped.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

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
    execFile(cmd, args, { maxBuffer: max, timeout: 60_000, encoding: 'utf8', windowsHide: true }, (e, out) => (e ? reject(e) : resolve(out))),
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

/**
 * T7: Pure-Node ZIP entry reader using built-in `node:zlib` (no external `unzip` binary required).
 * Reads the Central Directory (EOCD) to handle both stored (0) and deflated (8) entries, including
 * entries written with data descriptors (GP flag bit 3).
 */
export function readZipEntry(buf, entryName) {
  const want = entryName.replace(/\\/g, '/');
  // Locate End of Central Directory signature 0x06054b50 from the tail (max comment 65535 + 22 bytes).
  const minOffset = Math.max(0, buf.length - 65557);
  let eocd = -1;
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  let p = cdOffset;
  const cdEnd = Math.min(buf.length, cdOffset + cdSize);

  while (p + 46 <= cdEnd) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localHeaderOffset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8').replace(/\\/g, '/');
    p += 46 + nameLen + extraLen + commentLen;
    if (name !== want) continue;

    if (localHeaderOffset + 30 > buf.length || buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) return null;
    const lhNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const lhExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > buf.length) return null;
    const slice = buf.subarray(dataStart, dataEnd);
    if (method === 0) return slice;
    if (method === 8) return zlib.inflateRawSync(slice);
    return null;
  }
  return null;
}

/** T7: Pure-Node DOCX text extraction via `readZipEntry` + `docxText` (works on Windows, macOS, and Linux). */
export function extractDocxPureNode(buf) {
  const xmlBuf = readZipEntry(buf, 'word/document.xml');
  if (!xmlBuf) return null;
  return docxText(xmlBuf.toString('utf8'));
}

/** Decode PDF literal string escapes (\n, \r, \t, \(, \), \\, octal \ddd). */
function decodePdfLiteral(s) {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const next = s[++i];
    if (next === undefined) break;
    if (next === 'n') out += '\n';
    else if (next === 'r') out += '\r';
    else if (next === 't') out += '\t';
    else if (next === 'b') out += '\b';
    else if (next === 'f') out += '\f';
    else if (next === '(' || next === ')' || next === '\\') out += next;
    else if (next === '\r' || next === '\n') {
      if (next === '\r' && s[i + 1] === '\n') i++;
    } else if (/[0-7]/.test(next)) {
      let oct = next;
      if (/[0-7]/.test(s[i + 1] ?? '')) oct += s[++i];
      if (/[0-7]/.test(s[i + 1] ?? '')) oct += s[++i];
      out += String.fromCharCode(parseInt(oct, 8));
    } else {
      out += next;
    }
  }
  return out;
}

function decodePdfHex(hex) {
  const clean = hex.replace(/\s+/g, '');
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean;
  const bytes = Buffer.from(padded, 'hex');
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    // UTF-16BE BOM
    let out = '';
    for (let i = 2; i + 1 < bytes.length; i += 2) out += String.fromCharCode(bytes.readUInt16BE(i));
    return out;
  }
  return bytes.toString('latin1');
}

/** Extract text from PDF content-stream BT..ET blocks (`(...) Tj`, `[...] TJ`, `<...> Tj`, `'`, `"`). */
function extractTextFromPdfContent(content) {
  const chunks = [];
  const btRe = /BT\b([\s\S]*?)\bET/g;
  let m;
  while ((m = btRe.exec(content)) !== null) {
    const block = m[1];
    const parts = [];
    let i = 0;
    while (i < block.length) {
      const c = block[i];
      if (c === '(') {
        let depth = 1;
        let raw = '';
        i++;
        while (i < block.length && depth > 0) {
          const ch = block[i];
          if (ch === '\\') {
            raw += ch + (block[i + 1] ?? '');
            i += 2;
            continue;
          }
          if (ch === '(') depth++;
          else if (ch === ')') {
            depth--;
            if (depth === 0) {
              i++;
              break;
            }
          }
          raw += ch;
          i++;
        }
        parts.push(decodePdfLiteral(raw));
        continue;
      }
      if (c === '<' && block[i + 1] !== '<') {
        const end = block.indexOf('>', i + 1);
        if (end > i) {
          parts.push(decodePdfHex(block.slice(i + 1, end)));
          i = end + 1;
          continue;
        }
      }
      if (block.startsWith('T*', i) || block.startsWith('Td', i) || block.startsWith('TD', i)) {
        if (parts.length && !parts[parts.length - 1].endsWith('\n')) parts.push(' ');
        i += 2;
        continue;
      }
      i++;
    }
    const line = parts.join('').replace(/[ \t]+/g, ' ').trim();
    if (line) chunks.push(line);
  }
  return chunks.join('\n');
}

/**
 * T7: Pure-Node PDF stream text extraction fallback (zero external `pdftotext` dependency).
 * Inflates `/FlateDecode` streams with built-in `node:zlib` and extracts text from `BT ... ET` blocks.
 */
export function extractPdfPureNode(buf) {
  if (!buf || !buf.length) return null;
  const latin = buf.toString('latin1');
  if (!latin.includes('%PDF')) return null;

  const texts = [];
  const streamRe = /stream\r?\n/g;
  let match;
  while ((match = streamRe.exec(latin)) !== null) {
    const start = match.index + match[0].length;
    const endIdx = latin.indexOf('endstream', start);
    if (endIdx < 0) break;
    const dictStart = Math.max(0, match.index - 512);
    const dict = latin.slice(dictStart, match.index);
    let rawStream = buf.subarray(start, endIdx);
    // Trim trailing CR/LF before endstream
    while (rawStream.length > 0 && (rawStream[rawStream.length - 1] === 0x0a || rawStream[rawStream.length - 1] === 0x0d)) {
      rawStream = rawStream.subarray(0, rawStream.length - 1);
    }

    let decoded = null;
    if (/\/FlateDecode\b/.test(dict)) {
      try {
        decoded = zlib.inflateSync(rawStream).toString('latin1');
      } catch {
        try {
          decoded = zlib.inflateRawSync(rawStream).toString('latin1');
        } catch {
          decoded = null;
        }
      }
    } else if (!/\/DCTDecode|\/JPXDecode|\/CCITTFaxDecode/.test(dict)) {
      decoded = rawStream.toString('latin1');
    }
    if (decoded && decoded.includes('BT')) {
      const t = extractTextFromPdfContent(decoded);
      if (t) texts.push(t);
    }
    streamRe.lastIndex = endIdx + 9;
  }

  // Fallback for uncompressed inline BT..ET blocks outside stream markers (minimal test PDFs)
  if (!texts.length && latin.includes('BT')) {
    const t = extractTextFromPdfContent(latin);
    if (t) texts.push(t);
  }
  const joined = texts.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return joined || null;
}

const looksBinary = (buf) => buf.subarray(0, 8192).includes(0);

/** The text of a file of a known kind; null when it can't be read (a binary, unreadable PDF). */
export async function extract(file, kind, opts = {}) {
  if (kind === 'pdf') {
    const tryPdftotext = opts.usePdftotext !== false && (await hasPdftotext());
    if (tryPdftotext) {
      try {
        return (await run('pdftotext', ['-q', '-enc', 'UTF-8', file, '-'])).replace(/\f/g, '\n').trim();
      } catch {}
    }
    const buf = await fs.promises.readFile(file);
    return extractPdfPureNode(buf);
  }
  if (kind === 'docx') {
    const buf = await fs.promises.readFile(file);
    const pure = extractDocxPureNode(buf);
    if (pure !== null) return pure;
    try {
      return docxText(await run('unzip', ['-p', file, 'word/document.xml']));
    } catch {
      return null;
    }
  }
  const buf = await fs.promises.readFile(file);
  if (looksBinary(buf)) return null;
  const text = buf.toString('utf8');
  return kind === 'html' ? htmlText(text) : text;
}
