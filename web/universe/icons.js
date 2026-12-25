// Kriya Universe's icons: an app's own (Lucide shapes, ISC licence, as in web/icons.js), else Kriya's.
import { icon } from '../icons.js';

const PATHS = {
  sheet: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 3v18"/>',
  doc: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>',
  slides: '<path d="M2 3h20"/><path d="M4 3v12a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V3"/><path d="m8 21 4-5 4 5"/>',
};

export function appIcon(name) {
  const i = icon(Object.hasOwn(PATHS, name) ? '' : name);
  if (Object.hasOwn(PATHS, name)) i.innerHTML = PATHS[name];
  return i;
}
