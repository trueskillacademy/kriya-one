// Kriya's own desktop program with a played Electron, for test/appsmac-desktop.test.ts and test/appssetup-desktop.test.ts.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { tmpDir } from './harness.ts';

const { installAppsMac }: any = await import('../desktop/appsmac.mjs' as any);
export const ROOT = path.resolve(import.meta.dirname, '..');
export const ORIGIN = 'https://box.example.ts.net';
export const SECRET = 'a'.repeat(43);
export const CODE = 'ABCD-EFGH-JKMN';
export const BAD = ['', 'x', `${CODE} --url https://evil.example`, `${CODE}\n`, '--help', '$(id)', '../../x', 'https://evil.example', null, undefined, {}, [CODE], 5];

export function home(...hosts: [dir: string, config: object][]) {
  const h = tmpDir('kriya-appsmac-');
  for (const [d, c] of hosts) {
    fs.mkdirSync(path.join(h, d, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(h, d, 'bin', 'kriya-host'), '');
    fs.writeFileSync(path.join(h, d, 'config.json'), JSON.stringify(c));
  }
  return h;
}
/** `more`: what else is installed on the played Electron. */
export function play(o: any = {}, more?: (ipcMain: any, common: any, s: any, o: any) => void) {
  const s: any = { ran: [], asked: [], fetched: [], log: [], h: {} };
  const ipcMain = { handle: (n: string, f: any) => void (s.h[n] = f) };
  const common = { target: () => o.target ?? { mode: 'remote', origin: ORIGIN }, allowed: () => o.allowed ?? true, log: (t: string) => s.log.push(t), platform: o.platform ?? 'darwin', home: o.home ?? home(), exec: async (file: string, args: string[], x: any) => (s.ran.push({ file, args, env: x.env }), o.exec?.(file, args) ?? { ok: true, out: '' }) };
  installAppsMac({ ipcMain } as any, common as any);
  more?.(ipcMain, common, s, o);
  s.here = (x: unknown) => s.h['kriya:apps-here']({}, x);
  return s;
}

/** What a page of this role gets from desktop/preload.cjs, and what it sends. */
export function preload() {
  const src = fs.readFileSync(path.join(ROOT, 'desktop', 'preload.cjs'), 'utf8');
  const sent: any[] = [];
  const roles = (role: string) => {
    const out: any = {};
    const electron = { contextBridge: { exposeInMainWorld: (_n: string, o: any) => Object.assign(out, o) }, ipcRenderer: { invoke: (...a: any[]) => (sent.push(a), Promise.resolve()), on() {}, send() {}, sendSync: (n: string) => (n === 'kriya:preload-info' ? { role, serverName: 'Box' } : false) }, webUtils: {} };
    try {
      vm.runInNewContext(src, { require: () => electron, process: { platform: 'darwin', argv: [`--kriya-role=${role}`], versions: {}, env: {}, isMainFrame: true }, window: { addEventListener() {} }, location: role === 'local' ? { protocol: 'http:', hostname: '127.0.0.1', pathname: '/' } : { protocol: 'https:', hostname: 'box.example.ts.net', pathname: '/' }, document: { addEventListener() {} }, console });
    } catch (e) {
      assert.fail(`preload: ${(e as Error).message}`);
    }
    return out;
  };
  return { roles, sent };
}
