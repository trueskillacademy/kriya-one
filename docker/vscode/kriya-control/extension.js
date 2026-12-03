// Kriya control: the assistant's hand in this VS Code (server/vscode.ts, docs/kriya-one/vscode.md). Built into the
// image's code-server (lib/vscode/extensions/kriya-control), never from a marketplace; no dependencies.
//
// It long-polls the Kriya server for the commands meant for this window (the folder it has open), runs them with VS
// Code's own commands and says how each went:
//   {type: 'open', file, line?, column?}                → the file in an editor, the line in the middle of it
//   {type: 'diff', title, pairs: [{original, modified}]} → one diff editor (one pair) or the multi-file changes view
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

async function run(cmd) {
  if (cmd.type === 'open') {
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(cmd.file));
    const line = Math.max(0, Math.min(doc.lineCount - 1, (Number(cmd.line) || 1) - 1));
    const col = Math.max(0, (Number(cmd.column) || 1) - 1);
    const pos = new vscode.Position(line, col);
    const ed = await vscode.window.showTextDocument(doc, { preview: false, selection: new vscode.Range(pos, pos) });
    ed.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
    return { opened: cmd.file, line: line + 1 };
  }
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

function activate(context) {
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(SCHEME, provider));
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
            result = { ok: true, ...(await run(cmd)) };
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
