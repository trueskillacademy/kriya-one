// A whole stand-in for a phone, for the tests and previews that open the app in Kriya (test/phoneframe-browser.test.ts): the fake
// adbd with a recorded picture, which can be turned, and a host helper. `env` is what Kriya has to be started with.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fakeAdbd } from './fake-adbd.mjs';

/** A recording (fixtures/*.h264pk): per packet a flag byte (1 config, 2 key), its length, its data. */
export function recording(file, w, h, intervalMs = 40) {
  const rec = fs.readFileSync(path.isAbsolute(file) ? file : path.join(import.meta.dirname, 'fixtures', file));
  const packets = [];
  for (let o = 0; o < rec.length;) {
    const n = rec.readUInt32BE(o + 1);
    packets.push({ config: !!(rec[o] & 1), key: !!(rec[o] & 2), pts: packets.length * 50000, data: rec.subarray(o + 5, o + 5 + n) });
    o += 5 + n;
  }
  return { w, h, packets, intervalMs, loop: true };
}

export async function standIn({ state, upright = recording('settings-480.h264pk', 270, 480), turned = recording('turned-480.h264pk', 480, 270) }) {
  const adbd = await fakeAdbd({ auth: false, video: upright, onCommand: (cmd) => (cmd === 'wm size' ? `Physical size: ${upright.w}x${upright.h}\n` : '') });
  let on = 'running';
  const helper = http.createServer((req, res) => {
    if (req.url === '/start') (on = 'running'), (adbd.gone = false);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ state: on, booted: true, android: '17' }));
  });
  await new Promise((r) => helper.listen(0, '127.0.0.1', r));
  const env = { ANDROID_ADB: `127.0.0.1:${adbd.port}`, ANDROID_HELPER_URL: `http://127.0.0.1:${helper.address().port}`, ANDROID_DEVICE_STATE: state, ANDROID_MIRROR_IDLE_MS: '1000' };
  return {
    adbd,
    // A tool gets only the settings that are named here (server/tools.ts toolEnv). Without them it would look for a real phone.
    env: { ...env, UPA_TOOL_ENV: Object.keys(env).join() },
    /** Into the home before Kriya starts: the helper is asked only with a token. */
    prepare: (home) => (fs.mkdirSync(path.join(home, 'state'), { recursive: true }), fs.writeFileSync(path.join(home, 'state', 'secrets.env'), 'ANDROID_HELPER_TOKEN=stand-in\n')),
    turn: (side = true) => void (adbd.video = side ? turned : upright),
    /** What the assistant did last, as mcp.mjs writes it. */
    mark: (m) => fs.writeFileSync(path.join(state, 'event.json'), JSON.stringify({ at: Date.now(), ...m })),
    async stop() {
      on = 'stopped';
      adbd.gone = true;
      adbd.drop();
    },
    async close() {
      helper.close();
      helper.closeAllConnections();
      await adbd.close();
    },
  };
}
