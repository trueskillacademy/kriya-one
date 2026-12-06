// What code_run may ask VS Code to do (VSC2, server/vscode.ts, docs/kriya-one/vscode.md). Pure: no files, no clock.
//
// code_run({command, args?}) runs any VS Code command (vscode.commands.executeCommand) in the VS Code on the canvas,
// through the built-in extension docker/vscode/kriya-control. Most commands only change what VS Code shows (editors,
// views, the debugger, the diff view), and the assistant can already write the files VS Code shows. A few would reach
// further, and are refused here, before anything is queued:
//   - typing into a terminal (sendSequence, runSelectedText, runActiveFile, paste …): only while the setting "Let the
//     assistant type into VS Code's terminal" is on (off by default). Opening a terminal is fine;
//   - installing, removing, enabling or disabling extensions, importing profiles (code from outside the image);
//   - settings sync, accounts and sign-in, remote connections and tunnels (VS Code reaching out under the user's name);
//   - opening another folder or window (code_open picks the folder, from the folders the assistant may see), closing
//     or quitting VS Code;
//   - git push / publish / sync / clone (outward: the assistant does that from its own shell, where the guard asks);
//   - running a task or an npm script (a shell command outside the assistant's shell and its guard);
//   - opening VS Code's settings or keybindings, and a terminal with a shell of the caller's (JAIL2: terminals run the
//     jailed shell, which the settings name);
//   - opening an outside URL, VS Code's internal commands (`_…`) and `runCommands` (one command per code_run, so each
//     is checked and logged).
// File arguments ({"$uri": "/abs/path"}) must be in the folders the assistant may see (the caller checks them with the
// same rule as code_open); a `command:` link anywhere in the arguments is refused (it would run a command unchecked).
// Raw JavaScript eval is not offered.

export type CmdPolicy = { terminalTyping: boolean };
export type Verdict = { ok: true } | { ok: false; reason: string };

/** The helpers the extension adds (kriya.*): convenient forms of what raw commands do awkwardly. */
export const HELPERS = ['kriya.reveal', 'kriya.breakpoint', 'kriya.debug', 'kriya.waitForStop'] as const;

/** Commands that type into a terminal: only with the setting on. */
export const TERMINAL_TYPING = new Set([
  'workbench.action.terminal.sendSequence',
  'workbench.action.terminal.runSelectedText',
  'workbench.action.terminal.runActiveFile',
  'workbench.action.terminal.runRecentCommand',
  'workbench.action.terminal.paste',
  'workbench.action.terminal.pasteSelection',
  'workbench.action.terminal.sendSignal',
  'workbench.action.terminal.writeDataToTerminal',
  'workbench.action.terminal.copyAndPasteToTerminal',
]);

/** Always refused, with the reason the assistant gets. Checked in order; the first match wins. */
export const DENY: { re: RegExp; why: string }[] = [
  { re: /^_/, why: 'VS Code\'s internal commands (starting with "_") are not offered' },
  { re: /^runCommands$/, why: 'runCommands is not offered: call code_run once per command (each is checked and logged)' },
  { re: /^workbench\.extensions\.|^workbench\.action\.(install|uninstall)|vsix/i, why: 'installing, removing, enabling or disabling extensions is for the user (VS Code → Extensions)' },
  { re: /^workbench\.profiles\.|^workbench\.action\.(profiles|.*Profile)/, why: 'profiles (which can bring extensions and settings) are for the user' },
  { re: /userDataSync|settingsSync|^workbench\.action\.(turnOn|turnOff)Sync|editSessions|cloudChanges/i, why: 'settings sync is for the user' },
  { re: /^workbench\.action\.accounts|\.signIn|\.signOut|^workbench\.action\.(manage)?Trusted|authentication|^workbench\.trust\.|^workbench\.action\.manageTrust/i, why: 'accounts, sign-in and workspace trust are for the user' },
  { re: /tunnel|^remote|^workbench\.(action\.)?remote|^workbench\.action\.(openRemote|connect)|^opensshremotes|^remote-explorer|^remoteHub/i, why: 'remote connections and tunnels are for the user' },
  {
    re: /^vscode\.(openFolder|newWindow)$|^workbench\.action\.(files\.)?(openFolder|openFileFolder|openWorkspace|openLocalFolder|openLocalFileFolder|saveWorkspaceAs|duplicateWorkspaceInNewWindow|addRootFolder|removeRootFolder|closeFolder|newWindow|newEmptyWindow|openRecent|quickOpenRecent|closeWindow|quit)$|^workbench\.action\.(switchWindow|quickSwitchWindow)$/,
    why: 'VS Code stays on the folder code_open gave it: use code_open({folder}) for another one; windows are for the user',
  },
  { re: /^git\.(push|pushTo|pushForce|pushWithTags|pushTags|publish|sync|syncRebase|clone|cloneRecursive|addRemote|removeRemote)/i, why: 'pushing, publishing, syncing or cloning reaches outside: do it from your own shell, where the guard asks the user' },
  // A task (.vscode/tasks.json) or an npm script is a shell command run by VS Code, outside the assistant's own shell
  // (its guard, its approvals): refused like terminal typing, whatever the setting (red team 0.4.11).
  { re: /^workbench\.action\.tasks\.(?!showTasks$|configureTaskRunner$|configureDefault(Build|Test)Task$|openUserTasks$|openWorkspaceFileTasks$)|^workbench\.action\.terminal\.runTask|^npm\.run/, why: 'tasks and npm scripts are shell commands: run them from your own shell, where the guard applies' },
  // JAIL2: VS Code's settings and keybindings hold its terminal profiles (the jailed shell, enforce-settings.mjs).
  { re: /^workbench\.action\.(open(Global|Application|User|Remote|Workspace|Folder|Raw|Default)?Settings(Json|File|2)?|openGlobalKeybindings(File)?|openDefaultKeybindingsFile|configureLanguageBasedSettings)$/, why: "VS Code's settings and keybindings are for the user" },
  { re: /^workbench\.action\.url\.openUrl$|^workbench\.action\.(openIssueReporter|reportIssue|installCommandLine|uninstallCommandLine|configureRuntimeArguments|configureLocale|configureLocalePlatform)$/, why: 'this reaches outside VS Code or changes how it starts: it is for the user' },
];

