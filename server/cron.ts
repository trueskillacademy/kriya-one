// Schedules for automations (automations.ts): five-field cron ("m h dom mon dow"), evaluated on the wall clock of a
// time zone (the user's; IST by default), and plain words turned into cron ("every weekday 10:00", "every 15 minutes",
// "every month on the 1st at 9am"). Pure: no timers, no state, so the tests run it on a fake clock.

export const DEFAULT_TZ = 'Asia/Kolkata';

export class CronError extends Error {}

export interface Cron {
  minute: Set<number>;
  hour: Set<number>;
  dom: Set<number>;
  month: Set<number>;
  dow: Set<number>;
  // Vixie cron: when both day fields are restricted, either one matching is enough.
  domStar: boolean;
  dowStar: boolean;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function field(src: string, min: number, max: number, names?: string[]): Set<number> {
  const out = new Set<number>();
  const num = (s: string) => {
    const i = names?.indexOf(s.slice(0, 3).toLowerCase()) ?? -1;
    const n = i >= 0 ? i + (min === 1 ? 1 : 0) : /^\d+$/.test(s) ? Number(s) : NaN;
    if (!Number.isInteger(n)) throw new CronError(`"${s}" is not a number`);
    return n;
  };
  for (const part of src.split(',')) {
    const [range, stepS] = part.split('/');
    const step = stepS === undefined ? 1 : Number(stepS);
    if (!Number.isInteger(step) || step < 1) throw new CronError(`bad step in "${part}"`);
    let lo: number;
    let hi: number;
    if (range === '*') [lo, hi] = [min, max];
    else if (range.includes('-')) [lo, hi] = range.split('-').map(num) as [number, number];
    else [lo, hi] = [num(range), stepS === undefined ? num(range) : max];
    if (lo < min || hi > max || lo > hi) throw new CronError(`"${part}" is out of range ${min}-${max}`);
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

export function parseCron(expr: string): Cron {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) throw new CronError('cron has five fields: minute hour day-of-month month day-of-week');
  return {
    minute: field(parts[0], 0, 59),
    hour: field(parts[1], 0, 23),
    dom: field(parts[2], 1, 31),
    month: field(parts[3], 1, 12, MONTHS),
    // Sunday is 0 or 7.
    dow: new Set([...field(parts[4], 0, 7, DAYS)].map((d) => d % 7)),
    domStar: parts[2] === '*',
    dowStar: parts[4] === '*',
  };
}

export function validTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const fmts = new Map<string, Intl.DateTimeFormat>();
/** The wall clock in a time zone: year, month (1-12), day, hour, minute, weekday (0 = Sunday). */
export function wall(t: number, tz: string) {
  let f = fmts.get(tz);
  if (!f) fmts.set(tz, (f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', weekday: 'short' })));
  const p: Record<string, string> = {};
  for (const x of f.formatToParts(new Date(t))) p[x.type] = x.value;
  return { year: +p.year, month: +p.month, day: +p.day, hour: +p.hour % 24, minute: +p.minute, dow: DAYS.indexOf(p.weekday.slice(0, 3).toLowerCase()) };
}

const MIN = 60_000;

/** The first minute strictly after `after` (ms) that the cron matches on the wall clock of `tz`; null within ~2 years. */
export function nextFire(expr: string | Cron, after: number, tz = DEFAULT_TZ): number | null {
  const c = typeof expr === 'string' ? parseCron(expr) : expr;
  let t = Math.floor(after / MIN) * MIN + MIN;
  const end = after + 800 * 24 * 3600_000;
  while (t < end) {
    const w = wall(t, tz);
    const dayOk = c.domStar && c.dowStar ? true : c.domStar ? c.dow.has(w.dow) : c.dowStar ? c.dom.has(w.day) : c.dom.has(w.day) || c.dow.has(w.dow);
    if (!c.month.has(w.month) || !dayOk) t += ((24 - w.hour) * 60 - w.minute) * MIN;
    else if (!c.hour.has(w.hour)) t += (60 - w.minute) * MIN;
    else if (!c.minute.has(w.minute)) t += MIN;
    else return t;
  }
  return null;
}

/** The latest fire time in (from, to], or null: what a machine that was off missed. */
export function lastFireBetween(expr: string, from: number, to: number, tz = DEFAULT_TZ): number | null {
  const c = parseCron(expr);
  let last: number | null = null;
  for (let t = nextFire(c, from, tz); t !== null && t <= to; t = nextFire(c, t, tz)) last = t;
  return last;
}

// ---------------------------------------------------------------- plain words

const TZ_WORDS: Record<string, string> = { ist: 'Asia/Kolkata', utc: 'UTC', gmt: 'UTC', cet: 'Europe/Berlin', cest: 'Europe/Berlin', bst: 'Europe/London', est: 'America/New_York', edt: 'America/New_York', pst: 'America/Los_Angeles', pdt: 'America/Los_Angeles', sgt: 'Asia/Singapore', gst: 'Asia/Dubai', jst: 'Asia/Tokyo' };
const DAY_WORDS: Record<string, number> = { sunday: 0, sun: 0, monday: 1, mon: 1, tuesday: 2, tue: 2, tues: 2, wednesday: 3, wed: 3, thursday: 4, thu: 4, thur: 4, thurs: 4, friday: 5, fri: 5, saturday: 6, sat: 6 };

export interface Schedule {
  cron: string;
  timezone: string;
}

/**
 * A schedule from what the user said, or raw cron: "every weekday 10:00 IST", "daily at 9am", "every monday and
 * thursday at 18:30", "every 15 minutes", "every 2 hours", "hourly", "every month on the 1st at 08:00", "0 10 * * 1-5".
 * A time zone named at the end (IST, UTC, Europe/Berlin) wins over `tz`.
 */
export function parseSchedule(text: string, tz = DEFAULT_TZ): Schedule {
  let s = text.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!s) throw new CronError('say when, e.g. "every weekday 10:00"');
  // A zone at the end: an abbreviation or an IANA name.
  const iana = text.trim().match(/\s(?:in\s)?([A-Za-z_]+\/[A-Za-z_]+(?:\/[A-Za-z_]+)?)$/);
  if (iana && validTimeZone(iana[1])) {
    tz = iana[1];
    s = s.slice(0, s.length - iana[0].length).trim();
  } else {
    const ab = s.match(/\s(?:in\s)?([a-z]{3,4})$/);
    if (ab && TZ_WORDS[ab[1]]) {
      tz = TZ_WORDS[ab[1]];
      s = s.slice(0, s.length - ab[0].length).trim();
    }
  }
  if (!validTimeZone(tz)) throw new CronError(`unknown time zone ${tz}`);
  if (/^[\d*,/\-a-z]+( [\d*,/\-a-z]+){4}$/.test(s) && /^[\d*]/.test(s)) {
    parseCron(s);
    return { cron: s, timezone: tz };
  }
  const done = (cron: string) => (parseCron(cron), { cron, timezone: tz });

  let m: RegExpMatchArray | null;
  if (/^every minute$/.test(s)) return done('* * * * *');
  if ((m = s.match(/^every (\d+) ?(?:minutes|mins?|m)$/))) {
    const n = Number(m[1]);
    if (n < 1 || n > 59) throw new CronError('every 1 to 59 minutes');
    return done(`*/${n} * * * *`);
  }
  if (/^(every hour|hourly)$/.test(s)) return done('0 * * * *');
  if ((m = s.match(/^every (\d+) ?(?:hours|hrs?|h)$/))) {
    const n = Number(m[1]);
    if (n < 1 || n > 23) throw new CronError('every 1 to 23 hours');
    return done(`0 */${n} * * *`);
  }

  // The time of day, wherever it is: "at 10:00", "10am", "9:30 pm", "noon", "midnight".
  let hour = 9;
  let minute = 0;
  let timed = false;
  const tm = s.match(/(?:\bat )?\b(noon|midnight|(\d{1,2})(?:[:.](\d{2}))? ?(am|pm|a\.m\.|p\.m\.)?)(?=$|\s|,)/);
  // A bare number is a time only after "at" or with am/pm or minutes ("on the 1st" is not a time).
  if (tm && (tm[1] === 'noon' || tm[1] === 'midnight' || tm[3] || tm[4] || tm[0].startsWith('at '))) {
    timed = true;
    if (tm[1] === 'noon') hour = 12;
    else if (tm[1] === 'midnight') hour = 0;
    else {
      hour = Number(tm[2]);
      minute = Number(tm[3] ?? 0);
      const ap = tm[4]?.[0];
      if (ap && (hour < 1 || hour > 12)) throw new CronError(`"${tm[1]}" is not a time`);
      if (ap === 'p' && hour < 12) hour += 12;
      if (ap === 'a' && hour === 12) hour = 0;
    }
    if (hour > 23 || minute > 59) throw new CronError(`"${tm[1]}" is not a time`);
    s = (s.slice(0, tm.index) + s.slice(tm.index! + tm[0].length)).replace(/\s+/g, ' ').trim();
  }
  s = s.replace(/ (at|on)$/, '').trim();

  if (/^(every day|daily|each day|everyday)$/.test(s) || (!s && timed)) return done(`${minute} ${hour} * * *`);
  if (/^(every )?(weekday|weekdays|working day|working days|business day|business days)$/.test(s) || /^(mon|monday) ?(-|to|through) ?(fri|friday)$/.test(s)) return done(`${minute} ${hour} * * 1-5`);
  if (/^(every )?(weekend|weekends)$/.test(s)) return done(`${minute} ${hour} * * 0,6`);
  if ((m = s.match(/^(?:every |on |each )?((?:[a-z]+)(?:(?:,? and |, ?| & )[a-z]+)*)$/))) {
    const names = m[1].split(/,? and |, ?| & /).map((w) => w.replace(/s$/, ''));
    if (names.every((w) => w in DAY_WORDS)) return done(`${minute} ${hour} * * ${[...new Set(names.map((w) => DAY_WORDS[w]))].sort().join(',')}`);
  }
  if ((m = s.match(/^(?:every month|monthly)(?: on)?(?: the)? (\d{1,2})(?:st|nd|rd|th)?$/)) || (m = s.match(/^(?:on )?(?:the )?(\d{1,2})(?:st|nd|rd|th)? (?:of )?every month$/))) {
    const d = Number(m[1]);
    if (d < 1 || d > 31) throw new CronError('a day of the month is 1 to 31');
    return done(`${minute} ${hour} ${d} * *`);
  }
  throw new CronError(`can't read "${text}" as a schedule: try "every weekday 10:00", "every day at 9am", "every 30 minutes" or cron like "0 10 * * 1-5"`);
}

/** The schedule in a few words, for lists: "weekdays 10:00 (Asia/Kolkata)". */
export function describe(cron: string, tz: string): string {
  const [mi, h, dom, mon, dow] = cron.split(/\s+/);
  const time = /^\d+$/.test(mi) && /^\d+$/.test(h) ? `${h.padStart(2, '0')}:${mi.padStart(2, '0')}` : null;
  let what = cron;
  if (time && dom === '*' && mon === '*') {
    if (dow === '*') what = `every day ${time}`;
    else if (dow === '1-5') what = `weekdays ${time}`;
    else if (dow === '0,6') what = `weekends ${time}`;
    else if (/^[\d,]+$/.test(dow)) what = `${dow.split(',').map((d) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][+d % 7]).join(', ')} ${time}`;
  } else if (time && /^\d+$/.test(dom) && mon === '*' && dow === '*') what = `monthly on day ${dom} ${time}`;
  else if (/^\*\/\d+$/.test(mi) && h === '*' && dom === '*' && mon === '*' && dow === '*') what = `every ${mi.slice(2)} min`;
  else if (mi === '0' && h === '*' && dom === '*') what = 'every hour';
  else if (mi === '0' && /^\*\/\d+$/.test(h) && dom === '*') what = `every ${h.slice(2)} h`;
  return `${what} (${tz})`;
}
