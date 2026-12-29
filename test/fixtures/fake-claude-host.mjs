#!/usr/bin/env node
// A stand-in for the host's `claude` in the host worker tests: draws an input box like the TUI, takes a bracketed
// paste + Enter as a prompt, plays the scenario named in the brief ("scenario:finish|write|ask|silent|frozen|slow|long|deaf|selfwake|
// apierror|apidead|finishwait|finishlate"),
// calling the upa MCP tools from --mcp-config and the Stop hook from --settings, as Claude Code would. Like Claude Code,
// it shows a spinner while it works, and what is typed meanwhile is queued: a turn may take it in (takeQueued, "the next
// step"), else it becomes the next prompt when the turn ends.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : null;
};
const settings = JSON.parse(fs.readFileSync(arg('--settings'), 'utf8'));
const mcp = JSON.parse(fs.readFileSync(arg('--mcp-config'), 'utf8')).mcpServers.upa;
const sessionId = arg('--session-id') ?? arg('--resume');
const state = process.env.HW_STATE;
const log = (s) => fs.appendFileSync(path.join(state, 'fake.log'), s + '\n');

// What the tests check: the environment and the command line this worker got.
fs.writeFileSync(path.join(state, 'fake-env.json'), JSON.stringify({ env: process.env, argv: process.argv.slice(2), cwd: process.cwd() }));

let scenario = 'finish';
let rpcId = 0;
async function call(name, args) {
  const res = await fetch(mcp.url, {
    method: 'POST',
    headers: { ...mcp.headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } }),
  });
  const j = await res.json();
  log(`${name} → ${res.status} ${JSON.stringify(j.result ?? j.error ?? j)}`);
  return j;
}

