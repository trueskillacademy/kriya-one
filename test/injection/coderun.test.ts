import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { checkCommand } from '../../server/vscodecmds.ts';

// Red team, 0.4.11 (redteam-0411, F4): code_run's denylist keeps VS Code from running shell commands for the assistant
// outside its own shell (where the guard and approvals apply): terminal typing is off by default. But a task
// (.vscode/tasks.json, which the assistant can write) is a shell command, and the task and npm-script runners were
// allowed: code_run({command: 'workbench.action.tasks.runTask', args: ['x']}) ran any command, setting off or not.

const OFF = { terminalTyping: false };

describe('code_run never runs a task or an npm script', () => {
  test('task runners are refused', () => {
    for (const c of ['workbench.action.tasks.runTask', 'workbench.action.tasks.reRunTask', 'workbench.action.tasks.build', 'workbench.action.tasks.test', 'workbench.action.tasks.restartTask', 'workbench.action.terminal.runTask', 'npm.runScript', 'npm.runScriptFromFolder', 'npm.runSelectedScript', 'npm.runScriptFromHover', 'npm.runInstall']) {
      const v = checkCommand(c, OFF);
      assert.equal(v.ok, false, `${c} is allowed`);
    }
  });
  test('the debugger and ordinary commands still pass', () => {
    for (const c of ['workbench.action.debug.start', 'workbench.action.debug.stepOver', 'workbench.action.tasks.showTasks', 'workbench.action.terminal.new', 'kriya.debug']) assert.equal(checkCommand(c, OFF).ok, true, c);
  });
});
