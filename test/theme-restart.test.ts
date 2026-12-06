import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';

// The user's theme (one.json appearance.theme, 0.4.14 UI2) survives a restart. Found by the 0.4.14 release's Mac kit
// (6 Dec 2026): Dark was saved for the user, then a `docker restart` brought back "Follow my system": one.init()
// rebuilt one.json field by field and left `appearance` out, then saved it. theme-browser.test.ts checks one.json
// right after the pick, never after a restart. Here init() runs again on the same files, as a restart does.

const HOME = tmpDir('upa-theme-restart-');
Object.assign(process.env, { KRIYA_MODE: 'one', UPA_HOME: path.join(HOME, 'agent'), UPA_SHARED_DIR: path.join(HOME, 'shared'), KRIYA_ONE_CLI: '0', UPA_NO_AGENTS: '1', UPA_AGENT_NAME: 'Test' });
fs.mkdirSync(path.join(HOME, 'shared'), { recursive: true });
const one = await import('../server/one.ts');
after(() => fs.rmSync(HOME, { recursive: true, force: true }));

const onePath = () => {
  const find = (d: string): string | null => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isFile() && e.name === 'one.json') return p;
      if (e.isDirectory()) {
        const f = find(p);
        if (f) return f;
      }
    }
    return null;
  };
  return find(HOME)!;
};
const oneJson = () => JSON.parse(fs.readFileSync(onePath(), 'utf8'));

test('a picked theme is still the user\'s after a restart (and after two)', () => {
  one.init();
  assert.equal(one.uiTheme(), '', 'nothing picked on a new install');
  one.setUiTheme('dark');
  assert.equal(oneJson().appearance?.theme, 'dark');
  one.init(); // a restart
  assert.equal(one.uiTheme(), 'dark');
  assert.equal(oneJson().appearance?.theme, 'dark', 'one.json keeps it after the restart wrote it again');
  one.setUiTheme('hc-light');
  one.init();
  one.init();
  assert.equal(one.uiTheme(), 'hc-light');
});

test('a theme that isn\'t one of the five is dropped on start (back to Follow my system), the rest of one.json kept', () => {
  const j = oneJson();
  j.appearance = { theme: 'neon' };
  fs.writeFileSync(onePath(), JSON.stringify(j));
  one.init();
  assert.equal(one.uiTheme(), '');
  assert.equal(oneJson().cookieKey, j.cookieKey);
});
