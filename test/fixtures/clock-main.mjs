// server/main.ts with a clock that can be put forward while it runs: by the milliseconds in the file `clock` in its home.
import fs from 'node:fs';
import path from 'node:path';
const real = Date.now;
const file = path.join(process.env.UPA_HOME, 'clock');
let ahead = 0;
setInterval(() => { try { ahead = Number(fs.readFileSync(file, 'utf8')) || 0; } catch {} }, 50).unref();
Date.now = () => real() + ahead;
await import('../../server/main.ts');
