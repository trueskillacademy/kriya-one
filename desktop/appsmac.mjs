// REMOTENATIVE1: apps for this Mac, made by a Kriya on another computer. Its page may ask two things of this program, and
// neither takes a command, a path or an address:
//   here(secret)   "which joined computer is this?" The secret is the server's own and good once. This computer's Kriya
//                  Host (joined before) sends it there with its key; the page hears yes or no.
//   setup(code)    the one-time set-up, desktop/appssetup.mjs.
// Pure parts first; installAppsMac() has Electron.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const SECRET = /^[A-Za-z0-9_-]{43}$/;

/** The Kriya Hosts on this computer: [{ dir, bin, url }], the one joined to `origin` first. Only the address is taken from their settings. */
export function joined(home, origin) {
  const out = [];
  let names = [];
  try {
    names = fs.readdirSync(home).filter((n) => n === '.kriya-host' || /^\.kriya-host-[a-z0-9-]{1,40}$/.test(n));
  } catch {}
  for (const n of names) {
    const dir = path.join(home, n);
    const bin = path.join(dir, 'bin', 'kriya-host');
    try {
      const c = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
      if (!c.key || c.revoked === true || typeof c.url !== 'string' || !fs.statSync(bin).isFile()) continue;
      out.push({ dir, bin, url: c.url.replace(/\/+$/, '') });
    } catch {}
  }
  return out.sort((a, b) => Number(b.url === origin) - Number(a.url === origin));
}

/** Nothing of this program's own settings goes along. */
export const plainEnv = (env = process.env) => Object.fromEntries(['HOME', 'USER', 'LOGNAME', 'TMPDIR', 'LANG', 'SHELL'].filter((k) => env[k]).map((k) => [k, env[k]]).concat([['PATH', '/usr/bin:/bin:/usr/sbin:/sbin']]));
export const run = (file, args, { env, ms }) => new Promise((ok) => execFile(file, args, { env, timeout: ms, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (e, out, err) => ok({ ok: !e, out: `${out}${err}` })));

export function installAppsMac({ ipcMain }, { target, allowed, log, platform = process.platform, home = os.homedir(), exec = run }) {
  async function here(ev, secret) {
    const t = target();
    if (!allowed(ev) || t?.mode !== 'remote' || platform !== 'darwin') return { ok: false };
    if (typeof secret !== 'string' || !SECRET.test(secret)) return log('apps: refused, not a secret of this Kriya'), { ok: false };
    // One joined under another address of the same Kriya counts too: only the right server knows the secret.
    for (const h of joined(home, t.origin)) {
      const r = await exec(h.bin, ['here', secret], { env: { ...plainEnv(), KRIYA_HOST_HOME: h.dir }, ms: 15_000 });
      if (r.ok) return { ok: true };
    }
    return { ok: false };
  }
  ipcMain.handle('kriya:apps-here', here);
  return here;
}
