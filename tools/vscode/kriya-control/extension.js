// Kriya control: the assistant's hand in this VS Code (server/vscode.ts, docs/kriya-one/vscode.md). Built into the
// image's code-server (lib/vscode/extensions/kriya-control), never from a marketplace; no dependencies.
//
// It long-polls the Kriya server for the commands meant for this window (the folder it has open), runs them with VS
// Code's own commands and says how each went:
//   {type: 'open', file, line?, column?}                → the file in an editor, the line in the middle of it
//   {type: 'diff', title, pairs: [{original, modified}]} → one diff editor (one pair) or the multi-file changes view
//   {type: 'run', command, args}                         → any VS Code command, or a helper (kriya.reveal,
//                                                           kriya.breakpoint, kriya.debug, kriya.waitForStop): code_run
//   {type: 'state'}                                      → what VS Code shows: code_state
//   {type: 'leave'}                                      → another folder comes next: answered once no edit would be lost
// A side of a diff is {kind: 'file', path} (the file on disk, editable), {kind: 'git', repo, sha, path} (`git show
// sha:path`, read only) or {kind: 'empty'} (an added or deleted file's missing side).
// It also applies the panel's theme (light, dark or the system's) the server passes on with every answer.
// The server's address and this code-server's key come in its environment (KRIYA_VSCODE_API, KRIYA_VSCODE_KEY): set
// by the server when it starts code-server, inherited by the extension host. Without them it does nothing.
'use strict';
const vscode = require('vscode');
const { execFile } = require('node:child_process');

const SCHEME = 'kriya-base';
const MAX_SHOW = 64 * 1024 * 1024;

/**
 * A read-only side of a diff as a URI: the file's own path (the tab's name, the language, and the changes view pairs it
 * with the file instead of calling it a rename), the rest in the query.
 */
function baseUri(side) {
  const p = side.abs || `/${String(side.kind === 'git' ? side.path : side.label || 'empty').replace(/^\/+/, '')}`;
  return vscode.Uri.from({ scheme: SCHEME, path: p, query: JSON.stringify(side) });
}

function sideUri(side) {
  if (side && side.kind === 'file') return vscode.Uri.file(side.path);
  return baseUri(side && side.kind === 'git' ? side : { kind: 'empty', label: side && side.label, abs: side && side.abs });
}

function gitShow(repo, sha, file) {
  return new Promise((resolve) => {
    execFile('git', ['-c', 'safe.directory=*', '-C', repo, 'show', `${sha}:${file}`], { maxBuffer: MAX_SHOW, encoding: 'utf8' }, (err, out) => resolve(err ? '' : out));
  });
}

const provider = {
  async provideTextDocumentContent(uri) {
    let side;
    try {
      side = JSON.parse(uri.query);
    } catch {
      return '';
    }
    if (side.kind === 'git' && typeof side.repo === 'string' && /^[0-9a-f]{7,64}$/.test(String(side.sha))) return gitShow(side.repo, side.sha, String(side.path));
    return '';
  },
};

/**
 * The panel's theme: 'system' (follow the browser's light / dark: window.autoDetectColorScheme) or the panel's own
 * 'light' / 'dark' (the preferred light / dark theme, set). User settings: every window of this VS Code follows.
 */
async function applyTheme(mode) {
  const cfg = vscode.workspace.getConfiguration();
  const G = vscode.ConfigurationTarget.Global;
  if (mode === 'system') return cfg.update('window.autoDetectColorScheme', true, G);
  const want = cfg.get(mode === 'dark' ? 'workbench.preferredDarkColorTheme' : 'workbench.preferredLightColorTheme') || (mode === 'dark' ? 'Default Dark Modern' : 'Default Light Modern');
  await cfg.update('window.autoDetectColorScheme', false, G);
  if (cfg.get('workbench.colorTheme') !== want) await cfg.update('workbench.colorTheme', want, G);
}

// ---------------------------------------------------------------- code_run / code_state (VSC2)
// {type: 'run', command, args}: vscode.commands.executeCommand(command, ...args), or one of the helpers (kriya.*), and
// the result made JSON-safe. The server has already checked the command against its denylist (server/vscodecmds.ts)
// and every file in the arguments; this side only runs it. Arguments may name VS Code values as JSON:
// {"$uri": "/abs/path"}, {"$position": [line, column]}, {"$range": [line, column, endLine, endColumn]} (1-based).
// {type: 'state'}: what VS Code shows now (folders, the active editor and selection, tabs, diagnostics, the debugger).

