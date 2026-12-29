#!/usr/bin/env node
// A fake Claude Code for the delivery tests (compactstuck, notif, stalethinking): an input box in tmux, a transcript,
// the status line's status.json and the Stop hook's stop.json, as the real one leaves them.
// $FAKE_DIR/<session> holds one mode per line, used one per prompt (then "reply"), each with an optional context %:
//   reply[:pct]   answer and fire the Stop hook
//   hold[:pct]    show a spinner until $FAKE_DIR/<session>.release appears, then answer and fire the Stop hook
//   drop          the prompt is lost: nothing on the screen, nothing in the transcript
//   nostop        answer and go idle, but no Stop hook
//   interrupted   as after Esc in the terminal: the transcript says so, idle, no Stop hook
// Every prompt taken in is a line of $FAKE_DIR/prompts.jsonl; a lost one is a line of $FAKE_DIR/dropped.jsonl.
import fs from 'node:fs';
import path from 'node:path';
process.title = 'claude';
const args = process.argv.slice(2);
const arg = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : null);
const sid = arg('--session-id') ?? arg('--resume');
const state = process.env.UPA_STATE;
const me = path.basename(state);
const DIR = process.env.FAKE_DIR ?? path.join(path.dirname(fs.realpathSync(process.argv[1])), 'fake');
const transcript = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', fs.realpathSync(process.cwd()).replace(/[^a-zA-Z0-9]/g, '-'), `${sid}.jsonl`);
const note = (type, text) => {
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  fs.appendFileSync(transcript, JSON.stringify({ type, sessionId: sid, timestamp: new Date().toISOString(), message: { role: type, content: [{ type: 'text', text }] } }) + '\n');
};
const rule = '─'.repeat(60);
const box = () => process.stdout.write(`${rule}\n❯ \n${rule}\n  worker · Opus · $0\n`);
const append = (f, o) => fs.appendFileSync(path.join(DIR, f), JSON.stringify({ state: me, sid, ...o }) + '\n');
const nextMode = () => {
  const f = path.join(DIR, me);
  const lines = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean) : [];
  const m = lines.shift() ?? 'reply';
  fs.writeFileSync(f, lines.join('\n') + (lines.length ? '\n' : ''));
  return m;
};
let pct = 1;
const status = () => fs.writeFileSync(path.join(state, 'status.json'), JSON.stringify({ session_id: sid, context_window: { used_percentage: pct } }));
let busy = false;
function run(text) {
  const [mode, p] = nextMode().split(':');
  if (p) pct = Number(p);
  if (mode === 'drop') return append('dropped.jsonl', { text });
  append('prompts.jsonl', { text });
  note('user', text);
  process.stdout.write(`\n❯ ${text.split('\n')[0].slice(0, 80)}\n\n`);
  const reply = text.includes('[upa · housekeeping]') ? 'SUMMARY: half of the report is written.' : 'Done with that.';
  const end = (stop = true) => {
    process.stdout.write(`● ${reply}\n\n`);
    note('assistant', reply);
    box();
    status();
    if (stop) fs.writeFileSync(path.join(state, 'stop.json'), JSON.stringify({ session_id: sid, last_assistant_message: reply }));
  };
  if (mode === 'interrupted') {
    note('user', '[Request interrupted by user]');
    process.stdout.write('  ⎿  Interrupted\n\n');
    return box();
  }
  if (mode !== 'hold') return end(mode !== 'nostop');
  busy = true;
  process.stdout.write('✢ Working… (1s)\n\n');
  box();
  const t = setInterval(() => {
    const rel = path.join(DIR, `${me}.release`);
    if (!fs.existsSync(rel)) return;
    fs.rmSync(rel);
    clearInterval(t);
    busy = false;
    end();
  }, 50);
}
process.stdout.write(' Claude Code (fake)\n\n');
box();
process.stdin.setRawMode?.(true);
process.stdout.write('\x1b[?2004h');
let buf = '';
let pasting = false;
let prompt = '';
process.stdin.on('data', (d) => {
  buf += String(d);
  for (;;) {
    if (pasting) {
      const end = buf.indexOf('\x1b[201~');
      if (end === -1) return;
      prompt += buf.slice(0, end);
      buf = buf.slice(end + 6);
      pasting = false;
      continue;
    }
    const start = buf.indexOf('\x1b[200~');
    const cr = buf.indexOf('\r');
    if (start !== -1 && (cr === -1 || start < cr)) {
      prompt += buf.slice(0, start);
      buf = buf.slice(start + 6);
      pasting = true;
      continue;
    }
    if (cr === -1) return;
    prompt += buf.slice(0, cr);
    buf = buf.slice(cr + 1);
    const text = prompt.replace(/\r/g, '\n').trim();
    prompt = '';
    if (!text || busy) continue;
    run(text);
  }
});
