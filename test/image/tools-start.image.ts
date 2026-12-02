import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';

// Every builtin tool starts in the real agent image (npm run test:image; needs Docker and the image, default
// kriya-agent:local, or KRIYA_TEST_IMAGE), as the agent user, with only what upa gives it: UPA_HOME=/agent (writable
// by agent, as the entrypoint leaves it), the tool folder /opt/upa/tools read-only, and none of the tools' own test
// overrides (ANDROID_DEVICE_STATE, WEB_BROWSER_STATE …). Each MCP server answers `initialize` and `tools/list`, and
// each app.start backend listens on $PORT. (Batch 9: android-device's server died at import, mkdir in its read-only
// tool folder, and its unit tests never saw it because they set ANDROID_DEVICE_STATE.)

const IMAGE = process.env.KRIYA_TEST_IMAGE || 'kriya-agent:local';
const REPO = path.resolve(import.meta.dirname, '../..');
const DRIVER = path.join(import.meta.dirname, 'tool-start-driver.mjs');
const docker = (...args: string[]) => spawnSync('docker', args, { encoding: 'utf8', timeout: 600_000 });
const hasImage = docker('image', 'inspect', IMAGE).status === 0;
const ids = hasImage ? docker('run', '--rm', '--network', 'none', '--entrypoint', 'id', IMAGE, 'agent').stdout : '';
const uid = /uid=(\d+)/.exec(ids)?.[1];
const gid = /gid=(\d+)/.exec(ids)?.[1];
const skip = !hasImage ? `no image ${IMAGE}` : !uid ? `${IMAGE} has no agent user` : false;

type Res = { ok: boolean; why?: string; stderr?: string; tools?: string[]; port?: number };
let results: Record<string, { mcp?: Res; app?: Res }> = {};
if (!skip) {
  const r = docker(
    'run', '--rm', '--network', 'none', '-u', 'agent', '--entrypoint', 'node',
    '--tmpfs', `/agent:uid=${uid},gid=${gid},mode=0775`, '--tmpfs', `/home/agent:uid=${uid},gid=${gid},mode=0750`,
    '-e', 'HOME=/home/agent', '-e', 'UPA_HOME=/agent',
    '-v', `${DRIVER}:/tmp/tool-start-driver.mjs:ro`,
    IMAGE, '/tmp/tool-start-driver.mjs', '/opt/upa/tools',
  );
  assert.equal(r.status, 0, r.stderr.slice(-1500));
  results = JSON.parse(r.stdout.trim().split('\n').at(-1)!);
}

const builtin = fs.readdirSync(path.join(REPO, 'tools')).filter((s) => fs.existsSync(path.join(REPO, 'tools', s, 'manifest.json'))).sort();
const manifest = (s: string) => JSON.parse(fs.readFileSync(path.join(REPO, 'tools', s, 'manifest.json'), 'utf8'));
const why = (r?: Res) => `${r?.why ?? 'not run'}\n${r?.stderr ?? ''}`;

describe('every builtin tool starts in the agent image as agent', { skip }, () => {
  test('the image has every builtin tool of this checkout', () => {
    assert.deepEqual(Object.keys(results).sort(), builtin);
  });
  for (const slug of builtin) {
    const m = manifest(slug);
    if (m.mcp) {
      test(`${slug}: the MCP server answers initialize and lists its tools`, () => {
        const r = results[slug]?.mcp;
        assert.ok(r?.ok, why(r));
        assert.ok(r!.tools!.length > 0);
      });
    }
    if (m.app?.start) {
      test(`${slug}: the app backend listens on $PORT`, () => {
        const r = results[slug]?.app;
        assert.ok(r?.ok, why(r));
      });
    }
  }
  test('android-device lists its 38 device_ verbs (device_list for phones; device_pair/connect/disconnect for a phone bridge; b15: device_home/close/settings_page/setting/hide_keyboard/scroll_to; b16: device_awake; b19: device_alarm/timer/reminder/call/message/navigate/play/toggle; b20: device_macro_run/list/show/save)', { skip: builtin.includes('android-device') ? false : 'no android-device' }, () => {
    const verbs = (results['android-device']?.mcp?.tools ?? []).filter((t) => t.startsWith('device_'));
    assert.equal(verbs.length, 38, verbs.join(' '));
    for (const v of ['device_list', 'device_pair', 'device_connect', 'device_disconnect', 'device_scroll_to', 'device_close', 'device_awake', 'device_alarm', 'device_call', 'device_message', 'device_toggle', 'device_macro_run', 'device_macro_list', 'device_macro_show', 'device_macro_save']) assert.ok(verbs.includes(v), verbs.join(' '));
  });
  test('desktop lists its 11 desktop_ verbs (b21: desktop_web_goto for Kriya\'s own Chrome)', { skip: builtin.includes('desktop') ? false : 'no desktop' }, () => {
    const verbs = (results.desktop?.mcp?.tools ?? []).filter((t) => t.startsWith('desktop_'));
    assert.equal(verbs.length, 11, verbs.join(' '));
    for (const v of ['desktop_status', 'desktop_read', 'desktop_click', 'desktop_type', 'desktop_open', 'desktop_web_goto', 'desktop_screenshot']) assert.ok(verbs.includes(v), verbs.join(' '));
  });
});
