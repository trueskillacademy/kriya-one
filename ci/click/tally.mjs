// The end of a job: every step of results.json once more. Red when one failed, when a named group is missing, or when nothing was clicked.
// node tally.mjs <beginning of a step's id> ...
import fs from 'node:fs';
import path from 'node:path';
const file = path.join(process.env.CLICK_OUT, 'results.json');
const all = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
const bad = all.filter((r) => r.result === 'FAIL');
const missing = process.argv.slice(2).filter((g) => !all.some((r) => r.id.startsWith(g)));
const clicked = all.filter((r) => r.shot).length;
for (const r of all) console.log(`${r.result.padEnd(7)} ${r.id}`);
console.log(`${all.length} steps, ${clicked} on a page, ${bad.length} FAIL${missing.length ? `; never ran: ${missing.join(', ')}` : ''}`);
if (bad.length || missing.length || !clicked) process.exit(1);
