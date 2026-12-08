import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { describe, test } from 'node:test';

// The two copies of tar in the image (npm run test:image; needs Docker and the image, KRIYA_TEST_IMAGE, default
// kriya-agent:local). 0.4.16 (9 Dec): code-server's copy is tar 8 (CVE-2026-140118/140119 and the other tar < 8
// advisories), npm's stays 7.5.24 until npm ships tar 8 (docker/vscode/dep-pins.json, test/sec2-codeserver-deps.test.ts).
// - code-server: its one use of tar is the agent host's `await tar.x({file, cwd})` (agentHostMain.js, after it makes
//   the folder). The test checks the call is still that one, and runs it with code-server's own tar on a .tgz.
// - npm: installing a package (what the engine installer does on first use) unpacks it with npm's tar through pacote;
//   the test packs a small package and installs it offline as the agent user, bin included.

const IMAGE = process.env.KRIYA_TEST_IMAGE || 'kriya-agent:local';
const docker = (...args: string[]) => spawnSync('docker', args, { encoding: 'utf8', timeout: 300_000 });
const hasImage = docker('image', 'inspect', IMAGE).status === 0;
const hasCodeServer = hasImage && docker('run', '--rm', '--network', 'none', '--entrypoint', 'test', IMAGE, '-d', '/opt/code-server/lib/vscode').status === 0;
const skip = !hasImage ? `no image ${IMAGE}` : !hasCodeServer ? `${IMAGE} has no code-server` : false;
const run = (user: string, script: string) => docker('run', '--rm', '--network', 'none', '--user', user, '--entrypoint', 'bash', IMAGE, '-c', script);

describe('tar in the image', { skip }, () => {
  test('code-server: tar 8 (at least 8.0.2), and the agent host\'s tar.x({file, cwd}) unpacks a .tgz with it', () => {
    const r = run('agent', `set -e
VS=/opt/code-server/lib/vscode
echo "VERSION $(node -p "require('$VS/node_modules/tar/package.json').version")"
grep -c 'async _extractTarGz(e,t){await [A-Za-z_$]*\\.x({file:e,cwd:t})}' $VS/out/vs/platform/agentHost/node/agentHostMain.js | sed 's/^/CALLS /'
T=$(mktemp -d); mkdir -p $T/src/sdk/bin $T/out; echo ok > $T/src/sdk/bin/run.txt
tar -czf $T/sdk.tgz -C $T/src sdk
cd $VS && node --input-type=module -e "import * as tar from 'tar'; await tar.x({file: '$T/sdk.tgz', cwd: '$T/out'})"
echo "UNPACKED $(cat $T/out/sdk/bin/run.txt)"`);
    const log = `${r.stdout}\n${r.stderr}`;
    assert.equal(r.status, 0, log);
    const v = /VERSION (\S+)/.exec(log)?.[1] ?? '';
    const [maj, min, pat] = v.split('.').map(Number);
    assert.ok(maj > 8 || (maj === 8 && (min > 0 || pat >= 2)), `code-server's tar is ${v}, below 8.0.2\n${log}`);
    assert.match(log, /CALLS 1/, `agentHostMain.js no longer calls tar.x({file, cwd}): check the new call against tar ${v}\n${log}`);
    assert.match(log, /UNPACKED ok/, log);
  });

  test('npm: tar 7 (at least 7.5.24, until npm ships tar 8), and npm install unpacks a package with it', () => {
    const r = run('agent', `set -e
export HOME=$(mktemp -d) npm_config_cache=$(mktemp -d) npm_config_update_notifier=false
echo "VERSION $(node -p "require('/usr/local/lib/node_modules/npm/node_modules/tar/package.json').version")"
P=$(mktemp -d); mkdir -p $P/pkg/bin
printf '{"name":"kriya-tar-check","version":"1.0.0","bin":{"kriya-tar-check":"bin/cli.js"}}' > $P/pkg/package.json
printf '#!/usr/bin/env node\\nconsole.log("RAN kriya-tar-check")\\n' > $P/pkg/bin/cli.js
cd $P/pkg && npm pack --silent --pack-destination $P >/dev/null
mkdir -p $P/app && cd $P/app && npm install --offline --no-audit --no-fund $P/kriya-tar-check-1.0.0.tgz
./node_modules/.bin/kriya-tar-check`);
    const log = `${r.stdout}\n${r.stderr}`;
    assert.equal(r.status, 0, log);
    const v = /VERSION (\S+)/.exec(log)?.[1] ?? '';
    const [maj, min, pat] = v.split('.').map(Number);
    assert.equal(maj, 7, `npm's tar is ${v}: npm 11 needs tar 7's API (move it to 8 only with an npm that ships it)\n${log}`);
    assert.ok(min > 5 || (min === 5 && pat >= 24), `npm's tar is ${v}, below 7.5.24\n${log}`);
    assert.match(log, /RAN kriya-tar-check/, log);
  });
});