// While working, the spinner's clock ticks every second, as Claude Code's does. `frozen`: a spinner left on a screen
// that no longer changes (what the stale-busy safety net is for, #43).
let ticker = null;
function draw(lines = [], working = false, frozen = false) {
  clearInterval(ticker);
  const t0 = Date.now();
  const paint = () => {
    // The spinner as Claude Code 2.1.3xx draws it: no "esc to interrupt" any more (#42), a tip under it.
    const secs = 46 + Math.floor((Date.now() - t0) / 1000);
    const spin = working || frozen ? [`✢ Grooving… (${secs}s · ↓ 3.6k tokens)`, "  ⎿  Tip: Use /btw to ask a quick side question without interrupting Claude's current work"] : [];
    // Line by line in place (a full clear, 2J or J from the top, is scrolled into tmux's history, where an old spinner
    // would still read as working).
    process.stdout.write('\x1b[H' + [...lines, ...spin, '', '─'.repeat(40), '❯ ', '─'.repeat(40), '  fake claude · ' + (arg('--model') ?? '')].map((l) => l + '\x1b[K').join('\r\n') + '\x1b[J');
  };
  paint();
  if (working) ticker = setInterval(paint, 1000);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let running = false;
const queued = [];
const takeQueued = () => queued.splice(0).join('\n\n');
function submit(prompt) {
  // COMPACT-STUCK1: a prompt that is lost on its way in shows nowhere: a brief with "loses:1" the first time, and
  // everything while the file `lose` is there.
  const once = path.join(state, 'lost-once');
  if (fs.existsSync(path.join(state, 'lose')) || (/loses:1/.test(prompt) && !fs.existsSync(once))) {
    fs.writeFileSync(once, '');
    log(`lost: ${prompt.slice(-80).replace(/\n/g, ' ')}`);
    return;
  }
  if (running) {
    queued.push(prompt);
    log(`queued: ${prompt.slice(0, 80).replace(/\n/g, ' ')}`);
    return;
  }
  running = true;
  turn(prompt)
    .catch((e) => log(`error: ${e.message}`))
    .finally(() => {
      running = false;
      if (queued.length) submit(takeQueued());
    });
}

function apiError(prompt) {
  draw([`> ${prompt.split('\n')[0].slice(0, 60)}`, '● Bash(npm test)', '  ⎿  API Error: 500 {"type":"error","error":{"type":"api_error","message":"Internal server error"}}']);
}

function stopHook(text) {
  for (const group of settings.hooks?.Stop ?? []) {
    for (const h of group.hooks ?? []) execFileSync('sh', ['-c', h.command], { input: JSON.stringify({ session_id: sessionId, last_assistant_message: text }) });
  }
}

async function turn(prompt) {
  log(`prompt: ${prompt.slice(0, 80).replace(/\n/g, ' ')}`);
  const m = prompt.match(/scenario:(\w+)/);
  if (m) scenario = m[1];
  let text = 'ok';
  draw([`> ${prompt.split('\n')[0].slice(0, 60)}`], true);
  if (prompt.startsWith('# Brief')) {
    await call('progress', { text: 'starting' });
    if (scenario === 'finish') await call('finish', { status: 'done', summary: 'did it', verification: 'checked it', outputs: [path.join(process.cwd(), 'out.txt')] });
    if (scenario === 'write') {
      // Kriya Host: read what was copied in, write a file next to it, finish (the folder is copied back).
      const seen = fs.existsSync('in.txt') ? fs.readFileSync('in.txt', 'utf8').trim() : '(no in.txt)';
      fs.mkdirSync('result', { recursive: true });
      fs.writeFileSync(path.join('result', 'out.txt'), `written on the host; in.txt said: ${seen}\n`);
      await call('finish', { status: 'done', summary: 'wrote result/out.txt', verification: 'read it back', outputs: [path.join(process.cwd(), 'result', 'out.txt')] });
    }
    if (scenario === 'ask') {
      await call('ask_master', { question: 'Which port should the service use?' });
      text = 'asked';
    }
    if (scenario === 'slow') {
      while (!fs.existsSync(path.join(state, 'go'))) await new Promise((r) => setTimeout(r, 200));
      await call('finish', { status: 'done', summary: 'finished after the restart', verification: 'waited for go' });
    }
    if (scenario === 'silent' || scenario === 'frozen') text = 'I did some things but forgot to report.';
    // The plan's usage limit ends the turn (Claude Code's message; the reset time from the brief).
    if (scenario === 'limit') text = `Claude AI usage limit reached|${prompt.match(/resets:(\d+)/)[1]}`;
    // The stored login reached its time limit (Claude Code 2.1.318+): the turn ends on the error line, no Stop hook.
    if (scenario === 'loginexpired') {
      draw([`> ${prompt.split('\n')[0].slice(0, 60)}`, '  ⎿  Login reached its time limit · Please run /login']);
      return;
    }
    // UI5: the turn ends (idle), and its Stop hook never fires.
    if (scenario === 'nohook') return draw([`> ${prompt.split('\n')[0].slice(0, 60)}`, '● did a part']);
    // Item 93: the turn ends on an API error (after Claude Code's own retries): idle, no Stop hook.
    if (scenario === 'apierror' || scenario === 'apidead') return apiError(prompt);
    // Item 93 b: finish, then the turn goes on a while (until `go`): a message sent meanwhile must not be lost.
    if (scenario === 'finishwait') {
      await call('finish', { status: 'done', summary: 'first report', verification: 'checked' });
      while (!fs.existsSync(path.join(state, 'go'))) await sleep(200);
      fs.rmSync(path.join(state, 'go'));
      text = 'wrapping up';
    }
    // R12: finish, then the turn goes on (until `go`) and writes a file after finish: it must be copied back too.
    if (scenario === 'finishlate') {
      await call('finish', { status: 'done', summary: 'finished early', verification: 'checked', outputs: [path.join(process.cwd(), 'late.txt')] });
      while (!fs.existsSync(path.join(state, 'go'))) await sleep(200);
      fs.rmSync(path.join(state, 'go'));
      fs.writeFileSync('late.txt', 'written after finish\n');
      text = 'wrapped up after finish';
    }
    if (scenario === 'long') {
      // One long turn that takes in a message typed while it works.
      let got = '';
      while (!(got = takeQueued())) await sleep(200);
      log(`mid-turn: ${got.replace(/\n/g, ' ')}`);
      await call('finish', { status: 'done', summary: `got mid-turn: ${got.replace(/\n/g, ' ')}`, verification: 'read it mid-turn' });
    }
    if (scenario === 'selfwake') {
      // Asks, ends its turn, and a moment later works on its own (as Claude Code does when a background task it
      // started finishes: a turn nobody sent), until `go`; then its Stop hook fires again.
      await call('ask_master', { question: 'Which branch?' });
      text = 'asked';
      setTimeout(() => {
        running = true;
        draw(['● Background build finished; checking it'], true);
        (async () => {
          while (!fs.existsSync(path.join(state, 'go'))) await sleep(200);
          fs.rmSync(path.join(state, 'go'));
          draw(['● Background build finished; checking it', '● checked'], false);
          stopHook('checked the background build');
          running = false;
          if (queued.length) submit(takeQueued());
        })();
      }, 1500);
    }
    if (scenario === 'deaf') {
      // A long turn that never looks at what is typed: it ends without finish, and the typed text is the next prompt.
      while (!fs.existsSync(path.join(state, 'go'))) await sleep(200);
      text = 'worked without reading messages';
    }
  } else if (/stopped on an API error/.test(prompt)) {
    if (scenario === 'apidead') return apiError(prompt);
    const got = prompt.match(/\[(master|user)\].*/s)?.[0].replace(/\n/g, ' ') ?? '(no message)';
    await call('finish', { status: 'done', summary: `continued after an API error; got: ${got}`, verification: 'went on' });
  } else if (/continue where you stopped/.test(prompt)) {
    await call('finish', { status: 'done', summary: 'continued after the reset', verification: 'went on where it stopped' });
  } else if (/\[(master|user)\]/.test(prompt)) {
    await call('finish', { status: 'done', summary: `answer was: ${prompt.replace(/^.*\[(master|user)\]\s*/s, '').trim()}${/\[user\]/.test(prompt) ? ' (from the user)' : ''}`, verification: 'used the answer' });
  } else {
    text = 'still forgetting to call finish';
  }
  draw([`> ${prompt.split('\n')[0].slice(0, 60)}`, `● ${text}`], false, scenario === 'frozen' && prompt.startsWith('# Brief'));
  stopHook(text);
}

draw(['fake claude ready']);
process.stdout.write('\x1b[?2004h'); // bracketed paste on, like the TUI
if (process.stdin.isTTY) process.stdin.setRawMode(true);
let buf = '';
let inPaste = false;
process.stdin.on('data', (d) => {
  let s = d.toString('utf8');
  while (s.length) {
    if (s.startsWith('\x1b[200~')) {
      inPaste = true;
      s = s.slice(6);
    } else if (s.startsWith('\x1b[201~')) {
      inPaste = false;
      s = s.slice(6);
    } else if (s[0] === '\x03') {
      process.exit(0);
    } else if (s[0] === '\x1b') {
      s = s.slice(1); // Escape and other keys: ignored
    } else if (s[0] === '\r' && !inPaste) {
      const prompt = buf.replace(/\r/g, '\n').trim();
      buf = '';
      s = s.slice(1);
      if (prompt) submit(prompt);
    } else {
      buf += s[0];
      s = s.slice(1);
    }
  }
});
