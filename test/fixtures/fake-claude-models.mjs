#!/usr/bin/env node
// A stand-in for `claude` that answers the stream-json `initialize` request with a model list, as Claude Code 2.1.354
// does (server/claudemodels.ts): the list is the JSON file named by the first argument, read at each call, so a test
// can "release" a model while Kriya runs. `{"fail":true}` in the file: no answer, exit 1. Each ask is counted in
// <file>.calls.
import fs from 'node:fs';
const [file, ...args] = process.argv.slice(2);
if (args[0] === '--version') { console.log('2.1.354 (Claude Code)'); process.exit(0); }
if (!args.includes('stream-json')) process.exit(1);
let input = '';
process.stdin.on('data', (d) => (input += d)).on('end', () => {
  fs.appendFileSync(`${file}.calls`, 'x');
  const models = JSON.parse(fs.readFileSync(file, 'utf8'));
  const req = JSON.parse(input.split('\n')[0]);
  if (models.fail || req.type !== 'control_request' || req.request.subtype !== 'initialize') process.exit(1);
  console.log(JSON.stringify({ type: 'system', subtype: 'status' }));
  console.log(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: req.request_id, response: { commands: [], models } } }));
});
