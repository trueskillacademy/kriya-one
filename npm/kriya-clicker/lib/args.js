// kriya-clicker's commands → kriya-host's (a pure function, so the tests check the translation without a binary).
export const USAGE = `usage: kriya-clicker join [URL] CODE [--name NAME] [kriya-host join options]
       kriya-clicker learn | start | stop | status | update | uninstall | version
  join       join this computer to Kriya as a clicker only (no jobs), then start the login service
  learn      kriya-host clicker learn
  start      install (or update) and start the login service; stop: stop it; uninstall: remove it and the key
  update     move to the newest kriya-host on the Kriya portal and restart the service
`;

/** @returns {{ args?: string[], error?: string, help?: boolean }} */
export function clickerArgs(argv) {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case 'join':
      if (!rest.length) return { error: 'join needs a join code (Kriya → Settings → Machines → Add machine)' };
      return { args: ['join', ...rest, ...(rest.includes('--clicker-only') ? [] : ['--clicker-only'])] };
    case 'learn':
      return { args: ['clicker', 'learn', ...rest] };
    case 'start':
    case 'stop':
    case 'status':
    case 'update':
    case 'uninstall':
      return { args: [cmd, ...rest] };
    case 'version':
    case '--version':
      return { args: ['version'] };
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      return { help: true };
    default:
      return { error: `unknown command ${JSON.stringify(cmd)}` };
  }
}
