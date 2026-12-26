// Which item somebody means by a name (Whiteboard, AI Workforce).
import { plain } from '../universelib.js';

/** The item somebody means by a name: its id, its whole name, else the only one whose name has these words. */
export function meant(items, said) {
  const t = plain(said);
  const whole = items.find((x) => x.id === said || x.key === said) ?? items.find((x) => plain(x.name) === t);
  if (whole) return whole.id;
  const some = items.filter((x) => plain(x.name).includes(t));
  return some.length ? some[0].id : null;
}
