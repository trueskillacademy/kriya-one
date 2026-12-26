import type { Page } from 'playwright-core';

/** A made-up computer joined with Kriya, speaking kriya-host's protocol (as in test/ui1-devices-browser.test.ts). Returns its goodbye. */
export async function joinMachine(p: Page, base: string, name: string): Promise<() => void> {
  const code = await p.evaluate(async ([label, b]) => {
    const { panelFetch } = await import('/ui/panelauth.js' as any);
    const r = await panelFetch('/api/one/machines/join-code', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ label, base: b }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error);
    return j.code as string;
  }, [name, base]);
  const info = { hostname: name, os: 'linux', arch: 'arm64', version: '0.4.17', url: base, root: '/home/u/.kriya-host/root' };
  const r = await fetch(`${base}/host/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name, info }) });
  const j = (await r.json()) as any;
  if (!r.ok) throw new Error(JSON.stringify(j));
  const ws = new WebSocket(`${base.replace('http', 'ws')}/host/connect`, { headers: { authorization: `Bearer ${j.key}` } } as any);
  await new Promise<void>((resolve, reject) => ((ws.onopen = () => resolve()), (ws.onerror = () => reject(new Error('the made-up computer was refused')))));
  const caps = {
    cpus: 8, docker: true, gpus: [{ name: 'Test GPU', memMiB: 24576 }], jobs: ['claude', 'task'], tmux: true,
    guard: { available: true, backend: 'bwrap', reason: '', hint: '', network: true, landlockAbi: 7, bwrap: '0.11.0', blocked: ['~/.ssh', '~/.gnupg'] },
    claude: { found: true, path: '/u/.local/bin/claude', login: 'credentials', version: '2.1.322' },
    engines: [{ id: 'claude', found: true, version: '2.1.322', signedIn: true, by: 'user' }, { id: 'codex', found: false }, { id: 'opencode', found: true, version: '1.19.6', by: 'kriya' }],
    harnessSetup: { node: 'v24.1.0', npm: true, prefix: '/u/.kriya-host/harnesses', native: true, gortex: '', installs: [] },
  };
  ws.send(JSON.stringify({ t: 'hello', info, caps }));
  ws.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data));
    if (m.t === 'call') ws.send(JSON.stringify({ t: 'result', id: m.id, ok: true, result: null }));
  };
  return () => ws.close();
}
