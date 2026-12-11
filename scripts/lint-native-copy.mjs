#!/usr/bin/env node
// Native copy lint (Workstream 4, C1): Kriya One runs on this computer only, so nothing a person reads may still talk
// about containers, Docker, Docker volumes, Colima, WSL, the image registry or the old `kriya-one update|logs`
// commands. Checked: the text people see, i.e. every string literal (quotes and template text) in web/ and server/
// (comments are skipped: they describe history), and the whole of web/'s HTML and Markdown (the in-app help).
// A line that has to name the old setup on purpose (moving data over from it) carries `native-copy: allow` in a
// comment on that line. Run: node scripts/lint-native-copy.mjs [--json] [files…]. No dependencies.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** What people must not read, and the native wording to use instead. */
// `prose`: only in text with a space in it (a sentence, a label), so a bare name ('.docker', a MIME type, a command
// name in a list, the runtime's 'container' value) is not copy. The others count wherever they are.
export const RULES = [
  { id: 'docker', re: /\bdocker\b/i, prose: true, use: 'say “on this computer”' },
  { id: 'container', re: /\bcontainers?\b/i, prose: true, use: 'say “on this computer” (or “Kriya”)' },
  { id: 'volume', re: /\b(?:docker|data|named|home|its own|a) volumes?\b|\bon (?:a |the )?volumes?\b/i, prose: true, use: 'say “Kriya data folder”' },
  { id: 'colima', re: /\b(?:colima|lima(?:ctl)?|podman)\b/i, prose: true, use: 'say “on this computer”' },
  { id: 'wsl', re: /\bwsl2?\b|windows subsystem for linux/i, prose: true, use: 'Kriya runs on Windows itself' },
  { id: 'registry', re: /ghcr\.io/i, use: 'updates come from Settings → Updates' },
  { id: 'cli-update', re: /\bkriya-one\s+update\b/i, use: 'say “Settings → Updates”' },
  { id: 'cli-logs', re: /\bkriya-one\s+logs\b/i, use: 'say “Settings → System → Logs”' },
  { id: 'cli', re: /\bkriya-one\s+(?:open|start|stop|restart|status|config|rollback|uninstall|menu)\b|Kriya One Server\b/, use: 'the Kriya One app, or kriya-native.sh / kriya-native.ps1' },
  { id: 'image', re: /\bKriya One images?\b|\bcontainer images?\b/i, use: 'say “Kriya One” or “Kriya One app”' },
  { id: 'jail', re: /\bcommand jail\b/i, prose: true, use: 'say “safety fence” or “runs commands in your account”' },
];

/** Names that look like the words above but are addresses or file names, not copy. */
const NOT_COPY = /host\.docker\.internal|gateway\.docker\.internal|host\.containers\.internal|\/\.dockerenv|\/run\/\.containerenv|\.containerenv|containerd|docs\.docker\.com|Group Containers/gi;
const ALLOW = /native-copy:\s*allow/;

/** The files checked: web/ (its own code, HTML, Markdown; not vendored libraries) and server/. */
export function filesToCheck(root = REPO) {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      const rel = path.relative(root, p).split(path.sep).join('/');
      if (e.isDirectory()) {
        if (/^web\/(vendor|pdfview|fonts)(\/|$)|node_modules|(^|\/)img$/.test(rel)) continue;
        walk(p);
      } else if (/\.(m?js|ts|html|md)$/.test(e.name) && !/\.d\.ts$/.test(e.name) && !/\.min\.m?js$/.test(e.name) && !/(^|\/)README\.md$/.test(rel)) out.push(rel);
    }
  };
  for (const d of ['web', 'server']) if (fs.existsSync(path.join(root, d))) walk(path.join(root, d));
  return out.sort();
}

/**
 * The string literals of a JavaScript/TypeScript source, with the line each starts on: '…', "…", and a template's
 * text (its ${…} parts are code, scanned in turn). Comments are skipped. A `/` that starts a regular expression is
 * read as one (its contents are not copy).
 */
