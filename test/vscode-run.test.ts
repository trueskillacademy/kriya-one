import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { tmpDir } from './harness.ts';

// code_run / code_state (VSC2, server/vscode.ts, server/vscodecmds.ts, docker/vscode/kriya-control): the denylist and
// the terminal-typing setting, the file arguments (only folders the assistant may see), the bridge protocol (one
// window, the newest with the folder open; a command nobody took is never delivered late), VS Code not on the canvas
// (said plainly, or opened again when closed), the audit log, the verbs' short descriptions and the tool notes.

const HOME = tmpDir('upa-vscode-run-');
const SHARED = tmpDir('upa-vscode-run-shared-');
const CS = tmpDir('upa-vscode-run-cs-');
process.env.UPA_HOME = HOME;
process.env.UPA_SHARED_DIR = SHARED;
process.env.UPA_FILE_ROOTS = SHARED;
process.env.UPA_TOOLS = 'vscode';
process.env.KRIYA_CODE_SERVER_DIR = CS;
process.env.UPA_VSCODE_WAIT_MS = '400';
fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
fs.mkdirSync(path.join(HOME, '.one'), { recursive: true });
fs.writeFileSync(path.join(HOME, '.one', 'secrets.json'), '{}');
fs.mkdirSync(path.join(CS, 'out', 'node'), { recursive: true });
fs.writeFileSync(path.join(CS, 'out', 'node', 'entry.js'), '');
fs.writeFileSync(path.join(CS, 'package.json'), JSON.stringify({ version: '4.146.0' }));
const PROJ = path.join(SHARED, 'proj');
fs.mkdirSync(PROJ, { recursive: true });
fs.writeFileSync(path.join(PROJ, 'app.js'), 'let a = 1;\nconsole.log(a);\n');

const cmds = await import('../server/vscodecmds.ts');
const vs = await import('../server/vscode.ts');
const { loadTools } = await import('../server/tools.ts');
const { verbsFor } = await import('../server/verbs.ts');
const { auditLog } = await import('../server/guard.ts');
const { referenceFiles } = await import('../server/master.ts');
const { oneSetting } = await import('../server/onesettingsreg.ts');
const canvas = await import('../server/canvas.ts');
const { store } = await import('../server/store.ts');
loadTools();
after(() => vs._reset());

const off = { terminalTyping: false };
const on = { terminalTyping: true };

