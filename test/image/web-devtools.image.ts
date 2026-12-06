import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

// DT1 against the real agent image (npm run test:image; needs Docker and the image, default kriya-agent:local, or
// KRIYA_TEST_IMAGE): tools/web-devtools/test/image-check.sh as root in a throwaway container (NET_ADMIN for the
// firewall's part). The web-devtools server and its Chromium run as kriya-devtools in the jail; it answers MCP
// initialize; the demo audit (trace with LCP/CLS, a console error, network requests, emulation) passes as agent
// through the real relay; and the vault, the web browser's cookies, the agent folder, the homes, /shared and the
// internet are all denied to it. KRIYA_DT_OVERLAY=1 runs it on an image from before DT1 with this checkout laid over
// it (how it was checked before an image was built). KRIYA_DT_OUT=<folder> keeps the demo's transcript there.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const IMAGE = process.env.KRIYA_TEST_IMAGE || 'kriya-agent:local';
const docker = (...args: string[]) => spawnSync('docker', args, { encoding: 'utf8', timeout: 600_000 });
const hasImage = docker('image', 'inspect', IMAGE).status === 0;

describe('web-devtools in the agent image', { skip: hasImage ? false : `no image ${IMAGE}` }, () => {
  test('its own user in the jail: MCP answers, the demo audit passes, the vault and the browser profile are denied', () => {
    const out = process.env.KRIYA_DT_OUT ? ['-v', `${path.resolve(process.env.KRIYA_DT_OUT)}:/out`] : [];
    const r = docker('run', '--rm', '--cap-add', 'NET_ADMIN', '-e', `KRIYA_DT_OVERLAY=${process.env.KRIYA_DT_OVERLAY ?? '0'}`, '-v', `${ROOT}:/src:ro`, ...out, '--entrypoint', 'bash', IMAGE, '/src/tools/web-devtools/test/image-check.sh');
    const log = `${r.stdout}\n${r.stderr}`;
    if (process.env.KRIYA_DT_OUT) fs.writeFileSync(path.join(process.env.KRIYA_DT_OUT, 'image-check.log'), log);
    assert.match(log, /\nDONE\n/, log.slice(-3000));
    const checks = log.split('\n').filter((l) => l.startsWith('CHECK '));
    const failed = checks.filter((l) => l.startsWith('CHECK FAIL'));
    assert.deepEqual(failed, [], log.slice(-4000));
    for (const must of [
      'own user, own group, not in group agent',
      "jail: kriya-devtools can't read /agent/.one/vault.json",
      "jail: kriya-devtools can't read /agent/tool-data/web-browser/profile/Default/Cookies",
      'demo audit as agent: 19/19 checks passed',
      'the server and Chromium ran as kriya-devtools only',
      'every Chromium process sampled ran in the jail',
    ])
      assert.ok(checks.some((l) => l.includes(must)), must);
  });
});
