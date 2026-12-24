// Starts a design folder.  node new.mjs <folder> [--from wall-hook] [--title "Phone stand"]
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const skill = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2), opt = n => { const i = args.indexOf('--' + n); return i < 0 ? null : args.splice(i, 2)[1]; };
const from = opt('from') || 'wall-hook', title = opt('title'), dest = args[0] && path.resolve(args[0]);
const places = ['templates', 'examples'].map(d => path.join(skill, d)), have = places.flatMap(p => fs.existsSync(p) ? fs.readdirSync(p) : []);
const src = places.map(p => path.join(p, from)).find(p => have.includes(from) && fs.existsSync(p));
const fail = m => { console.error(m); process.exit(1); };
if (!dest) fail('Usage: node new.mjs <folder> [--from ' + have.join('|') + '] [--title "Name"]');
if (!src) fail(`No template called "${from}". There is: ${have.join(', ')}`);
if (fs.existsSync(dest) && fs.readdirSync(dest).length) fail(`${dest} already has files in it. Pick a new folder.`);
fs.mkdirSync(dest, { recursive: true });
const made = f => ['app', 'vendor', 'data', 'exports', 'pictures', 'index.html', 'report.json'].includes(f);
for (const f of fs.readdirSync(src)) if (!made(f)) fs.cpSync(path.join(src, f), path.join(dest, f), { recursive: true });
fs.writeFileSync(path.join(dest, 'package.json'), '{ "type": "module", "private": true }\n');
if (title) { const f = path.join(dest, 'model.js'); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/title: '[^']*'/, () => 'title: ' + JSON.stringify(title))); }
console.log(`Made ${dest} from "${from}": ${fs.readdirSync(dest).join(', ')}\nNext: write model.js, then:\n  node "${path.join(skill, 'scripts', 'build.mjs')}" "${dest}" --draft`);
