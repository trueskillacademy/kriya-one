// Working in the user's apps, set up from Companion's window (server/agentdesktop.ts): what is missing, in plain words,
// and the step that is the user's: the download starts by their click, the system's permission is theirs to give.
// The longer steps are on Companion's card in Settings.

const LATER = ['desktop-later', 'Not now', ''];
const GO = (label) => ['desktop-setup', label, 'go'];
const UNTIL = 'Until then I can talk with you and work on files.';

/** The box for one state of the set-up ({ state, why, percent, platform, permission }), or null: nothing is missing. */
export function setupBox(d, { access = false } = {}) {
  switch (d?.state) {
    case 'new':
      return { icon: 'laptop', title: 'To use your apps, set that up once', sub: `Kriya downloads a small program and checks it. ${UNTIL}`, acts: [GO('Set it up'), LATER] };
    case 'off':
      return { icon: 'laptop', title: 'May Kriya use your apps?', sub: `You switched that off before, so it stays off unless you say so here. ${UNTIL}`, acts: [GO('Yes, set it up'), LATER] };
    case 'missing':
      return { icon: 'laptop', title: 'The program for your apps is not here any more', sub: UNTIL, acts: [GO('Get it again'), LATER] };
    case 'downloading':
      return { icon: 'spin', title: 'Getting the program for your apps…', sub: d.percent === null || d.percent === undefined ? '' : `${d.percent}%`, acts: [] };
    case 'failed':
      return { icon: 'triangle-alert', title: 'That download didn’t work', sub: d.why ?? '', alert: true, acts: [GO('Try again'), LATER] };
    case 'permission': {
      const mac = d.platform === 'darwin';
      const node = d.permission?.entry ?? 'node';
      return {
        icon: 'laptop',
        title: mac ? `One more step: allow “${node}”` : 'One more step: this computer must allow it',
        sub: mac ? `System Settings → Privacy & Security → Accessibility: turn on “${node}”. Turning on “Kriya One” is not enough.` : 'Turn on Settings → Accessibility on this computer.',
        acts: [...(access ? [['desktop-access', 'Open that setting', 'go']] : []), ['desktop-check', 'Check again', access ? '' : 'go'], ['desktop', 'Show me how', ''], LATER],
      };
    }
    case 'unsupported':
      return { icon: 'laptop', title: 'I can’t use the apps on this computer', sub: `${d.why ?? ''} I can still talk with you and work on files.`.trim(), acts: [['desktop-later', 'OK', '']] };
    default:
      return null;
  }
}

/**
 * The set-up, step by step. call(path, body) → the server's answer ({ setup }), changed(setup): draw it, done(): it is
 * ready now. One download at a time; how far it is gets asked for while it runs.
 */
export function createSetup({ call, changed, done, everyMs = 700 }) {
  let busy = false;
  const show = (d) => {
    changed(d);
    if (d?.state === 'ready') done();
  };
  async function run(path, body) {
    if (busy) return;
    busy = true;
    try {
      show((await call(path, body)).setup);
    } catch (e) {
      const now = await call('desktop-beta').catch(() => null);
      show(now?.setup?.state === 'failed' ? now.setup : { state: 'failed', why: e.status ? e.message : 'Kriya didn’t answer. Try again.' });
    } finally {
      busy = false;
    }
  }
  async function start() {
    if (busy) return;
    changed({ state: 'downloading', percent: null });
    const t = setInterval(() => void call('desktop-beta').then((j) => busy && j.setup?.state === 'downloading' && changed(j.setup), () => {}), everyMs);
    await run('desktop-beta', { on: true, machine: 'local' });
    clearInterval(t);
  }
  /** A download that was started somewhere else (Settings): only followed. */
  async function follow() {
    for (;;) {
      await new Promise((r) => setTimeout(r, everyMs));
      if (busy) return;
      const d = (await call('desktop-beta').catch(() => null))?.setup;
      if (d && !busy) show(d);
      if (d?.state !== 'downloading') return;
    }
  }
  return { start, follow, check: () => run('desktop-beta/check', {}) };
}
