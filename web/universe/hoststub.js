// For an app's own tests and try-out page: a `host` without the desk (docs/UNIVERSE.md). `files`: { path: Uint8Array }.
export function stubHost({ id = 'app', name = 'App', theme = 'light', files = {} } = {}) {
  const kept = new Map(Object.entries(files).map(([path, bytes]) => [path, { bytes, first: bytes, stamp: 1 }]));
  const listeners = new Map();
  const events = [];
  const give = (path, bytes, stamp) => ({ path, name: path.split('/').at(-1), stamp: String(stamp), bytes: new Uint8Array(bytes).buffer });
  const get = (path) => kept.get(path) ?? (() => { throw Object.assign(new Error('There is no such file.'), { code: 'no_file' }); })();
  return {
    app: { id, name }, theme, working: false, room: { left: 0, right: 0, bottom: 74 }, events, kept,
    emit: (type, data) => void events.push({ type, data }),
    on: (type, f) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(f);
      return () => listeners.get(type).delete(f);
    },
    /** What the desk would tell the app. */
    tell: (type, data) => listeners.get(type)?.forEach((f) => f(data)),
    files: {
      read: async (path) => give(path, get(path).bytes, get(path).stamp),
      first: async (path) => give(path, get(path).first, 1),
      write: async ({ path, bytes, stamp }) => {
        const f = get(path);
        if (String(f.stamp) !== String(stamp)) throw Object.assign(new Error('The file was changed by something else.'), { code: 'changed' });
        f.bytes = new Uint8Array(bytes);
        return { path, stamp: String(++f.stamp) };
      },
      create: async ({ name: want, bytes }) => {
        let path = want;
        for (let i = 2; kept.has(path); i++) path = want.replace(/(\.\w+)?$/, ` ${i}$1`);
        kept.set(path, { bytes: new Uint8Array(bytes), first: new Uint8Array(bytes), stamp: 1 });
        return { path, name: path, stamp: '1' };
      },
    },
  };
}
