// The OS view's own choices, as the Settings panel (panels/settings.js) shows and changes them: `desk.osPrefs`. What was
// chosen is kept by the server with the desktop (/api/os/desk/layout); Kriya's window and the desktop's menu change the same
// values, and tell it here, so every place shows the same.
//   get() → { form, talk, wallpaper } · set(key, value) · keep(key, value): changed at its own place, only to be kept
//   on(f): something changed · wallpapers() → [{ id, name }] · switchTo('classic')
//   parts() → Promise<[{ id, name, state, size, text }] | null> · removePart(id)
import { SCENES } from './art.js';

const megabytes = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);

/** o: { kept, save(patch), scene: { get(), set(id) }, form(f), talk(w), classic() } */
export function makePrefs(desk, o) {
  const now = { form: o.kept.form ?? 'float', talk: o.kept.talk ?? 'hold' };
  const heard = new Set();
  const changed = () => heard.forEach((f) => f());
  const partOf = (p) => ({ id: p.id, name: p.name, state: p.state, size: p.size ? megabytes(p.size) : '', text: p.state === 'loading' ? `Downloading, ${p.size ? Math.round((p.done / p.size) * 100) : 0}%` : p.note ?? '' });
  return {
    get: () => ({ ...now, wallpaper: o.scene.get() }),
    set(key, value) {
      if (key === 'wallpaper') o.scene.set(value);
      else if (now[key] !== value) (key === 'form' ? o.form : o.talk)(value); // it tells keep() itself
    },
    keep(key, value) {
      if (now[key] === value) return;
      now[key] = value;
      o.save({ [key]: value });
      changed();
    },
    changed,
    on: (f) => (heard.add(f), () => heard.delete(f)),
    wallpapers: () => Object.entries(SCENES).map(([id, s]) => ({ id, name: s.name })),
    /** Only what is on this computer or on its way; null: could not be asked. */
    parts: () => desk.api('/api/os/newapp/list').then((r) => r.parts.filter((p) => p.state === 'have' || p.state === 'loading').map(partOf), () => null),
    removePart: (id) => desk.api('/api/os/newapp/parts/remove', { body: { id } }),
    switchTo: async (view) => view === 'classic' && o.classic(),
  };
}
