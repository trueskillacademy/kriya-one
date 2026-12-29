import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const section058 = (file: string) => {
  const txt = fs.readFileSync(path.join(REPO, file), 'utf8');
  const m = txt.match(/^## 0\.5\.8 \(2026-12-22\)[\s\S]*?(?=^## 0\.5\.7 )/m);
  assert.ok(m, `${file} must have a 0.5.8 section`);
  return m[0];
};

test('NAT-RELNOTES058: 0.5.8 release notes accurately note that picking Opus 5.5 in 0.5.7 Settings also moves to the newest Opus', () => {
  for (const file of ['CHANGELOG.md', 'docs/WHATS-NEW.md']) {
    const s = section058(file);
    assert.match(s, /Opus 5\.5 in (Settings on )?0\.5\.7/i, `${file} 0.5.8 entry must explain the 0.5.7 Opus 5.5 default behavior`);
    assert.match(s, /(stored|saved).*as.*default/i, `${file} 0.5.8 entry must explain it was stored as the default`);
    assert.match(s, /Older models/, `${file} 0.5.8 entry must still mention Older models`);
  }
});
