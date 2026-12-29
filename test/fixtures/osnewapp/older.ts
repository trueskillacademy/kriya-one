import fs from 'node:fs';
import path from 'node:path';
import { writePng } from '../../../server/osnewappicon.ts';

// An app made with Add New App in the build d48f75b3, as that build leaves it: the record (create() and check() of its
// osnewapp.ts), its picture, its folder. No `ai`, `make`, `made`, `iconAt` or `svg`: none of them existed.
export const OLDER = 'na0c1d2e3f4a';
export const olderRecord = () => ({
  id: OLDER, kind: 'desk', name: 'Calendar', want: 'A calendar for my days.', slug: 'calendar', glyph: 'star', colour: 'sea', state: 'ready', why: null, workerId: 'w0ldgone', itemId: null,
  accepted: true, tool: true, more: null, without: false, open: null, createdAt: '2026-12-28T05:00:00.000Z',
});
const START = `import http from 'node:http';\nhttp.createServer((q, r) => r.setHeader('content-type', 'text/html').end('<!doctype html><title>Calendar</title><h1>Calendar</h1>')).listen(Number(process.env.PORT), '127.0.0.1');\n`;
export const drawing = (tile: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="${tile}"/><circle cx="32" cy="32" r="20" fill="#ffffff"/></svg>`;
/** svg: a drawing its builder left in the folder unasked, which was never its icon. */
export function olderApp(home: string, svg?: string) {
  const dir = path.join(home, 'tools', 'calendar');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.join(home, '.one', 'newapp-icons'), { recursive: true });
  fs.writeFileSync(path.join(home, '.one', 'osnewapps.json'), JSON.stringify([olderRecord()]));
  fs.writeFileSync(path.join(home, '.one', 'newapp-icons', `${OLDER}.png`), writePng({ size: 256, data: Buffer.alloc(256 * 256 * 4, 200) }));
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ slug: 'calendar', name: 'Calendar', description: 'My days', app: { start: 'start.mjs' }, secrets: [], workers: false }));
  fs.writeFileSync(path.join(dir, 'start.mjs'), START);
  if (svg) fs.writeFileSync(path.join(dir, 'icon.svg'), svg);
  return dir;
}
