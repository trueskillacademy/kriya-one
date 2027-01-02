// A screen nobody sees, with a message bus of its own, to start made apps on (Linux). Nothing of the person's session is used.
//   screen(home)        → { env, xdo(...args), shot(file), stop() }     XVFB, XDOTOOL and XLIBS name the programs
//   saved(dir, key)     what an app's page keeps in localStorage, read from its folder; null: nothing (yet)
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { writePng } from '../../server/osnewappicon.ts';

export async function screen(home) {
  const lib = { ...process.env, LD_LIBRARY_PATH: process.env.XLIBS ?? '' };
  // The X server picks a free number itself and says which.
  const X = spawn(process.env.XVFB ?? 'Xvfb', ['-displayfd', '3', '-screen', '0', '1280x800x24', '-fbdir', home, '-nolisten', 'tcp'], { env: lib, stdio: ['ignore', 'ignore', 'inherit', 'pipe'] });
  const number = await new Promise((ok, no) => {
    X.once('error', no);
    X.once('exit', (c) => no(new Error(`the invisible screen ended with ${c}`)));
    X.stdio[3].once('data', (d) => ok(String(d).trim()));
  });
  // In a bus address everything but plain characters is written as %xx.
  const address = `unix:path=${[...Buffer.from(path.join(home, 'bus'))].map((c) => (/[-\w/.]/.test(String.fromCharCode(c)) && c < 128 ? String.fromCharCode(c) : `%${c.toString(16).padStart(2, '0')}`)).join('')}`;
  const bus = spawn('dbus-daemon', ['--session', '--nofork', `--address=${address}`], { stdio: ['ignore', 'ignore', 'inherit'] });
  for (let n = 0; n < 50 && !fs.existsSync(path.join(home, 'bus')); n++) await new Promise((r) => setTimeout(r, 50));
  if (!fs.existsSync(path.join(home, 'bus')) && (X.removeAllListeners('exit'), X.kill(), bus.kill())) throw new Error('no message bus');
  const env = { ...process.env, HOME: home, XDG_DATA_HOME: path.join(home, '.local/share'), XDG_CONFIG_HOME: path.join(home, '.config'), XDG_CACHE_HOME: path.join(home, '.cache'), XDG_RUNTIME_DIR: home, DISPLAY: `:${number}`, GDK_BACKEND: 'x11', LIBGL_ALWAYS_SOFTWARE: '1', NO_AT_BRIDGE: '1', DBUS_SESSION_BUS_ADDRESS: address };
  delete env.WAYLAND_DISPLAY;
  return {
    env,
    xdo: (...a) => execFileSync(process.env.XDOTOOL ?? 'xdotool', a, { env: { ...lib, DISPLAY: env.DISPLAY }, encoding: 'utf8' }).trim(),
    /** The framebuffer file is XWD, 32 bit. */
    shot(file) {
      const b = fs.readFileSync(path.join(home, 'Xvfb_screen0'));
      const at = b.readUInt32BE(0) + b.readUInt32BE(76) * 12;
      const [w, h, line] = [b.readUInt32BE(16), b.readUInt32BE(20), b.readUInt32BE(48)];
      const data = Buffer.alloc(w * w * 4, 255);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = at + y * line + x * 4, o = (y * w + x) * 4; data[o] = b[i + 2]; data[o + 1] = b[i + 1]; data[o + 2] = b[i]; }
      fs.writeFileSync(file, writePng({ size: w, data }));
    },
    stop: () => (X.removeAllListeners('exit'), X.kill(), bus.kill()),
  };
}

export function saved(dir, key) {
  const files = fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.localstorage') || f.endsWith('localstorage.sqlite3')) : [];
  for (const f of files) {
    try {
      const db = new DatabaseSync(path.join(dir, f), { readOnly: true });
      const row = db.prepare('select value from ItemTable where key = ?').get(key);
      db.close();
      if (row) return Buffer.from(row.value).toString('utf16le');
    } catch {}
  }
  return null;
}
