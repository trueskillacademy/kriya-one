// UPG4: stop a running browser (broker, guard, Chromium) that an older build of Kriya started; it is detached, so it
// outlives the server. The Kriya server runs this at its start (server/tools.ts retireStaleToolDaemons), with the
// tool's environment; the next browser use starts this build's (lib/browser.mjs retireStaleBroker, ensureBrowser).
//   node lib/retire.mjs        (WEB_BROWSER_STATE / UPA_HOME as the tool's other processes)
import { retireStaleBroker } from './browser.mjs';

try {
  const stopped = await retireStaleBroker({ log: (m) => console.log(m) });
  if (stopped) console.log('web-browser: the older build\'s browser is stopped; the next use starts this build\'s');
} catch (e) {
  console.log(`web-browser: checking the running browser's build: ${e.message}`);
}
process.exit(0);
