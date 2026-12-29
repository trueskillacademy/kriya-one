## Driving VS Code: code_run and code_state

`code_run({command, args?})` runs one VS Code command in the VS Code on the canvas (the folder code_open gave it) and
returns its result plus `now` (the active file:line, and where the debugger stopped). `code_state()` returns the
folder, active file, language, cursor, selection (up to 4 KB), tabs, whether a diff is showing, diagnostics of the
active file, the debug session (stopped at file:line) and the breakpoints. VS Code not on the canvas: code_open first.
It opens again by itself if the user closed it.

Arguments are JSON. Write a file as `{"$uri": "/abs/path"}`, a position as `{"$position": [line, column]}` and a range
as `{"$range": [line, col, endLine, endCol]}`. Lines and columns start at 1. Files must be in the folders code_open can open.

Helpers (args: one object):
- `kriya.reveal {file, line, column?}`: open a file at a line, centred.
- `kriya.breakpoint {file, line, on?: true|false|"toggle", condition?}`: set, remove or toggle a breakpoint.
- `kriya.debug {program, kind?: "node"|"python", args?, stopOnEntry?}` or `{name}` (a launch.json configuration) or
  `{config}` (a launch configuration object): start debugging, then wait up to 8 s for the first stop.
  Python needs the user's Python Debugger extension.
- `kriya.waitForStop {wait_ms?}`: wait for the debugger to stop again.

Debugging ("debug app.js and stop at line 12"):
1. `code_run({command: "kriya.breakpoint", args: [{file: "/shared/app/app.js", line: 12}]})`
2. `code_run({command: "kriya.debug", args: [{program: "/shared/app/app.js"}]})`. The result's `debug.frame` is
   where it stopped.
3. Step: `workbench.action.debug.stepOver`, `stepInto`, `stepOut`, `continue`, `stop`. Each waits up to 5 s for the
   next stop, and `now.debug` says where it is.
4. Toggle a breakpoint at the cursor: `editor.debug.action.toggleBreakpoint` (after kriya.reveal). Start from launch.json:
   `workbench.action.debug.start`.

`code_diff`'s `base`: auto (default), HEAD, last-commit, branch-point (where the branch left main), today, or any ref. A
folder without git and without an earlier canvas version has no diff: say so plainly.

Walking a diff (after code_diff): `workbench.action.compareEditor.nextChange` and `previousChange` move the cursor
to the next or previous change. Read `now.editor` for the line. `workbench.action.nextEditor` goes to the next tab.

Terminal: `workbench.action.terminal.new`, `workbench.action.terminal.focus`. Typing into it,
`workbench.action.terminal.sendSequence` with `[{text: "npm test\r"}]`, works only while the user's setting "Let the
assistant type into VS Code's terminal" is on (Settings → Code & files → VS Code; off by default). If it is off, ask
them, or run the command from your own shell.

Other: any extension's command by its id (`git.stage`, `editor.action.formatDocument`, `workbench.action.findInFiles`
with `[{query: "TODO"}]`, `workbench.action.gotoLine`, `editor.action.rename`, `workbench.view.scm`). An unknown id
says so.

Refused, with the reason: installing, removing or enabling extensions and profiles, settings sync, accounts and
sign-in, remote connections and tunnels, opening another folder or window, quitting, git push, publish, sync and
clone (use your own shell, where the guard asks), outside URLs, VS Code's internal `_` commands, and `runCommands`
(send one command per call). Every code_run, allowed or refused, goes into the audit log.