const MAX_TEXT = 4096;
const MAX_JSON = 32 * 1024;

function revive(v, depth = 0) {
  if (depth > 8) return v;
  if (Array.isArray(v)) return v.map((x) => revive(x, depth + 1));
  if (v && typeof v === 'object') {
    if (typeof v.$uri === 'string') return vscode.Uri.file(v.$uri);
    if (Array.isArray(v.$position)) return new vscode.Position(Math.max(0, (Number(v.$position[0]) || 1) - 1), Math.max(0, (Number(v.$position[1]) || 1) - 1));
    if (Array.isArray(v.$range)) {
      const [a, b, c, d] = v.$range.map((n) => Number(n) || 1);
      return new vscode.Range(a - 1, b - 1, (c ?? a) - 1, (d ?? b) - 1);
    }
    const o = {};
    for (const [k, x] of Object.entries(v)) o[k] = revive(x, depth + 1);
    return o;
  }
  return v;
}

/** A command's result as JSON: URIs as paths, positions 1-based, no functions or cycles, cut at 32 KB. */
function safe(v, depth = 0, seen = new WeakSet()) {
  if (v === undefined || v === null || typeof v === 'function' || typeof v === 'symbol') return null;
  if (typeof v === 'string') return v.length > MAX_TEXT ? `${v.slice(0, MAX_TEXT)}…` : v;
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  if (typeof v === 'bigint') return String(v);
  if (v instanceof vscode.Uri) return v.scheme === 'file' ? v.fsPath : v.toString();
  if (v instanceof vscode.Position) return { line: v.line + 1, column: v.character + 1 };
  if (v instanceof vscode.Range) return { start: safe(v.start), end: safe(v.end) };
  if (v instanceof vscode.Location) return { file: safe(v.uri), range: safe(v.range) };
  if (depth > 5) return '…';
  if (typeof v !== 'object') return String(v);
  if (seen.has(v)) return '[circular]';
  seen.add(v);
  if (Array.isArray(v)) return v.slice(0, 200).map((x) => safe(x, depth + 1, seen));
  if (v.uri instanceof vscode.Uri && typeof v.lineCount === 'number') return { file: safe(v.uri), language: v.languageId, lines: v.lineCount }; // a TextDocument
  if (v.document && v.selection instanceof vscode.Selection) return { file: safe(v.document.uri), line: v.selection.active.line + 1 }; // a TextEditor
  const o = {};
  let n = 0;
  for (const k of Object.keys(v)) {
    if (n++ >= 100) break;
    const x = v[k];
    if (typeof x !== 'function') o[k] = safe(x, depth + 1, seen);
  }
  return o;
}

function capJson(v) {
  const s = JSON.stringify(v ?? null);
  return s.length <= MAX_JSON ? v ?? null : { truncated: true, json: s.slice(0, MAX_JSON) };
}

const rel = (p) => {
  const f = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  return f && p.startsWith(f + '/') ? p.slice(f.length + 1) : p;
};

// ---- the debugger: which sessions are stopped (the adapter's stopped / continued events) and where.
const sessions = new Map(); // id → {session, stopped: {threadId, reason} | null}
let stopGen = 0; // bumped on every stop and every end of a session
const stopWaiters = new Set();
const bump = () => {
  stopGen++;
  for (const f of [...stopWaiters]) f();
};

function trackDebug(context) {
  context.subscriptions.push(
    vscode.debug.onDidStartDebugSession((s) => sessions.set(s.id, sessions.get(s.id) ?? { session: s, stopped: null })),
    vscode.debug.onDidTerminateDebugSession((s) => {
      sessions.delete(s.id);
      bump();
    }),
    vscode.debug.registerDebugAdapterTrackerFactory('*', {
      createDebugAdapterTracker(session) {
        return {
          onDidSendMessage(m) {
            if (!m || m.type !== 'event') return;
            const e = sessions.get(session.id) ?? { session, stopped: null };
            sessions.set(session.id, e);
            if (m.event === 'stopped') {
              e.stopped = { threadId: m.body?.threadId, reason: m.body?.reason ?? 'stopped' };
              bump();
            } else if (m.event === 'continued') e.stopped = null;
            else if (m.event === 'terminated' || m.event === 'exited') {
              e.stopped = null;
              bump();
            }
          },
        };
      },
    }),
  );
}

