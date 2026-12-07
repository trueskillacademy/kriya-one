import fs from 'node:fs';
import path from 'node:path';
import { paths } from './config.ts';
import { atomicWrite } from './store.ts';

// JAIL4 (founder, 7 Dec): in the city-park bake-off two workers' test servers collided on localhost 8765/8766, and one
// opened the other's page as its own. Each session (the master, each worker, on any engine) gets its own block of
// loopback ports: $PORT (the first) and $KRIYA_PORT_BASE … +19, in the engine's environment, so the commands it runs
// have them. The block is the session's for as long as the record stays (state/session-ports.json); a new session
// takes the lowest free block, and when all are taken the one given out longest ago. The jail (jail/proxy.go) is the
// wall: a command reaches only its own session's listeners; the block keeps sessions from colliding in the first place.

export const PORT_FIRST = 20000; // under Linux's ephemeral range (32768+) and clear of Kriya's own ports (7800, 7900…)
export const PORT_BLOCK = 20;
export const PORT_BLOCKS = 500; // 20000–29999

type Rec = { block: number; at: number };
type File = { version: 1; sessions: Record<string, Rec> };

const file = () => path.join(paths.state, 'session-ports.json');

function load(): File {
  try {
    const f = JSON.parse(fs.readFileSync(file(), 'utf8'));
    if (f?.version === 1 && f.sessions && typeof f.sessions === 'object') return f;
  } catch {}
  return { version: 1, sessions: {} };
}

/** The session's block: its first port (PORT_FIRST + block × PORT_BLOCK). */
export function portBlock(session: string): number {
  const f = load();
  const have = f.sessions[session];
  if (have && Number.isInteger(have.block) && have.block >= 0 && have.block < PORT_BLOCKS) return PORT_FIRST + have.block * PORT_BLOCK;
  const used = new Set(Object.values(f.sessions).map((r) => r.block));
  let block = -1;
  for (let i = 0; i < PORT_BLOCKS && block < 0; i++) if (!used.has(i)) block = i;
  if (block < 0) {
    // All taken: the block given out longest ago (its session is most likely gone).
    const [oldest] = Object.entries(f.sessions).sort((a, b) => a[1].at - b[1].at)[0]!;
    block = f.sessions[oldest]!.block;
    delete f.sessions[oldest];
  }
  f.sessions[session] = { block, at: Date.now() };
  try {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    atomicWrite(file(), JSON.stringify(f), 0o600);
  } catch {}
  return PORT_FIRST + block * PORT_BLOCK;
}

/** The engine's environment for its session: $PORT, $KRIYA_PORT_BASE and how many ports the block has. */
export function portEnv(session: string): Record<string, string> {
  const base = portBlock(session);
  return { PORT: String(base), KRIYA_PORT_BASE: String(base), KRIYA_PORT_COUNT: String(PORT_BLOCK) };
}

/** One line for a worker's standing rules. */
export const PORTS_LINE =
  'Test servers: start them on $PORT (or $KRIYA_PORT_BASE+n, n from 0 to 19): those localhost ports are yours alone. ' +
  'Another worker\'s localhost server is not yours: the command jail refuses it, and the page there is not your work.';
