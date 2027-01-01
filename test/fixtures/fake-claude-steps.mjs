#!/usr/bin/env node
// A fake Claude Code whose turn a test moves on by hand, for messages sent while it works (sendnow.test.ts). In tmux, with the
// transcript lines the real one writes (2.1.358): a message read between two steps is an attachment "queued_command"; one
// that came too late is a user line of its own after the Stop hook, and runs as another turn by itself.
// Files in <its folder>/fake, each used once: `step` (the turn takes its next step and reads what is queued), `end` (it ends),
// `fail` (an API error: no Stop hook). `slow`: while it is there, the start takes until it is gone.
// A prompt with “answer at once” ends by itself right away.
// prompts.jsonl: every prompt of a turn; queued.jsonl: what came while it worked; read.jsonl: what was read between two steps.
// Esc: interrupted, and what was queued runs at once as a new prompt (seen with the real 2.1.358).
import fs from 'node:fs';
import path from 'node:path';
process.title = 'claude';
const args = process.argv.slice(2);
const arg = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : null);
const sid = arg('--session-id') ?? arg('--resume');
const state = process.env.UPA_STATE;
const DIR = path.join(path.dirname(fs.realpathSync(process.argv[1])), 'fake');
const transcript = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', fs.realpathSync(process.cwd()).replace(/[^a-zA-Z0-9]/g, '-'), `${sid}.jsonl`);
const log = (o) => (fs.mkdirSync(path.dirname(transcript), { recursive: true }), fs.appendFileSync(transcript, JSON.stringify({ sessionId: sid, timestamp: new Date().toISOString(), ...o }) + '\n'));
const say = (type, text) => log({ type, message: { role: type, content: [{ type: 'text', text }] } });
const note = (f, text) => fs.appendFileSync(path.join(DIR, f), JSON.stringify({ text }) + '\n');
const used = (f) => fs.existsSync(path.join(DIR, f)) && (fs.rmSync(path.join(DIR, f)), true);
const rule = '─'.repeat(60);
let input = '';
const draw = (lines) => process.stdout.write('\x1b[H' + [...lines, '', rule, `❯ ${input.split('\n')[0].slice(0, 50)}`, rule, '  assistant · Opus · $0'].map((l) => l + '\x1b[K').join('\r\n') + '\x1b[J');
while (fs.existsSync(path.join(DIR, 'slow'))) await new Promise((r) => setTimeout(r, 50));
let queue = [];
let turn = null; // the prompt it works on, and what it read since
/** The user's own words of a prompt or a handed message: without the lines in brackets. */
const words = (t) => t.split('\n').filter((l) => l.trim() && !/^\[/.test(l)).join(' / ');
function begin(text) {
  turn = [text];
  note('prompts.jsonl', text);
  say('user', text);
  draw([`❯ ${words(text).slice(0, 50)}`, '✢ Working… (1s)']);
  if (/answer at once/.test(text)) fs.writeFileSync(path.join(DIR, 'end'), '');
}
function over(reply) {
  turn = null;
  draw([`● ${reply.slice(0, 80)}`]);
  if (queue.length) setTimeout(() => queue.length && begin(queue.shift()), 300);
}
setInterval(() => {
  if (!turn) return;
  if (used('step')) {
    log({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: `t${Date.now()}`, name: 'Bash', input: { command: 'true' } }] } });
    for (const q of queue.splice(0)) turn.push(q), note('read.jsonl', q), log({ type: 'attachment', attachment: { type: 'queued_command', prompt: q } });
  }
  if (used('fail')) return void over('API Error: 500 the server had an error');
  if (!used('end')) return;
  const all = turn.map(words).join(' + ');
  const reply = /housekeeping/.test(turn[0]) ? 'SUMMARY: the talk.' : `${turn.some((t) => t.includes('(spoken)')) ? `SAY: spoken ${all}\n\n` : ''}answered: ${all}`;
  say('assistant', reply);
  fs.writeFileSync(path.join(state, 'stop.json'), JSON.stringify({ session_id: sid, last_assistant_message: reply }));
  over(reply);
}, 30);
draw(['Claude Code (fake)']);
process.stdin.setRawMode?.(true);
process.stdout.write('\x1b[?2004h');
let buf = '';
let pasting = false;
process.stdin.on('data', (d) => {
  buf += String(d);
  for (;;) {
    const at = buf.indexOf(pasting ? '\x1b[201~' : '\x1b[200~');
    const cr = pasting ? -1 : buf.indexOf('\r');
    if (at !== -1 && (cr === -1 || at < cr)) {
      input += buf.slice(0, at);
      buf = buf.slice(at + 6);
      pasting = !pasting;
      continue;
    }
    if (cr === -1) {
      if (!pasting && /\x1b(?!\[)/.test(buf)) {
        buf = '';
        if (turn) {
          turn = null;
          say('user', '[Request interrupted by user]');
          draw(['  ⎿ Interrupted']);
          if (queue.length) begin(queue.splice(0).join('\n'));
        }
      }
      return;
    }
    input += buf.slice(0, cr);
    buf = buf.slice(cr + 1);
    const text = input.replace(/\r/g, '\n').trim();
    input = '';
    if (text) turn ? (queue.push(text), note('queued.jsonl', text)) : begin(text);
  }
});