/** Wait (up to ms) for the debugger to stop again or a session to end; true if it did. */
function waitStop(from, ms) {
  if (stopGen > from) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = () => {
      if (stopGen <= from) return;
      clearTimeout(t);
      stopWaiters.delete(done);
      resolve(true);
    };
    const t = setTimeout(() => (stopWaiters.delete(done), resolve(false)), ms);
    stopWaiters.add(done);
  });
}

/** A frame's source as a path: js-debug in code-server says vscode-remote://<host>/abs/path. */
function framePath(src) {
  const p = src?.path ?? src?.name ?? null;
  if (!p || !/^[a-z][\w+.-]*:\/\//i.test(p)) return p;
  try {
    const u = vscode.Uri.parse(p);
    return u.scheme === 'file' || u.scheme === 'vscode-remote' ? u.path : p;
  } catch {
    return p;
  }
}

async function debugState() {
  const all = [...sessions.values()];
  // Every session started (onDidStartDebugSession) and not ended yet; activeDebugSession can stay set for a while
  // after the last one ended.
  if (!all.length) return null;
  const active = vscode.debug.activeDebugSession;
  // The stopped session (js-debug stops in a child session), the active one first.
  const mine = active ? sessions.get(active.id) : null;
  const e = (mine?.stopped ? mine : null) ?? all.find((x) => x.stopped) ?? mine ?? (active ? { session: active, stopped: null } : all[0]);
  const s = e.session;
  const out = { name: s.name, type: s.type, stopped: !!e.stopped, sessions: all.length };
  if (e.stopped) {
    out.reason = e.stopped.reason;
    try {
      const st = await s.customRequest('stackTrace', { threadId: e.stopped.threadId, startFrame: 0, levels: 1 });
      const f = st?.stackFrames?.[0];
      if (f) out.frame = { name: f.name, file: framePath(f.source), line: f.line, column: f.column };
    } catch (err) {
      out.frame = null;
      out.frame_error = String(err?.message ?? err);
    }
  }
  return out;
}

function findBreakpoint(file, line) {
  return vscode.debug.breakpoints.find((b) => b instanceof vscode.SourceBreakpoint && b.location.uri.fsPath === file && b.location.range.start.line === line - 1);
}

const breakpointList = () =>
  vscode.debug.breakpoints
    .filter((b) => b instanceof vscode.SourceBreakpoint)
    .slice(0, 50)
    .map((b) => ({ file: b.location.uri.fsPath, line: b.location.range.start.line + 1, enabled: b.enabled, ...(b.condition ? { condition: b.condition } : {}) }));

async function openAt(file, lineNo, column) {
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
  const line = Math.max(0, Math.min(doc.lineCount - 1, (Number(lineNo) || 1) - 1));
  const col = Math.max(0, (Number(column) || 1) - 1);
  const pos = new vscode.Position(line, col);
  const ed = await vscode.window.showTextDocument(doc, { preview: false, selection: new vscode.Range(pos, pos) });
  ed.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
  return { opened: file, line: line + 1 };
}

const QUICK = {
  node: (program, folder, a) => ({ type: 'node', request: 'launch', name: `Kriya: node ${rel(program)}`, program, cwd: folder, args: a.args ?? [], stopOnEntry: !!a.stopOnEntry, skipFiles: ['<node_internals>/**'] }),
  python: (program, folder, a) => ({ type: 'debugpy', request: 'launch', name: `Kriya: python ${rel(program)}`, program, cwd: folder, args: a.args ?? [], stopOnEntry: !!a.stopOnEntry, console: 'internalConsole' }),
};

const helpers = {
  async 'kriya.reveal'(a) {
    return openAt(String(a.file), a.line, a.column);
  },
  async 'kriya.breakpoint'(a) {
    const file = String(a.file);
    const line = Math.max(1, Number(a.line) || 1);
    const had = findBreakpoint(file, line);
    const want = a.on === undefined || a.on === true ? true : a.on === false ? false : !had;
    if (want && !had) vscode.debug.addBreakpoints([new vscode.SourceBreakpoint(new vscode.Location(vscode.Uri.file(file), new vscode.Position(line - 1, 0)), true, a.condition ? String(a.condition) : undefined)]);
    if (!want && had) vscode.debug.removeBreakpoints([had]);
    return { file, line, on: want, breakpoints: breakpointList() };
  },
  async 'kriya.debug'(a) {
    const wf = vscode.workspace.workspaceFolders?.[0];
    let config = a.name ? String(a.name) : a.config && typeof a.config === 'object' ? a.config : null;
    if (!config) {
      const kind = a.kind ?? (/\.py$/.test(String(a.program ?? '')) ? 'python' : 'node');
      if (!a.program || !QUICK[kind]) throw new Error('give name (a launch configuration in .vscode/launch.json), config (a launch configuration), or program (a .js or .py file) with kind node or python');
      config = QUICK[kind](String(a.program), wf?.uri.fsPath, a);
    }
    const from = stopGen;
    const ok = await vscode.debug.startDebugging(wf, config);
    if (!ok) throw new Error(`VS Code did not start ${typeof config === 'string' ? `"${config}"` : `a ${config.type} session`} (no such launch configuration, or no debugger for that type in this VS Code${config.type === 'debugpy' ? ': Python debugging needs the Python Debugger extension, which the user installs from VS Code → Extensions' : ''})`);
    const stopped = await waitStop(from, Math.min(30_000, Number(a.wait_ms) || 8000));
    return { started: true, waited_for_stop: stopped, debug: await debugState() };
  },
  async 'kriya.waitForStop'(a) {
    const stopped = await waitStop(stopGen, Math.min(30_000, Number(a.wait_ms) || 10_000));
    return { stopped, debug: await debugState() };
  },
};

/** Debug commands that move the program: their result waits (up to 5 s) for the next stop, so it says where it is. */
const MOVES = /^(workbench\.action\.debug\.(start|run|restart|continue|stepOver|stepInto|stepOut|stepBack|reverseContinue|pause|stop|disconnect|selectandstart)|editor\.debug\.action\.(runToCursor|stepIntoTargets|jumpToCursor))$/;

// What Restricted Mode (workspace trust off for the folder: red team 0.4.11 M2) doesn't run: debugging (launch.json
// runs programs) and tasks. The user trusts the folder in VS Code itself; the trust page is shown for that.
const NEEDS_TRUST = /^(kriya\.debug|workbench\.action\.debug\.(start|run|selectandstart|restart))$/;

async function runCommand(cmd) {
  const args = Array.isArray(cmd.args) ? cmd.args : [];
  if (NEEDS_TRUST.test(cmd.command) && !vscode.workspace.isTrusted) {
    await vscode.commands.executeCommand('workbench.trust.manage').then(() => {}, () => {});
    throw new Error(`this folder is in VS Code's Restricted Mode (not trusted), where debugging doesn't run: ask the user to trust it in VS Code (its trust page is open now: "Trust"), then try again`);
  }
  const from = stopGen;
  let result;
  if (helpers[cmd.command]) result = await helpers[cmd.command](args[0] ?? {});
  else {
    const all = await vscode.commands.getCommands(false);
    if (!all.includes(cmd.command)) throw new Error(`there is no command "${cmd.command}" in this VS Code (an extension's command needs that extension installed and active)`);
    result = await vscode.commands.executeCommand(cmd.command, ...revive(args));
  }
  if (MOVES.test(cmd.command)) await waitStop(from, 5000);
  const ed = vscode.window.activeTextEditor;
  const dbg = await debugState();
  return {
    result: capJson(safe(result)),
    now: {
      editor: ed ? `${ed.document.uri.scheme === 'file' ? ed.document.uri.fsPath : ed.document.uri.toString()}:${ed.selection.active.line + 1}` : null,
      ...(dbg ? { debug: dbg.stopped ? `stopped at ${dbg.frame ? `${dbg.frame.file}:${dbg.frame.line}` : '?'} (${dbg.reason})` : `running (${dbg.name})` } : {}),
    },
  };
}

function tabInfo(t, g) {
  const i = t.input;
  let kind = 'other';
  let file = null;
  let extra = {};
  if (i instanceof vscode.TabInputText) (kind = 'text'), (file = i.uri.fsPath);
  else if (i instanceof vscode.TabInputTextDiff) (kind = 'diff'), (file = i.modified.scheme === 'file' ? i.modified.fsPath : i.modified.path), (extra = { original: safe(i.original) });
  else if (vscode.TabInputTextMultiDiff && i instanceof vscode.TabInputTextMultiDiff) kind = 'changes';
  else if (i instanceof vscode.TabInputNotebook) (kind = 'notebook'), (file = i.uri.fsPath);
  else if (i instanceof vscode.TabInputTerminal) kind = 'terminal';
  else if (i instanceof vscode.TabInputWebview) kind = 'webview';
  else if (i instanceof vscode.TabInputCustom) (kind = 'custom'), (file = i.uri.fsPath);
  else if (i && Array.isArray(i.textDiffs)) kind = 'changes';
  return { label: t.label, kind, ...(file ? { file } : {}), ...extra, ...(t.isActive ? { active: true } : {}), ...(t.isDirty ? { dirty: true } : {}), ...(g.isActive ? { group_active: true } : {}) };
}

async function state() {
  const ed = vscode.window.activeTextEditor;
  let active = null;
  let diagnostics = null;
  if (ed) {
    const sel = ed.selection;
    const text = sel.isEmpty ? '' : ed.document.getText(sel);
    active = {
      file: ed.document.uri.scheme === 'file' ? ed.document.uri.fsPath : ed.document.uri.toString(),
      language: ed.document.languageId,
      line: sel.active.line + 1,
      column: sel.active.character + 1,
      lines: ed.document.lineCount,
      ...(ed.document.isDirty ? { dirty: true } : {}),
      ...(sel.isEmpty ? {} : { selection: { start: safe(sel.start), end: safe(sel.end), text: text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) : text, ...(text.length > MAX_TEXT ? { truncated: text.length } : {}) } }),
    };
    const d = vscode.languages.getDiagnostics(ed.document.uri);
    const S = vscode.DiagnosticSeverity;
    const count = (s) => d.filter((x) => x.severity === s).length;
    diagnostics = {
      errors: count(S.Error),
      warnings: count(S.Warning),
      infos: count(S.Information) + count(S.Hint),
      first: d.slice(0, 20).map((x) => ({ line: x.range.start.line + 1, severity: ['error', 'warning', 'info', 'hint'][x.severity], message: String(x.message).slice(0, 200), ...(x.source ? { source: x.source } : {}) })),
    };
  }
  const tabs = vscode.window.tabGroups.all.flatMap((g) => g.tabs.map((t) => tabInfo(t, g))).slice(0, 60);
  const shown = vscode.window.tabGroups.all.map((g) => g.activeTab && tabInfo(g.activeTab, g)).filter(Boolean);
  const diff = shown.find((t) => t.kind === 'diff' || t.kind === 'changes') ?? null;
  return {
    folders: (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath),
    // false: Restricted Mode (workspace trust): no debugging or tasks until the user trusts the folder in VS Code.
    trusted: vscode.workspace.isTrusted,
    active_editor: active,
    visible_editors: vscode.window.visibleTextEditors.map((e) => ({ file: e.document.uri.scheme === 'file' ? e.document.uri.fsPath : e.document.uri.toString(), lines: e.visibleRanges[0] ? `${e.visibleRanges[0].start.line + 1}-${e.visibleRanges[0].end.line + 1}` : null })),
    tabs,
    diff_editor: diff ? { label: diff.label, kind: diff.kind, ...(diff.file ? { file: diff.file } : {}) } : null,
    diagnostics,
    debug: await debugState(),
    breakpoints: breakpointList(),
    terminals: vscode.window.terminals.map((t) => t.name),
  };
}

