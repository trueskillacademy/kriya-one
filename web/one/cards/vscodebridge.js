// Kriya One settings → Code & files → VS Code (VSC2): what the assistant may do in the VS Code on the canvas
// (server/vscode.ts code_run, server/vscodecmds.ts the denylist). One switch: typing into VS Code's terminal, off by
// default. GET/POST /api/vscode/bridge.
import { api } from '../core.js';
import { busy, h, msg, say } from '../ui.js';

export function vscodeBridgeCard() {
  const $m = msg();
  const box = h('div', { class: 'card', id: 'vscode-bridge' }, h('h2', {}, 'VS Code'), h('p', { class: 'muted small' }, 'Loading…'));
  const draw = (d) => {
    box.replaceChildren(
      h('h2', {}, 'VS Code'),
      h('p', { class: 'muted small' }, d.available ? 'The assistant can drive the VS Code on the canvas: open files, set breakpoints, step through a debug session, walk a diff, run any extension’s command. Every command it runs is in the audit log.' : 'VS Code is not in this installation.'),
      h('label', { class: 'choice' },
        h('input', {
          type: 'checkbox',
          name: 'vscode-terminal-typing',
          checked: d.terminalTyping,
          onchange: (e) => {
            const input = e.target;
            return busy(input, async () => {
              try {
                draw(await api('/api/vscode/bridge', { terminalTyping: input.checked }));
                say($m, input.checked ? 'On: the assistant may type commands into VS Code’s terminal.' : 'Off: the assistant can’t type into VS Code’s terminal.', 'ok');
              } catch (err) {
                input.checked = !input.checked;
                say($m, err.message, 'err');
              }
            });
          },
        }),
        h('span', { style: 'display:grid;gap:2px' }, h('b', {}, 'Let the assistant type into VS Code’s terminal'), h('span', { class: 'muted small', style: 'font-weight:400' }, 'Off by default. On, the assistant can send keystrokes to a terminal in VS Code: commands run there as you. Opening a terminal, debugging and everything else don’t need it.'))),
      h('p', { class: 'muted small' }, 'Always refused: installing or removing extensions, settings sync, accounts, remote connections and tunnels, opening other folders or windows, git push.'),
      $m,
    );
  };
  api('/api/vscode/bridge').then(draw, (e) => box.replaceChildren(h('h2', {}, 'VS Code'), h('p', { class: 'msg err' }, e.message)));
  return box;
}
