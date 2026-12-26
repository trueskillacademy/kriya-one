// The size an app's window opens at in the OS view: `"window": {"width": 360, "height": 560}` in a built-in app's app.json or
// an installed tool's manifest.json. In px, of the app's own page: the title bar comes on top. `"fill": true`: it opens over
// the whole area, and the size is the one its title bar button goes back to. Where it stands: web/universe/winrect.js.

export interface AppWindow {
  width?: number;
  height?: number;
  fill?: true;
}
export const WINDOW_LIMITS = { width: [280, 2000], height: [200, 1400] } as const;

const side = (v: unknown, [min, max]: readonly [number, number]) => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

/** What a manifest says, checked. A size that is not two sensible whole numbers doesn't count; null: it says nothing usable. */
export function windowOf(v: unknown): AppWindow | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const size = side(o.width, WINDOW_LIMITS.width) && side(o.height, WINDOW_LIMITS.height);
  if (!size && o.fill !== true) return null;
  return { ...(size ? { width: o.width as number, height: o.height as number } : {}), ...(o.fill === true ? { fill: true as const } : {}) };
}

const KINDS: [RegExp, number, number][] = [
  [/\b(dashboards?|crm|calendars?|kanban|boards?|spreadsheets?|inventory|invoices?|reports?|charts?|editors?|planners?|gallery|galleries|maps?)\b/i, 1080, 700],
  [/\b(calculators?|timers?|stopwatch(?:es)?|clocks?|converters?|counters?|dice|metronomes?|pomodoro)\b/i, 360, 560],
  [/\b(lists?|to-?dos?|notes?|trackers?|logs?|diary|diaries|journals?|habits?|reminders?|checklists?)\b/i, 480, 680],
];
/** A first idea from the description of a new app; who builds it may know better. */
export function suggestWindow(want: string): { width: number; height: number } {
  const k = KINDS.find(([re]) => re.test(want));
  return k ? { width: k[1], height: k[2] } : { width: 760, height: 620 };
}
/** The rule for whoever builds an app, in one wording (osnewapp.ts, publish.ts). */
export const windowRule = (s: { width: number; height: number }) =>
  `"window" is the size in px at which its page opens on a desktop (whole numbers, width ${WINDOW_LIMITS.width.join(' to ')}, height ${WINDOW_LIMITS.height.join(' to ')}). Decide it for this app: ${s.width} x ${s.height} is a first guess from the description; a calculator is about 360 x 560, a list 480 x 680. The first screen must look right at exactly that size, without scrolling sideways. Only an app that needs all the room there is adds "fill": true.`;