// ---- another folder is another page: this one goes. VS Code writes an edit down about a second after it was typed: to the
// file (auto save, on by default) or, with that off or for a file without a name, to its backup, which it opens again with
// the folder. An edit younger than that would be gone. Nothing is saved here that VS Code would not save itself.
const WRITTEN_MS = 2500;
let edited = 0; // when something was last typed
async function leave() {
  const dirty = () => vscode.workspace.textDocuments.filter((d) => d.isDirty);
  for (const end = Date.now() + 8000; dirty().length && Date.now() < Math.min(end, edited + WRITTEN_MS); ) await new Promise((r) => setTimeout(r, 50));
  return { unsaved: dirty().map((d) => (d.uri.scheme === 'file' ? d.uri.fsPath : d.uri.path)).slice(0, 20) };
}

async function run(cmd) {
  if (cmd.type === 'open') return openAt(cmd.file, cmd.line, cmd.column);
  if (cmd.type === 'run') return runCommand(cmd);
  if (cmd.type === 'state') return { state: await state() };
  if (cmd.type === 'leave') return leave();
  if (cmd.type === 'diff') {
    const pairs = Array.isArray(cmd.pairs) ? cmd.pairs : [];
    if (!pairs.length) return { shown: 0 };
    if (pairs.length === 1) {
      const p = pairs[0];
      await vscode.commands.executeCommand('vscode.diff', sideUri(p.original), sideUri(p.modified), cmd.title, { preview: false });
      return { shown: 1, view: 'diff' };
    }
    // The multi-file changes view (VS Code 1.86+): every file's diff in one scrolling editor.
    const resources = pairs.map((p) => [sideUri(p.modified.kind === 'file' ? p.modified : p.original), sideUri(p.original), sideUri(p.modified)]);
    try {
      await vscode.commands.executeCommand('vscode.changes', cmd.title, resources);
      return { shown: pairs.length, view: 'changes' };
    } catch (e) {
      await vscode.commands.executeCommand('vscode.diff', resources[0][1], resources[0][2], cmd.title, { preview: false });
      return { shown: 1, view: 'diff', note: `the changes view failed (${e.message}): the first file's diff instead` };
    }
  }
  throw new Error(`unknown command ${cmd.type}`);
}

