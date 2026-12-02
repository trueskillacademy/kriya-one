// "Something the master's instructions depend on changed" (N17): a phone paired or removed, a vault entry added,
// computer control switched, a card on the board … The modules that keep that state call setupChanged(); master.ts
// listens (debounced) and writes CLAUDE.md / AGENTS.md again. Nothing here imports the rest, so any module can use it.

type Listener = (reason: string) => void;
const listeners: Listener[] = [];

export const onSetupChanged = (fn: Listener) => void listeners.push(fn);

export function setupChanged(reason: string) {
  for (const fn of listeners) {
    try {
      fn(reason);
    } catch (e) {
      console.error(`setup changed (${reason}): ${(e as Error).message}`);
    }
  }
}
