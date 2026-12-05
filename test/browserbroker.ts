// Tests that need the web-browser tool's Chromium start it as the tool does since SEC1 part 3: through its broker
// (tools/web-browser/lib/browserd.mjs: --remote-debugging-pipe, no port), reached on the broker's Unix socket.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { connectUrl, jsonRequest, placement } from '../tools/web-browser/lib/sockcdp.mjs';

const BROWSERD = path.resolve(import.meta.dirname, '..', 'tools', 'web-browser', 'lib', 'browserd.mjs');

export type Broker = { proc: ChildProcess; socket: string; json: (p: string) => Promise<any>; onPage: (id: string, method: string, params?: Record<string, unknown>) => Promise<any>; kill: () => void };

export async function startBroker(state: string, exe: string, extraArgs: string[] = []): Promise<Broker> {
  fs.mkdirSync(path.join(state, 'profile'), { recursive: true });
  const socket = placement(state).socket;
  const opts = { state, exe, display: 'headless', userAgent: '', viewport: { width: 1280, height: 800 }, extraArgs };
  const proc = spawn(process.execPath, [BROWSERD, JSON.stringify(opts)], { stdio: 'ignore' });
  for (let i = 0; i < 150; i++) {
    if (await jsonRequest(socket, '/json/version', 1000).then(() => true, () => false)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const json = (p: string) => jsonRequest(socket, p, 5000);
  async function onPage(id: string, method: string, params: Record<string, unknown> = {}) {
    const ws = connectUrl(socket, `kriya-browser:page/${id}`);
    await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
    const out = await new Promise<any>((r) => {
      ws.onmessage = (e: { data: string }) => { const m = JSON.parse(String(e.data)); if (m.id === 1) r(m); };
      ws.send(JSON.stringify({ id: 1, method, params }));
    });
    ws.close();
    return out.result;
  }
  return { proc, socket, json, onPage, kill: () => proc.kill('SIGTERM') };
}
