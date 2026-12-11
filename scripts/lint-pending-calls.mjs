#!/usr/bin/env node
// NAT-FV1 Layer 1: the first run's route-auth contract, checked on the source (TypeScript's parser, no type check).
// While no password is set ("pending"), the server must never answer a page with 401 (web/one/core.js would go to
// /login, which the pending server sends back to /setup: the dark-mode livelock, F1/F3), and the page code that runs
// while pending must only call the routes that are open then. specs/authTheme.qnt proves the design; this keeps the
// code on it. Rules (each finding names one):
//   server/one.ts route()
//     pending-gate-missing         no `!s.password` gate answering 409 code 'pending' before the sign-in check
//     route-before-pending-gate    an /api/one/* route handled before that gate that isn't open while pending
//     401-reachable-while-pending  a 401 answer before the gate on a path the pending server lets through
//     pending-409-without-code     a pending-state 409 without code 'pending' (the page can't tell it apart)
//     password-claim-not-atomic    POST /api/one/setup/password awaits before claiming the first run (F7)
//   web/one/core.js api()
//     pending-may-navigate         no 409 'pending' throw before the 401 branch, or a navigation outside the 401 branch
//   pages that run while pending (web/one.js and every module it imports; the theme kit)
//     gated-call-while-pending     a call to a signed-in route from code that runs while pending (module top level,
//                                  listeners added at the top level, the theme save callback, the password step, the
//                                  first load), unless it only runs once the signed-in state S is there (`S ? …`,
//                                  `if (S) …`, `S && …`). A call that may run while pending on purpose (its 409 'pending'
//                                  answer ignored) carries `pending-calls: allow (why)` in a comment on its line.
//     kit-calls-server             web/kit/theme.js or web/themeprefs.js calling the server itself
//     setmode-writes-saved-mirror  theme.js setMode() writing <meta ts-theme-saved> (F2)
//     mirror-without-2xx           themeprefs.js writing the meta other than after a save that answered
// Run: node scripts/lint-pending-calls.mjs [--json]. `npm run lint` runs it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Routes a pending server answers (the rest: 409 'pending'). */
export const PENDING_OPEN_API = new Set(['/api/one/status', '/api/one/setup/password', '/api/one/shutdown']);
/** What server/one.ts OPEN_WHILE_PENDING lets through to route()'s later checks. */
const openWhilePending = (p) => p === '/setup' || p.startsWith('/api/one/') || p.startsWith('/ui/') || p === '/vendor/marked.js' || p === '/favicon.ico';
/** Functions whose bodies run while pending, by file (besides every module's top level and keepTheme's callback). */
export const PENDING_ENTRIES = { 'web/one/setup.js': ['passwordSetup'], 'web/one/state.js': ['load'], 'web/one.js': ['start'] };
const CALLS = new Set(['api', 'panelCall', 'nativeFetch', 'fetch']);