const ID = /^[A-Za-z0-9_.$:/@+-]{1,200}$/;

/** May code_run ask VS Code for `command` (with the setting `p`)? */
export function checkCommand(command: unknown, p: CmdPolicy): Verdict {
  if (typeof command !== 'string' || !ID.test(command)) return { ok: false, reason: 'command is a VS Code command id, e.g. "workbench.action.debug.start"' };
  if (TERMINAL_TYPING.has(command) || /^workbench\.action\.terminal\.(send|runSelected|runActive|paste|runRecent|writeData)/.test(command)) {
    return p.terminalTyping ? { ok: true } : { ok: false, reason: `${command} types into VS Code's terminal: refused while the setting "Let the assistant type into VS Code's terminal" is off (Settings → Code & files → VS Code). Ask the user to turn it on, or run the command from your own shell.` };
  }
  for (const d of DENY) if (d.re.test(command)) return { ok: false, reason: `${command} is refused: ${d.why}.` };
  return { ok: true };
}

/** The file paths named in the arguments ({"$uri": path}, and the helpers' file), for the caller to check. */
export function argPaths(command: string, args: unknown[]): string[] {
  const out: string[] = [];
  const walk = (v: unknown, depth: number) => {
    if (depth > 8 || v === null || typeof v !== 'object') return;
    if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1));
    const o = v as Record<string, unknown>;
    if (typeof o.$uri === 'string') out.push(o.$uri);
    for (const x of Object.values(o)) walk(x, depth + 1);
  };
  walk(args, 0);
  if (command.startsWith('kriya.')) {
    const a = (args[0] ?? {}) as Record<string, unknown>;
    for (const k of ['file', 'program']) if (typeof a[k] === 'string') out.push(a[k] as string);
  }
  return out;
}

/** Arguments that are refused whatever the command: a command: link, an outside URL handed to an opener, too much. */
export function checkArgs(command: string, args: unknown): Verdict {
  if (args !== undefined && !Array.isArray(args)) return { ok: false, reason: 'args is a list (the command\'s arguments in order)' };
  const list = (args ?? []) as unknown[];
  let json: string;
  try {
    json = JSON.stringify(list);
  } catch {
    return { ok: false, reason: 'args must be JSON' };
  }
  if (json.length > 64 * 1024) return { ok: false, reason: 'args are too long (64 KB at most)' };
  let bad: string | null = null;
  const walk = (v: unknown, depth: number) => {
    if (bad || depth > 8) return;
    if (typeof v === 'string') {
      if (/^\s*command:/i.test(v)) bad = 'a command: link in the arguments would run a command unchecked';
      else if (/^\s*(https?|vscode|vscode-insiders|code-oss|ftp|mailto):/i.test(v) && /^(vscode\.open|vscode\.openWith|workbench\.action\.openUrl|simpleBrowser\.)/.test(command)) bad = 'opening an outside address from VS Code is not offered';
      return;
    }
    if (v && typeof v === 'object') for (const x of Array.isArray(v) ? v : Object.values(v)) walk(x, depth + 1);
  };
  walk(list, 0);
  // JAIL2: a terminal is opened with its profile from the settings (the jailed shell), never one handed in the
  // arguments (a profile object or creation options name any executable, which would run outside the jail).
  if (!bad && /terminal/i.test(command) && /"(path|executable|shellPath|shellArgs|args|env|config|strictEnv)"\s*:/.test(json)) bad = "a terminal's shell, its arguments or environment can't be given: VS Code opens its own (the jailed shell)";
  if (bad) return { ok: false, reason: bad };
  if (command.startsWith('kriya.') && !(HELPERS as readonly string[]).includes(command)) return { ok: false, reason: `there is no helper ${command}: ${HELPERS.join(', ')}` };
  return { ok: true };
}
