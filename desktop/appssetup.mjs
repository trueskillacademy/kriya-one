// REMOTENATIVE1: "Set up this MacBook", the one button. Kriya on another computer makes apps for this Mac; for that its
// small helper (Kriya Host) has to be here. A server must never bring a program onto this computer by itself, so:
//   - the page gives a join code and nothing else; its form is checked
//   - the address is the one the person chose for this program, never one from the page
//   - this program asks in a window of its own and names that address. Without a yes nothing is fetched or changed
//   - the installer is the one inside this program. The helper comes from Kriya's own address for this very version, and
//     the installer refuses it unless its SHA-256 is the published one (host/install/install.sh)
//   - it is joined for apps only: no jobs, no desktop, no phone, no shell (host/macapp.go). One that was joined before
//     by hand stays what it is and is only brought up to date
// No administrator rights: everything is in the person's own home.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { joined, plainEnv, run } from './appsmac.mjs';

export const CODE = /^[0-9A-HJKMNP-TV-Z]{4}(?:-[0-9A-HJKMNP-TV-Z]{4}){2}$/;
/** Where every Kriya Host comes from (docs/HOST.md). */
export const PORTAL = 'https://getkriya.in';
const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

export const sumOf = (text, name) => String(text).split('\n').map((l) => l.match(/^([0-9a-f]{64}) [ *](\S+)\s*$/)).find((m) => m?.[2] === name)?.[1] ?? null;
/** What the installer inside this program is started with. All of it is known here. `code` null: it is joined already. */
export const installArgs = ({ script, origin, version, sha256, code }) => [script, '--url', origin, '--portal', PORTAL, '--version', version, '--sha256', sha256, ...(code ? ['--join', code, '--apps-only'] : [])];

export function installAppsSetup({ app, dialog, ipcMain }, { target, server, appRoot, allowed, owner, log, platform = process.platform, arch = process.arch, home = os.homedir(), exec = run, fetchImpl = globalThis.fetch }) {
  let busy = false;
  const no = (error) => ({ ok: false, error });
  async function setup(ev, code) {
    const t = target();
    if (!allowed(ev) || t?.mode !== 'remote' || platform !== 'darwin') return no('not allowed');
    if (typeof code !== 'string' || !CODE.test(code)) return log('apps: refused, not a join code'), no('not allowed');
    if (busy) return no('Kriya is already setting up this MacBook.');
    busy = true;
    try {
      const origin = t.origin;
      const { response } = await dialog.showMessageBox(owner(ev), {
        type: 'question', title: app.name, message: `Set up this Mac for apps from ${server() || origin}?`,
        detail: `${origin}\n\nKriya adds a small helper to your home folder. It starts when you log in, and puts apps that are made in this Kriya into your own Applications folder and opens them. It can do nothing else there: no commands, no files, no screen.\n\nSay yes only if this is your Kriya. You can remove it in Kriya under Settings, Devices, Machines.`,
        buttons: ['Set up', 'Not now'], defaultId: 1, cancelId: 1, noLink: true,
      });
      if (response !== 0) return { ok: false, cancelled: true };
      const root = appRoot();
      const script = path.join(root, 'host', 'install', 'install.sh');
      const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
      if (!VERSION.test(version) || !fs.existsSync(script)) throw new Error(`no installer in ${root}`);
      const name = `kriya-host-darwin-${arch === 'arm64' ? 'arm64' : 'amd64'}`;
      let sha256;
      try {
        const r = await fetchImpl(`${PORTAL}/host/${version}/SHA256SUMS`, { redirect: 'error', signal: AbortSignal.timeout(20_000) });
        sha256 = r.ok ? sumOf(await r.text(), name) : null;
        if (!sha256) log(`apps: ${PORTAL} has no ${name} ${version} (${r.status})`);
      } catch (e) {
        log(`apps: ${e?.message ?? e}`);
        return no('Kriya could not reach the download. Check the internet connection. Nothing was changed on this MacBook.');
      }
      if (!sha256) return no('The helper for this version of Kriya is not there to download. Update Kriya on this MacBook, then try again. Nothing was changed.');
      const mine = joined(home, origin).some((h) => h.url === origin);
      const r = await exec('/bin/sh', installArgs({ script, origin, version, sha256, code: mine ? null : code }), { env: plainEnv(), ms: 5 * 60_000 });
      if (r.ok) return log(`apps: this Mac is set up for ${origin}`), { ok: true };
      log(`apps: the set-up ended: ${r.out.replaceAll(code, '(code)').slice(-1500)}`);
      return no('The helper could not be added. The reason is in Kriya’s log on this MacBook.');
    } catch (e) {
      log(`apps: ${e?.message ?? e}`);
      return no('The set-up did not work. The reason is in Kriya’s log on this MacBook.');
    } finally {
      busy = false;
    }
  }
  ipcMain.handle('kriya:apps-setup', setup);
  return setup;
}
