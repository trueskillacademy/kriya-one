// Red team 0.4.11 (low): the sign-in page's password guessing, slowed per address. After MAX wrong passwords from one
// address within WINDOW, every sign-in from it (a right password too) gets 429 until the window has passed since the
// first of them; a right password clears that address's count. In memory: a restart forgets it.

const MAX = 10;
const WINDOW = 15 * 60_000;
const KEEP = 10_000; // addresses remembered at most (the oldest are dropped)

const fails = new Map<string, { first: number; n: number }>();

/** Milliseconds until `ip` may try again (0: it may now). */
export function blocked(ip: string, now = Date.now()): number {
  const f = fails.get(ip);
  if (!f) return 0;
  if (now - f.first >= WINDOW) {
    fails.delete(ip);
    return 0;
  }
  return f.n >= MAX ? f.first + WINDOW - now : 0;
}

/** A wrong password from `ip`. */
export function failed(ip: string, now = Date.now()) {
  const f = fails.get(ip);
  if (!f || now - f.first >= WINDOW) {
    fails.delete(ip);
    fails.set(ip, { first: now, n: 1 });
    if (fails.size > KEEP) fails.delete(fails.keys().next().value!);
  } else f.n++;
}

/** A right password from `ip`. */
export const succeeded = (ip: string) => void fails.delete(ip);

/** (Tests.) */
export const reset = () => fails.clear();