const parse = (file, src) => ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS);
const lineOf = (sf, node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
function walk(node, fn) {
  fn(node);
  ts.forEachChild(node, (c) => walk(c, fn));
}
const isFn = (n) => ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isMethodDeclaration(n);
const fnName = (n) => (n.name && ts.isIdentifier(n.name) ? n.name.text : ts.isVariableDeclaration(n.parent) && ts.isIdentifier(n.parent.name) ? n.parent.name.text : '');
/** The string a path argument starts with ('…' or `…${`), or null. */
function pathPrefix(arg) {
  if (!arg) return null;
  if (ts.isStringLiteralLike(arg)) return arg.text;
  if (ts.isTemplateExpression(arg)) return arg.head.text;
  return null;
}
const mentions = (node, name) => {
  let hit = false;
  walk(node, (n) => {
    if (ts.isIdentifier(n) && n.text === name) hit = true;
  });
  return hit;
};

// ---------------------------------------------------------------- server/one.ts

export function lintServer(src, file = 'server/one.ts') {
  const out = [];
  const add = (rule, node, msg) => out.push({ file, line: node ? lineOf(sf, node) : 0, rule, msg });
  const sf = parse(file, src);
  let route = null;
  walk(sf, (n) => {
    if (!route && ts.isFunctionDeclaration(n) && n.name?.text === 'route') route = n;
  });
  if (!route?.body) return [{ file, line: 0, rule: 'pending-gate-missing', msg: 'no route() function in server/one.ts' }];

  // The gate: an `if` testing !s.password whose answer is a 409 with code 'pending', outside the early pending block.
  let gate = null;
  const ifs = [];
  walk(route.body, (n) => {
    if (ts.isIfStatement(n)) ifs.push(n);
  });
  for (const n of ifs) {
    const cond = n.expression.getText(sf);
    const body = n.thenStatement.getText(sf);
    if (/!s\.password\b/.test(cond) && /\b409\b/.test(body) && /code:\s*'pending'/.test(body) && /p\s*!==\s*'\/api\/one\/setup\/password'/.test(cond)) {
      gate = n;
      break;
    }
  }
  if (!gate) add('pending-gate-missing', route, "route() has no `if (!s.password && p !== '/api/one/setup/password')` answering 409 { code: 'pending' } before the sign-in check");
  const gatePos = gate ? gate.getStart(sf) : Infinity;

  // The 401 sign-in check must come after the gate.
  for (const n of ifs) {
    const body = n.thenStatement.getText(sf);
    if (!/\b401\b/.test(body) || n.getStart(sf) > gatePos) continue;
    // A 401 before the gate: only on a path the pending server never lets this far.
    const lits = [...n.expression.getText(sf).matchAll(/p\s*===\s*'([^']+)'/g)].map((m) => m[1]);
    const enclosing = [];
    for (let a = n.parent; a && a !== route; a = a.parent) if (ts.isIfStatement(a)) enclosing.push(...[...a.expression.getText(sf).matchAll(/p\s*===\s*'([^']+)'/g)].map((m) => m[1]));
    const paths = [...lits, ...enclosing];
    if (!paths.length || paths.some(openWhilePending)) add('401-reachable-while-pending', n, `a 401 answer before the pending gate${paths.length ? ` for ${paths.join(', ')}` : ''}: a pending page would go to /login`);
  }

  // /api/one/* routes handled before the gate must be open while pending.
  for (const n of ifs) {
    if (n.getStart(sf) >= gatePos) continue;
    for (const m of n.expression.getText(sf).matchAll(/p\s*===\s*'(\/api\/one\/[^']*)'/g)) {
      if (!PENDING_OPEN_API.has(m[1])) add('route-before-pending-gate', n, `${m[1]} is handled before the pending gate but is not open while pending (${[...PENDING_OPEN_API].join(', ')})`);
    }
  }

  // Every 409 of the `if (!s.password) { … }` block carries code 'pending'.
  for (const n of ifs) {
    if (n.expression.getText(sf).trim() !== '!s.password') continue;
    walk(n.thenStatement, (c) => {
      if (ts.isCallExpression(c) && /\.json$/.test(c.expression.getText(sf)) && c.arguments[1]?.getText(sf) === '409' && !/code:\s*'pending'/.test(c.arguments[2]?.getText(sf) ?? '')) add('pending-409-without-code', c, "a pending-state 409 without code: 'pending'");
    });
  }

  // F7: the first-run claim is taken before the handler's first await.
  const pw = ifs.find((n) => /p\s*===\s*'\/api\/one\/setup\/password'/.test(n.expression.getText(sf)) && /method\s*===\s*'POST'/.test(n.expression.getText(sf)));
  if (!pw) add('password-claim-not-atomic', route, 'no POST /api/one/setup/password handler found');
  else {
    let firstAwait = Infinity;
    let claim = Infinity;
    let flag = '';
    walk(pw.thenStatement, (c) => {
      if (ts.isAwaitExpression(c)) firstAwait = Math.min(firstAwait, c.getStart(sf));
      if (ts.isBinaryExpression(c) && c.operatorToken.kind === ts.SyntaxKind.EqualsToken && c.right.kind === ts.SyntaxKind.TrueKeyword && /claim/i.test(c.left.getText(sf)) && c.getStart(sf) < claim) {
        claim = c.getStart(sf);
        flag = c.left.getText(sf);
      }
    });
    // …and refused while another claim holds it: an `if (<flag>) throw` before the claim.
    let refused = false;
    walk(pw.thenStatement, (c) => {
      if (ts.isIfStatement(c) && c.getStart(sf) < claim && flag && c.expression.getText(sf).split(/[^\w.$]+/).includes(flag) && (ts.isThrowStatement(c.thenStatement) || /\bthrow\b|\breturn\b/.test(c.thenStatement.getText(sf)))) refused = true;
    });
    if (!(claim < firstAwait) || !refused) add('password-claim-not-atomic', pw, 'the first-run password claim (`if (claiming…) throw …; claiming… = true`) must come before the first await: two concurrent posts could both pass the check');
  }
  return out;
}

// ---------------------------------------------------------------- web/one/core.js

export function lintCore(src, file = 'web/one/core.js') {
  const out = [];
  const sf = parse(file, src);
  let api = null;
  walk(sf, (n) => {
    if (!api && ts.isFunctionDeclaration(n) && n.name?.text === 'api') api = n;
  });
  if (!api?.body) return [{ file, line: 0, rule: 'pending-may-navigate', msg: 'no api() function' }];
  let pendingThrow = Infinity;
  let first401 = Infinity;
  walk(api.body, (n) => {
    if (!ts.isIfStatement(n)) return;
    const cond = n.expression.getText(sf);
    if (/\b409\b/.test(cond) && /'pending'/.test(cond) && ts.isThrowStatement(n.thenStatement)) pendingThrow = Math.min(pendingThrow, n.getStart(sf));
    if (/status\s*===\s*401/.test(cond)) first401 = Math.min(first401, n.getStart(sf));
  });
  if (!(pendingThrow < first401)) out.push({ file, line: lineOf(sf, api), rule: 'pending-may-navigate', msg: "api() must throw on 409 { code: 'pending' } before its 401 branch (and never navigate on it)" });
  walk(api.body, (n) => {
    const nav = (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && /^(window\.)?location(\.href)?$/.test(n.left.getText(sf)))
      || (ts.isCallExpression(n) && /^(window\.)?location\.(assign|replace)$/.test(n.expression.getText(sf)));
    if (!nav) return;
    let in401 = false;
    for (let a = n.parent; a && a !== api; a = a.parent) if (ts.isIfStatement(a) && /status\s*===\s*401/.test(a.expression.getText(sf))) in401 = true;
    if (!in401) out.push({ file, line: lineOf(sf, n), rule: 'pending-may-navigate', msg: 'api() navigates outside its 401 branch' });
  });
  return out;
}

// ---------------------------------------------------------------- the pages that run while pending

/** web/one.js and every module of web/ it imports (statically), as repo-relative paths. */
export function pendingClosure(read, entry = 'web/one.js') {
  const seen = new Set();
  const todo = [entry];
  while (todo.length) {
    const f = todo.pop();
    if (seen.has(f)) continue;
    const src = read(f);
    if (src === null) continue;
    seen.add(f);
    for (const m of src.matchAll(/(?:^|[\n;])[ \t]*(?:import|export)\s+(?:[^'";]*?\sfrom\s*)?['"]([^'"\n]+)['"]/g)) {
      const spec = m[1];
      const rel = spec.startsWith('/ui/') ? `web/${spec.slice(4)}` : spec.startsWith('.') ? path.posix.normalize(path.posix.join(path.posix.dirname(f), spec)) : null;
      if (rel && rel.startsWith('web/') && rel.endsWith('.js')) todo.push(rel);
    }
  }
  return [...seen].sort();
}

/** Is `node` only reached once S (the signed-in state) is there? */
function guardedByS(node, sf, stop) {
  for (let c = node, a = node.parent; a && a !== stop; c = a, a = a.parent) {
    if (ts.isConditionalExpression(a) && c === a.whenTrue && mentions(a.condition, 'S')) return true;
    if (ts.isIfStatement(a) && c === a.thenStatement && mentions(a.expression, 'S') && !/!\s*S\b/.test(a.expression.getText(sf))) return true;
    if (ts.isBinaryExpression(a) && a.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && c === a.right && mentions(a.left, 'S')) return true;
  }
  return false;
}

const ALLOW = /pending-calls:\s*allow\b/;

export function lintPendingModule(src, file) {
  const out = [];
  const sf = parse(file, src);
  const entries = new Set(PENDING_ENTRIES[file] ?? []);
  const lines = src.split('\n');
  // Listeners added at the module's top level run on the pending page too (focus, visibilitychange, online, …).
  const listeners = new Set();
  for (const st of sf.statements) {
    walk(st, (n) => {
      if (!ts.isCallExpression(n) || !/(^|\.)addEventListener$/.test(n.expression.getText(sf))) return;
      for (let a = n.parent; a && a !== sf; a = a.parent) if (isFn(a)) return; // not top level
      const cb = n.arguments[1];
      if (cb && ts.isIdentifier(cb)) entries.add(cb.text);
      else if (cb && isFn(cb)) listeners.add(cb);
    });
  }
  walk(sf, (n) => {
    if (!ts.isCallExpression(n) || !ts.isIdentifier(n.expression) || !CALLS.has(n.expression.text)) return;
    const p = pathPrefix(n.arguments[0]);
    if (!p || !p.startsWith('/api/') || PENDING_OPEN_API.has(p)) return;
    // Where does it run? The module's top level, an entry function, or keepTheme's save callback: while pending.
    let pending = true;
    let why = 'the module top level';
    for (let a = n.parent; a; a = a.parent) {
      if (!isFn(a)) continue;
      const name = fnName(a);
      const argOfKeepTheme = ts.isCallExpression(a.parent) && a.parent.expression.getText(sf) === 'keepTheme';
      if (listeners.has(a)) {
        why = 'a listener the module adds at load';
        break;
      }
      if (argOfKeepTheme) {
        why = "keepTheme's save callback (it runs on the pending page's theme flips)";
        break;
      }
      if (entries.has(name)) {
        why = `${name}() (it runs while pending)`;
        break;
      }
      // Any other function: runs when something calls it; only the top level and the entries are known to be pending.
      // Nested functions of an entry are reached through the loop (an arrow inside passwordSetup counts as it).
      const outer = (() => {
        for (let b = a.parent; b; b = b.parent) if (isFn(b) && (entries.has(fnName(b)) || (ts.isCallExpression(b.parent) && b.parent.expression.getText(sf) === 'keepTheme'))) return b;
        return null;
      })();
      if (outer) {
        why = `a function inside ${fnName(outer) || "keepTheme's callback"}()`;
        break;
      }
      pending = false;
      break;
    }
    if (!pending || guardedByS(n, sf, sf) || ALLOW.test(lines[lineOf(sf, n) - 1] ?? '')) return;
    out.push({ file, line: lineOf(sf, n), rule: 'gated-call-while-pending', msg: `${n.expression.text}('${p}…') runs in ${why} and ${p} needs a sign-in: guard it with S (S ? … : …) or call it only once signed in` });
  });
  return out;
}

export function lintKit(themeSrc, prefsSrc) {
  const out = [];
  for (const [file, src] of [['web/kit/theme.js', themeSrc], ['web/themeprefs.js', prefsSrc]]) {
    const sf = parse(file, src);
    walk(sf, (n) => {
      if ((ts.isCallExpression(n) && /^(window\.)?fetch$|XMLHttpRequest|sendBeacon/.test(n.expression.getText(sf))) || (ts.isStringLiteralLike(n) && n.text.startsWith('/api/'))) out.push({ file, line: lineOf(sf, n), rule: 'kit-calls-server', msg: 'the theme kit runs on pending pages: it saves through the page\'s own save callback, never by calling the server' });
    });
  }
  {
    const file = 'web/kit/theme.js';
    const sf = parse(file, themeSrc);
    walk(sf, (n) => {
      if (ts.isFunctionDeclaration(n) && n.name?.text === 'setMode' && /ts-theme-saved/.test(n.body?.getText(sf) ?? '')) out.push({ file, line: lineOf(sf, n), rule: 'setmode-writes-saved-mirror', msg: 'setMode() must not write <meta ts-theme-saved>: it mirrors what the server kept (F2)' });
    });
  }
  {
    const file = 'web/themeprefs.js';
    const sf = parse(file, prefsSrc);
    walk(sf, (n) => {
      if (!ts.isCallExpression(n) || !/\.setAttribute$/.test(n.expression.getText(sf)) || pathPrefix(n.arguments[0]) !== 'content') return;
      // Inside a function of the save's answer (its first parameter), under an `if` on that answer.
      let ok = false;
      for (let a = n.parent; a && !ok; a = a.parent) {
        if (!isFn(a) || !a.parameters.length) continue;
        const param = a.parameters[0].name.getText(sf);
        for (let b = n.parent; b && b !== a; b = b.parent) if ((ts.isIfStatement(b) || ts.isConditionalExpression(b) || ts.isBinaryExpression(b)) && mentions(ts.isIfStatement(b) ? b.expression : ts.isConditionalExpression(b) ? b.condition : b.left, param)) ok = true;
      }
      if (!ok) out.push({ file, line: lineOf(sf, n), rule: 'mirror-without-2xx', msg: '<meta ts-theme-saved> may change only after the save answered (a 2xx body), never for a skipped or failed save (F2)' });
    });
  }
  return out;
}

// ---------------------------------------------------------------- all of it

export function lintAll(read = (f) => (fs.existsSync(path.join(REPO, f)) ? fs.readFileSync(path.join(REPO, f), 'utf8') : null)) {
  const findings = [...lintServer(read('server/one.ts') ?? ''), ...lintCore(read('web/one/core.js') ?? '')];
  const closure = pendingClosure(read);
  for (const f of closure) findings.push(...lintPendingModule(read(f), f));
  findings.push(...lintKit(read('web/kit/theme.js') ?? '', read('web/themeprefs.js') ?? ''));
  return { findings, modules: closure.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { findings, modules } = lintAll();
  if (process.argv.includes('--json')) process.stdout.write(`${JSON.stringify({ findings, modules }, null, 2)}\n`);
  else {
    for (const f of findings) console.error(`${f.file}:${f.line}: [${f.rule}] ${f.msg}`);
    console.log(`lint-pending-calls: ${findings.length} finding${findings.length === 1 ? '' : 's'} (server/one.ts route(), web/one/core.js api(), ${modules} modules of the pending page, the theme kit)`);
  }
  process.exit(findings.length ? 1 : 0);
}
