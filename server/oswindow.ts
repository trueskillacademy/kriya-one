// The size an app's window opens at in the OS view: `"window": {"width": 360, "height": 560}` in a built-in app's app.json or
// an installed tool's manifest.json. In px, of the app's own page: the title bar comes on top. `"fill": true`: it opens over
// the whole area, and the size is the one its title bar button goes back to. Where it stands: web/universe/winrect.js.
// `"frame": "thin"`: no title bar; the page fills the window inside a thin edge and keeps the proportions of its size (a phone's
// screen). Only for a tool that comes with Kriya: an app somebody made could pass itself off as something else without one.

export interface AppWindow {
  width?: number;
  height?: number;
  fill?: true;
  frame?: 'thin';
}
export const WINDOW_LIMITS = { width: [280, 2000], height: [200, 1400] } as const;

const side = (v: unknown, [min, max]: readonly [number, number]) => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

/** What a manifest says, checked. A size that is not two sensible whole numbers doesn't count; null: it says nothing usable.
    ours: it comes with Kriya, so it may leave its title bar out. */
export function windowOf(v: unknown, ours = false): AppWindow | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const size = side(o.width, WINDOW_LIMITS.width) && side(o.height, WINDOW_LIMITS.height);
  if (!size && o.fill !== true) return null;
  return { ...(size ? { width: o.width as number, height: o.height as number } : {}), ...(o.fill === true ? { fill: true as const } : {}), ...(ours && size && o.frame === 'thin' ? { frame: 'thin' as const } : {}) };
}

/** What is kept of an app's window once somebody gave it another size or place (web/universe/winrect.js). */
export interface Kept {
  width?: number;
  height?: number;
  /** The app's own size when that was done ("360x560"): once the app says another one, that one is newer. */
  of?: string;
  /** The window's middle, as parts of the desktop's width and height. */
  cx?: number;
  cy?: number;
}
const LARGEST = 10_000; // by hand a window may be as large as the screen
const LEAST = 160; // and one with a thin edge, a phone, narrower than any other (winrect.js SHORT); `thin` is asked only then
export function keptOf(v: unknown, thin: () => boolean = () => false): Kept | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const part = (x: unknown): x is number => typeof x === 'number' && x >= 0 && x <= 1;
  const from = (least: number) => side(o.width, [least, LARGEST]) && side(o.height, [Math.min(least, WINDOW_LIMITS.height[0]), LARGEST]);
  const size = (from(WINDOW_LIMITS.width[0]) || (from(LEAST) && thin())) && typeof o.of === 'string' && /^(\d{3,4}x\d{3,4})?$/.test(o.of);
  const place = part(o.cx) && part(o.cy);
  if (!size && !place) return null;
  return { ...(size ? { width: o.width as number, height: o.height as number, of: o.of as string } : {}), ...(place ? { cx: o.cx as number, cy: o.cy as number } : {}) };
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
