/** Install a clock shift (ms) in this process; it adds to one installed before. */
export function shiftClock(ms: number): void;
/** The shift installed in this process so far. */
export function currentShift(): number;
/** The shift from the real clock to `at` (an ISO time), taken now. */
export function clockShift(at: string): number;
