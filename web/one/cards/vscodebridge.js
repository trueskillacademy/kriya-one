// Kriya One settings → Code & files → VS Code: where the VS Code on the canvas comes from, and what the assistant may
// do in it.
// - NAT-VSC1: on a native install VS Code for the canvas (code-server) is downloaded the first time it is opened, or
//   here with Download now: its state (not installed / downloading / setting up / ready / failed / no build for this
//   computer), Try again, Remove; and the desktop VS Code found on this computer, offered when the download can't be.
//   GET /api/vscode/bridge (install, desktop), POST /api/vscode/install, /api/vscode/uninstall.
// - VSC2 (server/vscode.ts code_run, server/vscodecmds.ts the denylist): one switch, typing into VS Code's terminal,
//   off by default. POST /api/vscode/bridge.
import { getDownload, liveDownloadSlot } from '../../downloads.js';
import { api, panelCall } from '../core.js';
import { busy, h, live, msg, say } from '../ui.js';

const mb = (n) => `${Math.round((n ?? 0) / 1048576)} MB`;
const STEP = { download: 'Downloading', unpack: 'Unpacking', licence: 'Checking licences', patch: 'Applying security fixes', extension: 'Adding Kriya’s extension', check: 'Checking it starts' };

/** The "Where VS Code comes from" part: its state, and the buttons that go with it. */
function source(d, act) {
  const i = d.install ?? {};
  const desk = d.desktop ? h('p', { class: 'muted small', 'data-vscode': 'desktop' }, 'Your own VS Code is installed on this computer (', h('code', {}, d.desktop), '): the assistant can open a folder there when you ask, for example when VS Code can’t be on the canvas.') : null;
  if (i.bundled) return [h('p', { class: 'muted small', 'data-vscode-state': i.state }, i.version ? `VS Code for the canvas (code-server ${i.version}) comes with this installation.` : 'This installation has no VS Code for the canvas.')];
  const btn = (name, label, path, done) =>
    h('button', {
      type: 'button',
      name,
      onclick: (e) =>
        busy(e.target, async () => {
          try {
            act.draw(await api(path, {}));
            if (done) say(act.$m, done, 'ok');
          } catch (err) {
            say(act.$m, err.message, 'err');
          }
        }),
    }, label);
  const pill = (cls, text) => h('span', { class: `pill${cls ? ` ${cls}` : ''}`, 'data-vscode-state': i.state }, text);
  const head = (p, text) => h('p', { class: 'small', style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' }, p, h('span', {}, text));
  switch (i.state) {
    case 'ready':
      return [head(pill('ok', 'Ready'), `VS Code for the canvas: code-server ${i.version} (${i.platform}), downloaded by Kriya.`), h('p', { class: 'muted small' }, 'It starts when you open VS Code and stops after 15 minutes without use.'), h('div', { class: 'row' }, btn('vscode-uninstall', 'Remove', '/api/vscode/uninstall', 'Removed. It downloads again the next time you open VS Code; your VS Code settings and extensions stay.')), desk];
    case 'downloading':
      return getDownload('vscode') ? [] : [head(pill('', 'Downloading'), `code-server ${i.version}: ${mb(i.bytes)} of ${mb(i.size)}`), h('progress', { max: i.size || 1, value: i.bytes ?? 0, style: 'width:100%', 'aria-label': 'VS Code download' })];
    case 'installing':
      return getDownload('vscode') ? [] : [head(pill('', 'Setting up'), `${STEP[i.step] ?? 'Installing'}…`), h('progress', { style: 'width:100%', 'aria-label': 'Setting up VS Code' })];
    case 'error':
      return getDownload('vscode') ? [desk] : [head(pill('err', 'Failed'), `The download didn’t work: ${i.error}`), h('div', { class: 'row' }, btn('vscode-install', 'Try again', '/api/vscode/install', 'Downloading VS Code…')), desk];
    case 'unsupported':
      return [head(pill('warn', 'Not available'), i.error || `VS Code for the canvas has no build for this computer (${i.platform ?? 'this OS and processor'}).`), desk];
    case 'disabled':
      return [head(pill('warn', 'Off'), 'Downloading VS Code for the canvas is turned off on this computer (KRIYA_VSCODE_DOWNLOAD=0).'), desk];
    default:
      return [
        head(pill('', 'Not installed'), `VS Code for the canvas downloads the first time you open it (code-server ${i.version}, about ${mb(i.size)}).`),
        h('div', { class: 'row' }, btn('vscode-install', 'Download now', '/api/vscode/install', 'Downloading VS Code…')),
        desk,
      ];
  }
}

export function vscodeBridgeCard() {
  const $m = msg();
  const box = live(h('div', { class: 'card', id: 'vscode-bridge' }, h('h2', {}, 'VS Code'), h('p', { class: 'muted small' }, 'Loading…')));
  let timer = null;
  let lastData = null;
  const $dlSlot = liveDownloadSlot({
    id: 'vscode',
    call: panelCall,
    onRetry: () => api('/api/vscode/install', {}).then((d) => draw(d)),
    onDone: () => void load(),
    dataKey: 'dl-vscode',
  });
  const draw = (d) => {
    lastData = d;
    clearTimeout(timer);
    const st = d.install?.state;
    box.setAttribute('data-vscode-install', st ?? '');
    box.replaceChildren(
      h('h2', {}, 'VS Code'),
      $dlSlot,
      ...source(d, { draw, $m }).filter(Boolean),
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
    // While it downloads or is set up: fresh every 1.5 s.
    if (st === 'downloading' || st === 'installing') timer = setTimeout(load, 1500);
  };
  const load = () => api('/api/vscode/bridge').then(draw, (e) => box.replaceChildren(h('h2', {}, 'VS Code'), h('p', { class: 'msg err' }, e.message)));
  box.addEventListener('one:refresh', () => void load());
  void load();
  return box;
}
