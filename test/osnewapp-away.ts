// A played Mac elsewhere for test/osnewapp-away.test.ts and osnewapp-mac-browser.test.ts: what server/osnewappmac.ts says and does there.
import fs from 'node:fs';
import path from 'node:path';
import { NewAppError } from '../server/osnewapprules.ts';

export function playedMac() {
  const m = {
    elsewhere: true, known: true, here: true, online: true, old: false, web: true, swift: 'none' as 'none' | 'ready' | 'old',
    fail: null as null | (() => Error), gate: null as Promise<void> | null,
    puts: [] as { to: any; a: any; files: string[] }[], opened: [] as any[],
    reset: () => void Object.assign(m, { elsewhere: true, known: true, here: true, online: true, old: false, web: true, swift: 'none', fail: null, gate: null, puts: [], opened: [] }),
    deps: {
      elsewhere: () => m.elsewhere,
      machineOf: () => (m.known && m.here ? { id: 'm1', label: 'studio' } : null),
      macView: (x: any) => (!x ? { state: 'none' } : !m.online ? { state: 'off', name: 'studio' } : m.old ? { state: 'old', name: 'studio' } : { state: 'ready', name: 'studio', web: m.web, swift: m.swift }),
      canSwift: () => m.swift === 'ready',
      macMinimum: () => '14.0',
      isOnline: () => m.online,
      put: async (to: any, a: any) => {
        if (!m.online) throw new NewAppError(503, 'away', 'studio is asleep or not connected.');
        await m.gate;
        if (m.fail) throw m.fail();
        m.puts.push({ to, a, files: (fs.readdirSync(a.folder, { recursive: true }) as string[]).map((f) => f.split(path.sep).join('/')) });
        return {};
      },
      open: async (to: any, id: string, file: string) => (m.opened.push([to.id, id, file]), {}),
    } as any,
  };
  return m;
}