const STILL = Symbol('still running');
/** How long a command may hold the loop: the debug helpers wait for a stop themselves (up to 30 s). */
const cmdTimeout = (cmd) => (cmd.type === 'run' && /^kriya\.(debug|waitForStop)$/.test(cmd.command) ? 35_000 : 15_000);

function activate(context) {
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(SCHEME, provider));
  trackDebug(context);
  context.subscriptions.push(vscode.workspace.onDidChangeTextDocument((e) => e.contentChanges.length && (edited = Date.now())));
  const api = process.env.KRIYA_VSCODE_API;
  const key = process.env.KRIYA_VSCODE_KEY;
  if (!api || !key) return;
  let stopped = false;
  context.subscriptions.push({ dispose: () => (stopped = true) });
  const folder = () => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '';
  const headers = { 'x-kriya-vscode': key, 'content-type': 'application/json' };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const win = require('node:crypto').randomBytes(6).toString('hex'); // this window, to the server
  let applied = ''; // the panel's theme this window has applied ('' at first: the server answers with it at once)
  (async () => {
    while (!stopped) {
      try {
        const r = await fetch(`${api}/api/vscode-ext/next?folder=${encodeURIComponent(folder())}&window=${win}&theme=${applied}`, { headers, signal: AbortSignal.timeout(40_000) });
        if (!r.ok) {
          await sleep(r.status === 401 ? 30_000 : 3000);
          continue;
        }
        const { commands = [], theme } = await r.json();
        if (theme && theme !== applied) {
          applied = theme;
          await applyTheme(theme).catch(() => {});
        }
        for (const cmd of commands) {
          let result;
          try {
            // A command that waits for the user (a quick pick, an input box) or a window nobody sees any more must not
            // hold this loop: after a while it is reported as still running, and the loop goes on.
            const r = await Promise.race([run(cmd), sleep(cmdTimeout(cmd)).then(() => STILL)]);
            result = r === STILL ? { ok: true, pending: true, note: `VS Code is still on it after ${cmdTimeout(cmd) / 1000} s (it may be waiting for the user: a prompt or a pick in VS Code)` } : { ok: true, ...r };
          } catch (e) {
            result = { ok: false, error: String(e && e.message ? e.message : e) };
          }
          await fetch(`${api}/api/vscode-ext/done`, { method: 'POST', headers, body: JSON.stringify({ id: cmd.id, ...result }) }).catch(() => {});
        }
      } catch {
        await sleep(3000);
      }
    }
  })();
}

module.exports = { activate, deactivate: () => {} };
