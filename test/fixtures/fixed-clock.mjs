// A fixed clock for a test's server (node --import test/fixtures/fixed-clock.mjs): KRIYA_TEST_CLOCK_SHIFT_MS moves
// Date (Date.now() and new Date()) by that many milliseconds, so the process starts at the instant the test picked and
// time still runs from there (sessions, breaks and timeouts behave as usual). The test computes the shift once, uses
// the same one for its own clock (clockShift below) and hands it to the server, so both agree to the millisecond.
// Used by test/topbar-browser.test.ts: "today" is the day in Asia/Kolkata, and a wall clock just after midnight
// split the seeded sessions over two days.

let total = 0;
/** The shift installed in this process so far (what a child process must get to agree with it). */
export const currentShift = () => total;

/** Install the shift in this process (a no-op for 0); it adds to one installed before. */
export function shiftClock(ms) {
  if (!ms) return;
  total += ms;
  const Real = globalThis.Date;
  class Shifted extends Real {
    constructor(...args) {
      if (args.length === 0) super(Real.now() + ms);
      else super(...args);
    }
    static now() {
      return Real.now() + ms;
    }
  }
  globalThis.Date = Shifted;
}

/** The shift from the real clock to `at` (an ISO time), taken now. */
export const clockShift = (at) => Date.parse(at) - Date.now();

shiftClock(Number(process.env.KRIYA_TEST_CLOCK_SHIFT_MS) || 0);