describe('the denylist', () => {
  test('ordinary commands pass: the debugger, diff navigation, editor, terminal.new, any extension’s, the helpers', () => {
    for (const c of ['workbench.action.debug.start', 'workbench.action.debug.stepOver', 'workbench.action.debug.continue', 'editor.debug.action.toggleBreakpoint', 'workbench.action.compareEditor.nextChange', 'workbench.action.compareEditor.previousChange', 'workbench.action.terminal.new', 'workbench.action.terminal.focus', 'editor.action.formatDocument', 'git.stage', 'git.commit', 'workbench.view.extensions', 'workbench.action.reloadWindow', 'vscode.open', 'vscode.diff', 'eslint.executeAutofix', 'kriya.debug', 'kriya.breakpoint']) {
      assert.deepEqual(cmds.checkCommand(c, off), { ok: true }, c);
    }
  });

  test('terminal typing only with the setting on; the message says how to get it', () => {
    for (const c of ['workbench.action.terminal.sendSequence', 'workbench.action.terminal.runSelectedText', 'workbench.action.terminal.runActiveFile', 'workbench.action.terminal.paste', 'workbench.action.terminal.runRecentCommand']) {
      const v = cmds.checkCommand(c, off);
      assert.equal(v.ok, false, c);
      assert.match((v as any).reason, /Let the assistant type into VS Code's terminal/);
      assert.deepEqual(cmds.checkCommand(c, on), { ok: true }, c);
    }
  });

  test('always refused, whatever the setting: extensions, profiles, sync, accounts, remote/tunnels, other folders and windows, git push, internal, runCommands', () => {
    const refused: [string, RegExp][] = [
      ['workbench.extensions.installExtension', /extensions/],
      ['workbench.extensions.uninstallExtension', /extensions/],
      ['workbench.extensions.action.installVSIX', /extensions/],
      ['workbench.extensions.command.installFromVSIX', /extensions/],
      ['workbench.profiles.actions.importProfile', /profiles/],
      ['workbench.userDataSync.actions.turnOn', /sync/],
      ['workbench.action.accounts.signOut', /accounts/],
      ['remote-tunnels.turnOn', /remote/],
      ['workbench.action.remote.showMenu', /remote/],
      ['vscode.openFolder', /code_open/],
      ['workbench.action.files.openFolder', /code_open/],
      ['workbench.action.newWindow', /code_open/],
      ['workbench.action.closeWindow', /code_open/],
      ['workbench.action.quit', /code_open/],
      ['git.push', /guard/],
      ['git.clone', /guard/],
      ['git.publish', /guard/],
      ['_workbench.downloadResource', /internal/],
      ['runCommands', /once per command/],
      ['workbench.action.url.openUrl', /for the user/],
    ];
    for (const [c, why] of refused) {
      for (const p of [off, on]) {
        const v = cmds.checkCommand(c, p);
        assert.equal(v.ok, false, c);
        assert.match((v as any).reason, why, c);
        assert.ok((v as any).reason.startsWith(`${c} is refused`), c);
      }
    }
  });

  test('a command id is a command id', () => {
    for (const bad of ['', 'rm -rf /', 'a'.repeat(201), 42, null, 'x;y']) assert.equal(cmds.checkCommand(bad, on).ok, false, String(bad));
  });

  test('arguments: a list, JSON, not too long; no command: links; no outside URL to an opener; known helpers only', () => {
    assert.deepEqual(cmds.checkArgs('vscode.open', [{ $uri: '/x' }]), { ok: true });
    assert.equal(cmds.checkArgs('x', 'nope').ok, false);
    assert.match((cmds.checkArgs('editor.action.insertSnippet', [{ snippet: 'x', nested: ['command:workbench.action.quit'] }]) as any).reason, /command: link/);
    assert.match((cmds.checkArgs('vscode.open', ['https://evil.example']) as any).reason, /outside address/);
    assert.equal(cmds.checkArgs('workbench.action.findInFiles', [{ query: 'https://example.com' }]).ok, true, 'a URL as text to search is fine');
    assert.match((cmds.checkArgs('x', ['a'.repeat(70_000)]) as any).reason, /too long/);
    assert.match((cmds.checkArgs('kriya.eval', [{}]) as any).reason, /no helper kriya\.eval/);
  });

  test('file arguments: {$uri} anywhere and the helpers’ file / program', () => {
    assert.deepEqual(cmds.argPaths('vscode.diff', [{ $uri: '/a' }, { $uri: '/b' }, 'title']), ['/a', '/b']);
    assert.deepEqual(cmds.argPaths('kriya.breakpoint', [{ file: '/c', line: 3 }]), ['/c']);
    assert.deepEqual(cmds.argPaths('kriya.debug', [{ program: '/d.js' }]), ['/d.js']);
    assert.deepEqual(cmds.argPaths('x', [{ deep: [{ $uri: '/e' }] }]), ['/e']);
  });

  test('judge: files outside the folders the assistant can see are refused', () => {
    vs._reset();
    assert.deepEqual(vs.judge('kriya.reveal', [{ file: path.join(PROJ, 'app.js'), line: 1 }]), { ok: true });
    for (const f of [path.join(HOME, '.one', 'secrets.json'), '/etc/passwd', path.join(HOME, 'state')]) {
      const v = vs.judge('vscode.open', [{ $uri: f }]);
      assert.equal(v.ok, false, f);
      assert.match((v as any).reason, /not a file or folder the assistant can see/);
    }
  });
});

describe('code_run and code_state', () => {
  test('not on the canvas: said plainly; nothing queued', async () => {
    vs._reset();
    await assert.rejects(vs.codeRun({ command: 'workbench.action.debug.stepOver' }), (e: any) => e.status === 409 && /not open on the canvas: code_open/.test(e.message));
    await assert.rejects(vs.codeState(), /not open on the canvas/);
  });

  test('a refused command: 403 with the reason, nothing queued, and it is in the audit log', async () => {
    vs._reset();
    await vs.codeOpen({ folder: PROJ });
    await assert.rejects(vs.codeRun({ command: 'workbench.action.terminal.sendSequence', args: [{ text: 'rm -rf ~\r' }] }), (e: any) => e.status === 403 && /type into VS Code's terminal/.test(e.message));
    assert.deepEqual(await vs.takeFor(fs.realpathSync(PROJ), 10, 'w1'), []);
    const [e] = auditLog(1);
    assert.equal(e!.kind, 'verb');
    assert.equal(e!.tool, 'vscode');
    assert.equal(e!.action, 'code_run workbench.action.terminal.sendSequence');
    assert.equal(e!.result, 'refused');
    assert.match(e!.reason!, /terminal/);
  });

  test('the protocol: one window gets it (the newest with the folder), runs it, the verb returns its result; logged as allowed', async () => {
    vs._reset();
    const folder = fs.realpathSync(PROJ);
    await vs.codeOpen({ folder });
    // Two windows with the folder: an old one (a tab left behind) and the one the panel shows now.
    const oldWin = vs.poll(folder, 50, 'system', 'old');
    await oldWin;
    await new Promise((r) => setTimeout(r, 5));
    const newWin = vs.poll(folder, 2000, 'system', 'new');
    const oldAgain = vs.poll(folder, 300, 'system', 'old');
    const verb = vs.codeRun({ command: 'workbench.action.compareEditor.nextChange' });
    const got = await newWin;
    assert.equal(got.commands.length, 1);
    assert.deepEqual({ ...got.commands[0], id: undefined }, { id: undefined, type: 'run', command: 'workbench.action.compareEditor.nextChange', args: [] });
    assert.deepEqual((await oldAgain).commands, [], 'the old window never gets it');
    vs.report(got.commands[0]!.id, { ok: true, result: null, now: { editor: `${folder}/app.js:7` } });
    const r = await verb;
    assert.deepEqual(r, { command: 'workbench.action.compareEditor.nextChange', result: null, now: { editor: `${folder}/app.js:7` } });
    assert.equal(auditLog(1)[0]!.result, 'allowed');
    assert.equal(store.state.canvas.focus, r && (vs.currentItem()!.id), 'VS Code in front');
  });

  test('VS Code reports a failure: the verb says it plainly (422)', async () => {
    vs._reset();
    const folder = fs.realpathSync(PROJ);
    await vs.codeOpen({ folder });
    const w = vs.poll(folder, 2000, 'system', 'w');
    const verb = vs.codeRun({ command: 'no.such.command' });
    const got = await w;
    vs.report(got.commands[0]!.id, { ok: false, error: 'there is no command "no.such.command" in this VS Code' });
    await assert.rejects(verb, (e: any) => e.status === 422 && /could not run no\.such\.command: there is no command/.test(e.message));
  });

  test('nobody takes it within the wait: "nothing was done", and it is never delivered later', async () => {
    vs._reset();
    const folder = fs.realpathSync(PROJ);
    await vs.codeOpen({ folder });
    const r = (await vs.codeRun({ command: 'workbench.action.debug.stepOver' })) as any;
    assert.equal(r.delivery, 'queued');
    assert.match(r.note, /nothing was done/);
    assert.deepEqual(await vs.takeFor(folder, 10, 'late'), [], 'a step minutes late would surprise');
    const s = (await vs.codeState()) as any;
    assert.equal(s.running, false);
    assert.match(s.note, /no VS Code window answered/);
  });

  test('code_state returns what the extension says; it doesn’t bring VS Code to the front', async () => {
    vs._reset();
    const folder = fs.realpathSync(PROJ);
    const { item_id } = await vs.codeOpen({ folder });
    canvas.focusItem(null);
    const w = vs.poll(folder, 2000, 'system', 'w');
    const st = vs.codeState();
    const got = await w;
    assert.equal(got.commands[0]!.type, 'state');
    vs.report(got.commands[0]!.id, { ok: true, state: { folders: [folder], active_editor: { file: `${folder}/app.js`, line: 2 } } });
    const r = (await st) as any;
    assert.equal(r.item_id, item_id);
    assert.equal(r.running, true);
    assert.equal(r.active_editor.line, 2);
    assert.equal(store.state.canvas.focus, null);
  });

  test('VS Code closed on the canvas: code_run opens it again (in front) and runs it there', async () => {
    vs._reset();
    const folder = fs.realpathSync(PROJ);
    const { item_id } = await vs.codeOpen({ folder });
    canvas.closeItem(item_id);
    assert.ok(vs.currentItem()!.closed);
    const w = vs.poll(folder, 2000, 'system', 'w');
    const verb = vs.codeRun({ command: 'kriya.reveal', args: [{ file: path.join(folder, 'app.js'), line: 2 }] });
    const got = await w;
    vs.report(got.commands[0]!.id, { ok: true, result: { opened: 'x', line: 2 } });
    await verb;
    assert.equal(vs.currentItem()!.closed, false);
    assert.equal(store.state.canvas.focus, item_id);
  });

  test('a window that went away before it got the command: offered again', async () => {
    vs._reset();
    const folder = fs.realpathSync(PROJ);
    await vs.codeOpen({ folder });
    const c = vs.enqueue(folder, { type: 'state' }, Date.now(), true);
    await vs.poll(folder, 10, 'system', 'w');
    assert.ok(c.taken);
    // extRoute's "gone" path: the window's poll ended before the answer reached it.
    c.to.delete('w');
    c.taken = null;
    assert.equal((await vs.poll(folder, 10, 'system', 'w')).commands.length, 1);
  });
});

describe('the setting, the verbs, the notes', () => {
  test('terminal typing: off by default, saved, a settings_change asks the user first', () => {
    vs._reset();
    assert.equal(vs.bridgeSettings().terminalTyping, false);
    assert.equal(vs.judge('workbench.action.terminal.sendSequence', [{ text: 'ls\r' }]).ok, false);
    const s = oneSetting('vscode.terminalTyping')!;
    assert.equal(s.approval, 'ask');
    assert.equal(s.category, 'code');
    s.set!('on');
    assert.equal(JSON.parse(fs.readFileSync(path.join(HOME, 'state', 'vscode-bridge.json'), 'utf8')).terminalTyping, true);
    vs._reset(); // read back from the file
    assert.equal(vs.bridgeSettings().terminalTyping, true);
    assert.equal(vs.judge('workbench.action.terminal.sendSequence', [{ text: 'ls\r' }]).ok, true);
    vs.setBridgeSettings({ terminalTyping: false });
    assert.throws(() => vs.setBridgeSettings({ terminalTyping: 'yes' }), /true or false/);
  });

  test('code_run and code_state: for the master only, short descriptions', () => {
    const m = new Map(verbsFor('master').map(([n, v]) => [n, v]));
    for (const n of ['code_run', 'code_state']) {
      assert.ok(m.has(n), n);
      assert.ok((m.get(n) as any).description.length <= 500, `${n}: ${(m.get(n) as any).description.length} chars`);
    }
    assert.ok(!verbsFor('worker').some(([n]) => n === 'code_run'));
  });

  test('reference/tools/vscode.md carries the notes: debugging, diff walkthrough, terminal, the denylist', () => {
    const md = referenceFiles()['tools/vscode.md']!;
    for (const s of ['code_run', 'kriya.debug', 'workbench.action.debug.stepOver', 'editor.debug.action.toggleBreakpoint', 'workbench.action.compareEditor.nextChange', 'workbench.action.terminal.sendSequence', 'workbench.action.terminal.new', 'Refused']) assert.ok(md.includes(s), s);
  });
});