export function stringsOf(src) {
  const out = [];
  let i = 0;
  let line = 1;
  const n = src.length;
  const stack = []; // template nesting: the brace depth at each `${`
  let depth = 0;
  let prev = ''; // the last significant character of code (to tell a regex from a division)
  const push = (text, at) => text && out.push({ text, line: at });
  while (i < n) {
    const c = src[i];
    if (c === '\n') { line++; i++; continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') { i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') line++; i++; } i += 2; continue; }
    if (c === "'" || c === '"') {
      const at = line;
      let s = '';
      i++;
      while (i < n && src[i] !== c && src[i] !== '\n') { if (src[i] === '\\') { s += src[i + 1] ?? ''; i += 2; continue; } s += src[i++]; }
      i++;
      push(s, at);
      prev = 'a';
      continue;
    }
    if (c === '`' || (c === '}' && stack.length && depth === stack[stack.length - 1])) {
      if (c === '}') stack.pop();
      const at = line;
      let s = '';
      i++;
      let opened = false;
      while (i < n) {
        if (src[i] === '\\') { s += src[i + 1] ?? ''; i += 2; continue; }
        if (src[i] === '`') { i++; break; }
        if (src[i] === '$' && src[i + 1] === '{') { i += 2; stack.push(depth); opened = true; break; }
        if (src[i] === '\n') line++;
        s += src[i++];
      }
      push(s, at);
      prev = opened ? '(' : 'a';
      continue;
    }
    if (c === '/' && (prev === '' || /[(,=:[!&|?{};+\-*%<>~^]/.test(prev))) {
      // A regular expression literal: skip it (a character class may hold a `/`).
      i++;
      let cls = false;
      while (i < n && src[i] !== '\n') {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === '[') cls = true;
        else if (src[i] === ']') cls = false;
        else if (src[i] === '/' && !cls) { i++; break; }
        i++;
      }
      while (i < n && /[a-z]/i.test(src[i])) i++;
      prev = 'a';
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') depth--;
    if (!/\s/.test(c)) prev = /[\w$)\]]/.test(c) ? 'a' : c;
    i++;
  }
  return out;
}

/** The findings of one file's text: [{ file, line, rule, text, use }]. */
export function checkText(file, src) {
  const lines = src.split('\n');
  const prose = /\.(html|md)$/.test(file);
  const pieces = prose ? lines.map((text, k) => ({ text, line: k + 1 })) : stringsOf(src);
  const out = [];
  for (const p of pieces) {
    const text = p.text.replace(NOT_COPY, (w) => ' '.repeat(w.length));
    const sentence = /\s/.test(text.trim());
    for (const r of RULES) {
      if (r.prose && !sentence && !prose) continue;
      const m = r.re.exec(text);
      if (!m) continue;
      // The line the word is on (a template's text may span lines): a `native-copy: allow` there lets it be.
      const at = p.line + (text.slice(0, m.index).match(/\n/g)?.length ?? 0);
      if (ALLOW.test(lines[at - 1] ?? '')) continue;
      out.push({ file, line: at, rule: r.id, text: (text.split('\n')[at - p.line] ?? p.text).trim().slice(0, 160), word: m[0], use: r.use });
    }
  }
  return out;
}

export function lint(files = filesToCheck(), root = REPO) {
  return files.flatMap((f) => checkText(f, fs.readFileSync(path.join(root, f), 'utf8')));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const given = args.filter((a) => !a.startsWith('--'));
  const files = given.length ? given : filesToCheck();
  const found = lint(files);
  if (json) console.log(JSON.stringify(found, null, 2));
  else {
    for (const f of found) process.stderr.write(`✖ ${f.file}:${f.line} [${f.rule}] “${f.word}”: ${f.use}\n    ${f.text}\n`);
    console.log(`lint-native-copy: ${files.length} files, ${found.length} finding${found.length === 1 ? '' : 's'}`);
  }
  process.exit(found.length ? 1 : 0);
}
